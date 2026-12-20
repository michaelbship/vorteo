import { EventEmitter } from "node:events";
import type { CDPSession } from "@playwright/test";
import { describe, expect, it } from "vitest";
import {
  NavigationRecorder,
  alignBrowserTimeToCdpSeconds,
  extractDaemonSocketEndpointsFromGlobals,
  isAllowedDaemonSocketUrl,
  isDaemonHelloFrame,
  isDaemonServerInfoFrame,
  parseDaemonSocketMessageType,
  summarizeColdReloads,
} from "../../perf/helpers/cold-reload-performance";

function createFakeCdp() {
  const emitter = new EventEmitter();
  return {
    cdp: emitter as unknown as Pick<CDPSession, "on">,
    emit: (event: string, payload: unknown) => {
      emitter.emit(event, payload);
    },
  };
}

describe("cold-reload NavigationRecorder", () => {
  it("applies the CDP cutoff timestamp to byte chunks and completion events without post-cutoff leakage", () => {
    const { cdp, emit } = createFakeCdp();
    const recorder = new NavigationRecorder(cdp);

    emit("Network.requestWillBeSent", {
      requestId: "doc-1",
      loaderId: "loader-1",
      type: "Document",
      timestamp: 100.0,
      request: { url: "https://lab.invalid/" },
    });
    emit("Network.requestWillBeSent", {
      requestId: "script-1",
      loaderId: "loader-1",
      type: "Script",
      timestamp: 100.1,
      request: { url: "https://lab.invalid/app.js" },
    });
    emit("Network.dataReceived", {
      requestId: "script-1",
      timestamp: 100.4,
      encodedDataLength: 10,
    });
    // Arrives AFTER the 100.5s cutoff even though the request started before it.
    emit("Network.dataReceived", {
      requestId: "script-1",
      timestamp: 100.6,
      encodedDataLength: 600,
    });
    emit("Network.loadingFinished", {
      requestId: "script-1",
      timestamp: 100.65,
      encodedDataLength: 610,
    });

    // Post-cutoff stylesheet must be excluded from both byte counts and stylesheetUrls().
    emit("Network.requestWillBeSent", {
      requestId: "css-early",
      loaderId: "loader-1",
      type: "Stylesheet",
      timestamp: 100.2,
      request: { url: "https://lab.invalid/early.css" },
    });
    emit("Network.loadingFinished", {
      requestId: "css-early",
      timestamp: 100.3,
      encodedDataLength: 250,
    });
    emit("Network.requestWillBeSent", {
      requestId: "css-late",
      loaderId: "loader-1",
      type: "Stylesheet",
      timestamp: 100.7,
      request: { url: "https://lab.invalid/late.css" },
    });
    emit("Network.loadingFinished", {
      requestId: "css-late",
      timestamp: 100.75,
      encodedDataLength: 900,
    });

    const summary = recorder.collect(100.5);
    expect(summary.scriptWireBytes).toBe(10);
    expect(summary.scriptRequests).toBe(1);
    expect(summary.stylesheetWireBytes).toBe(250);
    expect(summary.stylesheetRequests).toBe(1);
    expect(recorder.stylesheetUrls(100.5)).toEqual(["https://lab.invalid/early.css"]);
    // No daemon socket connected -> reported as unavailable (null), never graded as 0.
    expect(summary.bootSocketMessages).toBeNull();
  });

  it("reports unavailable (null) on an empty allowlist when only an unrelated /ws socket sends generic envelopes", () => {
    const { cdp, emit } = createFakeCdp();
    const recorder = new NavigationRecorder(cdp);

    emit("Network.requestWillBeSent", {
      requestId: "doc-1",
      loaderId: "loader-1",
      type: "Document",
      timestamp: 150.0,
      request: { url: "https://standalone.invalid/" },
    });
    emit("Network.webSocketCreated", {
      requestId: "ws-telemetry",
      url: "wss://telemetry.invalid/ws",
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-telemetry",
      timestamp: 150.1,
      response: { opcode: 1, payloadData: JSON.stringify({ type: "ping" }) },
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-telemetry",
      timestamp: 150.2,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({ type: "session", message: { type: "unrelated" } }),
      },
    });

    const summary = recorder.collect(150.5, []);
    expect(summary.bootSocketMessages).toBeNull();
    expect(summary.bootSocketMessageTypes).toEqual({});
    expect(isAllowedDaemonSocketUrl("wss://telemetry.invalid/ws", [])).toBe(false);
  });

  it("identifies a real daemon connection via hello + server_info handshake on an empty allowlist while excluding unrelated /ws sockets", () => {
    const { cdp, emit } = createFakeCdp();
    const recorder = new NavigationRecorder(cdp);

    emit("Network.requestWillBeSent", {
      requestId: "doc-1",
      loaderId: "loader-1",
      type: "Document",
      timestamp: 180.0,
      request: { url: "https://standalone.invalid/" },
    });
    emit("Network.webSocketCreated", {
      requestId: "ws-telemetry",
      url: "wss://telemetry.invalid/ws",
    });
    emit("Network.webSocketCreated", {
      requestId: "ws-daemon",
      url: "wss://daemon.invalid/ws",
    });

    // Unrelated socket traffic must be ignored.
    emit("Network.webSocketFrameSent", {
      requestId: "ws-telemetry",
      timestamp: 180.1,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({ type: "session", message: { type: "unrelated" } }),
      },
    });

    // Real daemon protocol handshake + boot RPC.
    emit("Network.webSocketFrameSent", {
      requestId: "ws-daemon",
      timestamp: 180.15,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({
          type: "hello",
          clientId: "cli-test",
          clientType: "browser",
          protocolVersion: 2,
        }),
      },
    });
    emit("Network.webSocketFrameReceived", {
      requestId: "ws-daemon",
      timestamp: 180.2,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: { status: "server_info", serverId: "srv_fixture" },
          },
        }),
      },
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-daemon",
      timestamp: 180.25,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({
          type: "session",
          message: { type: "fetch_agents_request" },
        }),
      },
    });

    const summary = recorder.collect(180.5, []);
    expect(summary.bootSocketMessages).toBe(2);
    expect(summary.bootSocketMessageTypes).toEqual({
      hello: 1,
      "session/fetch_agents_request": 1,
    });
  });

  it("counts only matched endpoint daemon traffic within the cutoff when an allowlist is provided", () => {
    const { cdp, emit } = createFakeCdp();
    const recorder = new NavigationRecorder(cdp);

    emit("Network.requestWillBeSent", {
      requestId: "doc-1",
      loaderId: "loader-1",
      type: "Document",
      timestamp: 200.0,
      request: { url: "https://lab.invalid/" },
    });

    emit("Network.webSocketCreated", {
      requestId: "ws-daemon",
      url: "wss://lab.invalid/host/ws",
    });
    emit("Network.webSocketCreated", {
      requestId: "ws-unrelated",
      url: "wss://telemetry.invalid/events",
    });
    emit("Network.webSocketCreated", {
      requestId: "ws-foreign",
      url: "wss://other.invalid/ws",
    });
    emit("Network.webSocketCreated", {
      requestId: "ws-hot",
      url: "wss://lab.invalid/hot",
    });

    emit("Network.webSocketFrameSent", {
      requestId: "ws-daemon",
      timestamp: 200.2,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({
          type: "hello",
          clientId: "cli-test",
          clientType: "browser",
          protocolVersion: 2,
        }),
      },
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-daemon",
      timestamp: 200.3,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({
          type: "session",
          message: { type: "fetch_agents_request" },
        }),
      },
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-daemon",
      timestamp: 200.35,
      response: { opcode: 1, payloadData: JSON.stringify({ type: "not_a_daemon_frame" }) },
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-daemon",
      timestamp: 200.9,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({
          type: "session",
          message: { type: "fetch_workspaces_request" },
        }),
      },
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-unrelated",
      timestamp: 200.25,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({
          type: "session",
          message: { type: "fetch_agents_request" },
        }),
      },
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-foreign",
      timestamp: 200.25,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({ type: "ping" }),
      },
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-hot",
      timestamp: 200.25,
      response: { opcode: 1, payloadData: JSON.stringify({ type: "ping" }) },
    });

    const summary = recorder.collect(200.5, ["wss://lab.invalid/host/ws"]);
    expect(summary.bootSocketMessages).toBe(2);
    expect(summary.bootSocketMessageTypes).toEqual({
      hello: 1,
      "session/fetch_agents_request": 1,
    });
  });

  it("keeps bootSocketMessages unavailable (null) when a known-endpoint socket first appears after the cutoff", () => {
    const { cdp, emit } = createFakeCdp();
    const recorder = new NavigationRecorder(cdp);

    emit("Network.requestWillBeSent", {
      requestId: "doc-1",
      loaderId: "loader-1",
      type: "Document",
      timestamp: 100.0,
      request: { url: "https://lab.invalid/" },
    });

    expect(recorder.collect(101.5, ["wss://lab.invalid/host/ws"]).bootSocketMessages).toBeNull();

    emit("Network.webSocketCreated", {
      requestId: "ws-late",
      url: "wss://lab.invalid/host/ws",
    });
    // Creation without any timestamped handshake/frame before cutoff stays unavailable.
    expect(recorder.collect(101.5, ["wss://lab.invalid/host/ws"]).bootSocketMessages).toBeNull();

    emit("Network.webSocketWillSendHandshakeRequest", {
      requestId: "ws-late",
      timestamp: 101.7,
    });
    emit("Network.webSocketFrameSent", {
      requestId: "ws-late",
      timestamp: 101.75,
      response: {
        opcode: 1,
        payloadData: JSON.stringify({
          type: "hello",
          clientId: "cli-test",
          clientType: "browser",
          protocolVersion: 2,
        }),
      },
    });

    // All timestamped evidence arrived after 101.5s -> must stay null, never graded as 0.
    expect(recorder.collect(101.5, ["wss://lab.invalid/host/ws"]).bootSocketMessages).toBeNull();
    // Collecting after the late socket's frame observes it cleanly.
    const later = recorder.collect(101.8, ["wss://lab.invalid/host/ws"]);
    expect(later.bootSocketMessages).toBe(1);
    expect(later.bootSocketMessageTypes).toEqual({ hello: 1 });
  });

  it("aligns browser acknowledged-input time onto CDP monotonic seconds and propagates unavailable summaries", () => {
    expect(
      alignBrowserTimeToCdpSeconds({
        ackPerfNowMs: 1200,
        evalBeforeMs: 1218,
        cdpNowSec: 500.0,
        evalAfterMs: 1222,
      }),
    ).toBeCloseTo(499.98, 6);

    const summary = summarizeColdReloads([
      {
        composerInteractiveMs: 1000,
        totalBlockingTimeMs: 100,
        longTasks: 1,
        longestTaskMs: 150,
        scriptWireBytes: 1000,
        stylesheetWireBytes: 0,
        scriptRequests: 1,
        stylesheetRequests: 0,
        blockingStylesheets: 0,
        blockingScripts: 0,
        bootSocketMessages: null,
        bootSocketMessageTypes: {},
      },
    ]);
    expect(summary.bootSocketMessages).toBeNull();
  });

  it("extracts daemon socket endpoints from window globals and validates handshake helpers", () => {
    expect(
      extractDaemonSocketEndpointsFromGlobals({
        initialConnection: { listen: "127.0.0.1:6767", useTls: false },
        installation: {
          environments: [
            { endpoint: "lab.invalid/host", useTls: true },
            { endpoint: "lab.invalid/dev", useTls: true },
          ],
        },
      }),
    ).toEqual(["ws://127.0.0.1:6767/ws", "wss://lab.invalid/host/ws", "wss://lab.invalid/dev/ws"]);

    expect(
      isAllowedDaemonSocketUrl("wss://lab.invalid/host/ws?v=2", ["wss://lab.invalid/host/ws"]),
    ).toBe(true);
    expect(isAllowedDaemonSocketUrl("wss://evil.invalid/ws", ["wss://lab.invalid/host/ws"])).toBe(
      false,
    );
    expect(isAllowedDaemonSocketUrl("wss://lab.invalid/hot", ["wss://lab.invalid/hot"])).toBe(
      false,
    );
    expect(
      isDaemonHelloFrame({
        opcode: 1,
        payloadData: JSON.stringify({
          type: "hello",
          clientId: "c1",
          clientType: "browser",
          protocolVersion: 2,
        }),
      }),
    ).toBe(true);
    expect(isDaemonHelloFrame({ opcode: 1, payloadData: JSON.stringify({ type: "hello" }) })).toBe(
      false,
    );
    expect(
      isDaemonServerInfoFrame({
        opcode: 1,
        payloadData: JSON.stringify({
          type: "session",
          message: { type: "status", payload: { status: "server_info", serverId: "srv_1" } },
        }),
      }),
    ).toBe(true);
    expect(
      parseDaemonSocketMessageType(
        { opcode: 1, payloadData: JSON.stringify({ type: "custom" }) },
        {
          socketUrl: "ws://127.0.0.1:6767/ws",
          matchedExplicitEndpoint: true,
          sawDaemonHandshake: false,
        },
      ),
    ).toBeNull();
  });
});
