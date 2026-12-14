package daemon

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/identity"
)

const ReverseUpgradeProto = "vorteo-node-rev-v1"

// runReverseDialLoop keeps a persistent outbound mTLS reverse-tunnel connected to a Host
// so Nodes behind corporate NAT or inside optional Dev containers need zero inbound ports.
func (d *NodeDaemon) runReverseDialLoop(ctx context.Context, peer identity.PeerGrant) {
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		live, active := d.Store.LookupPeer(peer.Fingerprint)
		if !active {
			return
		}
		upgraded, err := d.serveReverseOnce(ctx, live)
		if upgraded {
			backoff = time.Second
		}
		if err != nil && ctx.Err() == nil {
			log.Printf("reverse-dial to %s (%s) disconnected: %v; retrying in %s", live.HostID, live.Endpoint, err, backoff)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, 30*time.Second)
	}
}

// ServeReverseOnce dials peer.Endpoint over pinned TLS 1.3 mTLS, upgrades to the reverse
// HTTP/1.1 tunnel, and serves all Host-originated requests through the same Node Handler.
func (d *NodeDaemon) ServeReverseOnce(ctx context.Context, peer identity.PeerGrant) error {
	_, err := d.serveReverseOnce(ctx, peer)
	return err
}

func (d *NodeDaemon) serveReverseOnce(ctx context.Context, peer identity.PeerGrant) (bool, error) {
	tlsCfg, err := d.Store.ClientTLSConfig(peer.Fingerprint, []byte(peer.CertPEM))
	if err != nil {
		return false, err
	}
	addr := strings.TrimPrefix(strings.TrimPrefix(peer.Endpoint, "https://"), "http://")
	if idx := strings.IndexByte(addr, '/'); idx >= 0 {
		addr = addr[:idx]
	}
	dialer := &tls.Dialer{
		NetDialer: &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 15 * time.Second},
		Config:    tlsCfg,
	}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return false, err
	}
	defer conn.Close()

	connCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		<-connCtx.Done()
		_ = conn.Close()
	}()

	// Enforce a strict handshake deadline before writing/reading the upgrade exchange.
	if err := conn.SetDeadline(time.Now().Add(15 * time.Second)); err != nil {
		return false, err
	}

	// Send HTTP/1.1 upgrade handshake identifying this Node.
	handshake := fmt.Sprintf(
		"POST /api/nodes/v1/reverse HTTP/1.1\r\nHost: %s\r\nConnection: Upgrade\r\nUpgrade: %s\r\nX-Vorteo-Node-Id: %s\r\nX-Vorteo-Node-Fingerprint: %s\r\n\r\n",
		identity.NodeTLSServerName, ReverseUpgradeProto, d.Store.Config().NodeID, d.Store.FP,
	)
	if _, err := io.WriteString(conn, handshake); err != nil {
		return false, err
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodPost})
	if err != nil {
		return false, fmt.Errorf("read reverse upgrade response: %w", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusSwitchingProtocols {
		return false, fmt.Errorf("host refused reverse tunnel with HTTP %d", resp.StatusCode)
	}
	if err := conn.SetDeadline(time.Time{}); err != nil {
		return true, err
	}

	// Serve incoming HTTP/1.1 requests sent by the Host back over the upgraded TLS stream.
	// Wrap conn so buffered bytes in br are never lost.
	bconn := &bufferedConn{Conn: conn, r: br}
	ln := newSingleConnListener(bconn)
	baseHandler := d.Handler()
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reqCtx := context.WithValue(r.Context(), ctxKeyPeer{}, peer)
			baseHandler.ServeHTTP(w, r.WithContext(reqCtx))
		}),
		ReadHeaderTimeout: 15 * time.Second,
	}
	err = srv.Serve(ln)
	if errors.Is(err, io.EOF) || errors.Is(err, http.ErrServerClosed) {
		return true, nil
	}
	return true, err
}

type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (b *bufferedConn) Read(p []byte) (int, error) { return b.r.Read(p) }

// singleConnListener yields one already-established net.Conn to net/http.Server and waits until close.
type singleConnListener struct {
	ch     chan net.Conn
	closed chan struct{}
}

func newSingleConnListener(c net.Conn) *singleConnListener {
	l := &singleConnListener{
		ch:     make(chan net.Conn, 1),
		closed: make(chan struct{}),
	}
	l.ch <- &notifyCloseConn{Conn: c, onClose: func() {
		select {
		case <-l.closed:
		default:
			close(l.closed)
		}
	}}
	return l
}

func (l *singleConnListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ch:
		return c, nil
	case <-l.closed:
		return nil, io.EOF
	}
}

func (l *singleConnListener) Close() error {
	select {
	case <-l.closed:
	default:
		close(l.closed)
	}
	return nil
}

func (l *singleConnListener) Addr() net.Addr { return &net.TCPAddr{} }

type notifyCloseConn struct {
	net.Conn
	onClose func()
}

func (n *notifyCloseConn) Close() error {
	err := n.Conn.Close()
	if n.onClose != nil {
		n.onClose()
	}
	return err
}
