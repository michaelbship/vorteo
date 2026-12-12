import { randomUUID } from "node:crypto";
import { createServer, type Server as HTTPServer } from "node:http";
import net from "node:net";
import type pino from "pino";
import { afterEach, expect, test } from "vitest";
import { type ClientOptions, WebSocket, type RawData } from "ws";

import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { ScheduleService } from "./schedule/service.js";
import { WSOutboundMessageSchema, type WSOutboundMessage } from "./messages.js";
import { createStub } from "./test-utils/class-mocks.js";
import { createProviderSnapshotManagerStub } from "./test-utils/session-stubs.js";
import { VoiceAssistantWebSocketServer } from "./websocket-server.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";

const LARGE_PAYLOAD_BYTES = 256 * 1024;

interface ClientSocket {
  ws: WebSocket;
  tcp: net.Socket;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

test("compresses large frames for clients that offer permessage-deflate and still serves clients that do not", async () => {
  const port = await startServer();
  // Chrome and ws offer client_max_window_bits. OkHttp's offer omits it and fails the socket
  // if the response names it; clientMaxWindowBits: false behaves the same way.
  const browser = await connect(port, true);
  const strict = await connect(port, { clientMaxWindowBits: false });
  const plain = await connect(port, false);

  expect(browser.ws.extensions).toContain("permessage-deflate");
  expect(strict.ws.extensions).toContain("permessage-deflate");
  expect(plain.ws.extensions).toBe("");

  expect(await largePingRoundTrip(browser, "browser")).toBeLessThan(LARGE_PAYLOAD_BYTES / 4);
  expect(await largePingRoundTrip(strict, "strict")).toBeLessThan(LARGE_PAYLOAD_BYTES / 4);
  expect(await largePingRoundTrip(plain, "plain")).toBeGreaterThan(LARGE_PAYLOAD_BYTES);
});

// Counts raw TCP bytes, frame headers included, for one echoed payload.
async function largePingRoundTrip(client: ClientSocket, label: string): Promise<number> {
  const requestId = `${label}:`.padEnd(LARGE_PAYLOAD_BYTES, " agent_update payload");
  const before = client.tcp.bytesRead;
  await sendAndWait(
    client.ws,
    { type: "session", message: { type: "ping", requestId, clientSentAt: 1 } },
    (message) =>
      message.type === "session" &&
      message.message.type === "pong" &&
      message.message.payload.requestId === requestId,
  );
  return client.tcp.bytesRead - before;
}

async function connect(
  port: number,
  perMessageDeflate: ClientOptions["perMessageDeflate"],
): Promise<ClientSocket> {
  let tcp: net.Socket | null = null;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    perMessageDeflate,
    createConnection: () => {
      tcp = net.connect(port, "127.0.0.1");
      return tcp;
    },
  });
  cleanups.push(async () => {
    ws.terminate();
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  if (!tcp) throw new Error("WebSocket client did not open a TCP connection");
  await sendAndWait(
    ws,
    { type: "hello", clientId: randomUUID(), clientType: "browser", protocolVersion: 1 },
    (message) =>
      message.type === "session" &&
      message.message.type === "status" &&
      message.message.payload.status === "server_info",
  );
  return { ws, tcp };
}

function sendAndWait(
  ws: WebSocket,
  message: unknown,
  matches: (message: WSOutboundMessage) => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      ws.off("message", onMessage);
      reject(new Error("Timed out waiting for WebSocket message"));
    }, 5_000);
    function onMessage(data: RawData) {
      const parsed = WSOutboundMessageSchema.safeParse(JSON.parse(data.toString()));
      if (!parsed.success || !matches(parsed.data)) return;
      clearTimeout(timeout);
      ws.off("message", onMessage);
      resolve();
    }
    ws.on("message", onMessage);
    ws.send(JSON.stringify(message));
  });
}

async function startServer(): Promise<number> {
  const httpServer = createServer();
  const wsServer = createVoiceAssistantWebSocketServer(httpServer);
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => resolve());
  });
  cleanups.push(async () => {
    await wsServer.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("Server did not bind to TCP");
  return address.port;
}

function createVoiceAssistantWebSocketServer(
  httpServer: HTTPServer,
): VoiceAssistantWebSocketServer {
  const logger = {
    child: () => logger,
    trace() {},
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
  return new VoiceAssistantWebSocketServer(
    httpServer,
    createStub<pino.Logger>(logger),
    "srv-test",
    createStub<AgentManager>({
      supportsRestartContinuation: () => false,
      supportsChecklistWakeConditions: () => false,
      setAgentAttentionCallback() {},
      setOwnerCommandRecords() {},
      subscribe: () => () => {},
      onAgentMoved: () => () => {},
      getMetricsSnapshot: () => ({
        total: 0,
        byLifecycle: {},
        withActiveForegroundTurn: 0,
        timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
      }),
    }),
    createStub<AgentStorage>({}),
    createStub<DownloadTokenStore>({}),
    "/tmp/paseo-compression-websocket-test",
    createStub<DaemonConfigStore>({
      hasOriginAdmissionOwner: () => false,
      get: () => ({}),
      onApply: () => () => {},
      onChange: () => () => {},
    }),
    null,
    { allowedOrigins: new Set(["*"]) },
    createStub<WorkspaceAutoName>({
      titleSuggestions: { isAvailable: () => false },
      scheduleForWorktree: () => {},
      scheduleForDirectory: () => {},
    }),
    createWorkspaceRuntimeStore(),
    undefined,
    undefined,
    undefined,
    undefined,
    "1.2.3-test",
    undefined,
    undefined,
    undefined,
    createStub<ScheduleService>({}),
    createStub<CheckoutDiffManager>({
      subscribe: () => {},
      scheduleRefreshForCwd: () => {},
      getMetrics: () => ({
        checkoutDiffTargetCount: 0,
        checkoutDiffSubscriptionCount: 0,
        checkoutDiffWatcherCount: 0,
        checkoutDiffFallbackRefreshTargetCount: 0,
      }),
      dispose: () => {},
    }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    createProviderSnapshotManagerStub().manager,
  );
}
