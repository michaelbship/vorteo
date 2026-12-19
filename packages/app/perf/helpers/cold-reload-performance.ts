import type { CDPSession, Page } from "@playwright/test";

/**
 * Budgets for a cold hard reload (`Cmd+Shift+R`: HTTP cache disabled) of the web app.
 *
 * The defaults are the Phase 1 acceptance targets of the initial-load speed program
 * (about 2.6 MB of compressed JavaScript, no render-blocking stylesheets, a typable composer
 * within about two seconds on loopback). Until every Phase 1 change has landed, today's build
 * exceeds them; set the variables to the current numbers to use this spec as a regression gate.
 */
export interface ColdReloadBudget {
  path: string;
  composerSelector: string;
  daemonSocketUrls: readonly string[];
  runs: number;
  warmupRuns: number;
  maxScriptWireBytes: number;
  maxStylesheetWireBytes: number;
  maxBlockingStylesheets: number;
  maxTotalBlockingTimeP50Ms: number;
  maxTotalBlockingTimeP95Ms: number;
  maxBootSocketMessages: number;
  maxComposerInteractiveP50Ms: number;
  maxComposerInteractiveP95Ms: number;
}

export interface ColdReloadRun {
  /** From navigation start until the composer is visible, enabled and acknowledges a keystroke. */
  composerInteractiveMs: number;
  /** Sum of the part of each long task above 50 ms, bounded by the acknowledged keystroke. */
  totalBlockingTimeMs: number;
  longTasks: number;
  longestTaskMs: number;
  /** Encoded bytes on the wire received on or before the acknowledged keystroke cutoff. */
  scriptWireBytes: number;
  stylesheetWireBytes: number;
  scriptRequests: number;
  stylesheetRequests: number;
  blockingStylesheets: number;
  blockingScripts: number;
  /**
   * Daemon WebSocket protocol frames sent on or before the acknowledged keystroke cutoff,
   * or `null` when no daemon socket could be positively identified for the run.
   */
  bootSocketMessages: number | null;
  bootSocketMessageTypes: Record<string, number>;
}

export interface ColdReloadSummary {
  runs: number;
  composerInteractiveMs: Percentiles;
  totalBlockingTimeMs: Percentiles;
  scriptWireBytes: Percentiles;
  stylesheetWireBytes: Percentiles;
  blockingStylesheets: Percentiles;
  /** `null` if any measured run could not identify a daemon WebSocket connection. */
  bootSocketMessages: Percentiles | null;
}

export interface Percentiles {
  p50: number;
  p95: number;
  max: number;
}

interface LongTaskEntry {
  startTime: number;
  duration: number;
}

declare global {
  interface Window {
    __VORTEO_COLD_RELOAD_LONG_TASKS__?: LongTaskEntry[];
    __VORTEO_COLD_RELOAD_ACK_MS__?: number | null;
    __VORTEO_COLD_RELOAD_ACK_CLEANUP__?: (() => void) | null;
  }
}

function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number >= 0`);
  return value;
}

function listFromEnv(name: string): string[] {
  const raw = process.env[name]?.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function readColdReloadBudget(): ColdReloadBudget {
  return {
    path: process.env.PASEO_COLD_RELOAD_PATH?.trim() || "/",
    composerSelector:
      process.env.PASEO_COLD_RELOAD_COMPOSER?.trim() ||
      '[data-testid="message-input-root"] textarea',
    daemonSocketUrls: listFromEnv("PASEO_COLD_RELOAD_DAEMON_WS_URLS"),
    runs: Math.max(1, Math.round(numberFromEnv("PASEO_COLD_RELOAD_RUNS", 5))),
    warmupRuns: Math.round(numberFromEnv("PASEO_COLD_RELOAD_WARMUP_RUNS", 1)),
    maxScriptWireBytes: numberFromEnv("PASEO_COLD_RELOAD_MAX_SCRIPT_BYTES", 2_700_000),
    maxStylesheetWireBytes: numberFromEnv("PASEO_COLD_RELOAD_MAX_STYLESHEET_BYTES", 150_000),
    maxBlockingStylesheets: numberFromEnv("PASEO_COLD_RELOAD_MAX_BLOCKING_STYLESHEETS", 0),
    maxTotalBlockingTimeP50Ms: numberFromEnv("PASEO_COLD_RELOAD_MAX_TBT_P50_MS", 1_300),
    maxTotalBlockingTimeP95Ms: numberFromEnv("PASEO_COLD_RELOAD_MAX_TBT_P95_MS", 2_000),
    maxBootSocketMessages: numberFromEnv("PASEO_COLD_RELOAD_MAX_BOOT_WS_MESSAGES", 60),
    maxComposerInteractiveP50Ms: numberFromEnv("PASEO_COLD_RELOAD_MAX_COMPOSER_P50_MS", 2_000),
    maxComposerInteractiveP95Ms: numberFromEnv("PASEO_COLD_RELOAD_MAX_COMPOSER_P95_MS", 3_000),
  };
}

/** Nearest-rank percentiles; a handful of runs gives a stable p50 and a pessimistic p95. */
export function percentiles(values: readonly number[]): Percentiles {
  if (values.length === 0) return { p50: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((left, right) => left - right);
  const rank = (fraction: number) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))] ?? 0;
  return { p50: rank(0.5), p95: rank(0.95), max: sorted[sorted.length - 1] ?? 0 };
}

export function summarizeColdReloads(runs: readonly ColdReloadRun[]): ColdReloadSummary {
  const pick = (key: keyof Omit<ColdReloadRun, "bootSocketMessageTypes" | "bootSocketMessages">) =>
    percentiles(runs.map((run) => run[key]));
  const socketCounts = runs.map((run) => run.bootSocketMessages);
  const allSocketCountsAvailable =
    runs.length > 0 && socketCounts.every((count): count is number => typeof count === "number");
  return {
    runs: runs.length,
    composerInteractiveMs: pick("composerInteractiveMs"),
    totalBlockingTimeMs: pick("totalBlockingTimeMs"),
    scriptWireBytes: pick("scriptWireBytes"),
    stylesheetWireBytes: pick("stylesheetWireBytes"),
    blockingStylesheets: pick("blockingStylesheets"),
    bootSocketMessages: allSocketCountsAvailable
      ? percentiles(socketCounts as readonly number[])
      : null,
  };
}

/**
 * Aligns a browser `performance.now()` timestamp (`ackPerfNowMs`) onto CDP's monotonic clock
 * (`Performance.getMetrics` Timestamp, shared with `Network.*` event timestamps) using the
 * bracketed `performance.now()` midpoint around the CDP metrics sample.
 */
export function alignBrowserTimeToCdpSeconds(input: {
  ackPerfNowMs: number;
  evalBeforeMs: number;
  cdpNowSec: number;
  evalAfterMs: number;
}): number {
  const samplePerfNowMs = (input.evalBeforeMs + input.evalAfterMs) / 2;
  const elapsedSinceAckMs = Math.max(0, samplePerfNowMs - input.ackPerfNowMs);
  return input.cdpNowSec - elapsedSinceAckMs / 1000;
}

/** Normalizes a WebSocket URL to `origin + pathname` (dropping query/hash) for endpoint matching. */
export function normalizeSocketEndpoint(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "") || "/"}`;
  } catch {
    return null;
  }
}

function buildWsEndpointFromHost(hostOrEndpoint: string, useTls: boolean): string | null {
  const trimmed = hostOrEndpoint
    .trim()
    .replace(/^wss?:\/\//i, "")
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  if (!trimmed) return null;
  const suffix = trimmed.endsWith("/ws") ? "" : "/ws";
  return normalizeSocketEndpoint(`${useTls ? "wss" : "ws"}://${trimmed}${suffix}`);
}

/** Extracts expected daemon WebSocket endpoints from Vorteo's public window bootstrap globals. */
export function extractDaemonSocketEndpointsFromGlobals(globals: {
  initialConnection?: unknown;
  installation?: unknown;
}): string[] {
  const endpoints = new Set<string>();
  const conn = globals.initialConnection;
  if (typeof conn === "object" && conn !== null) {
    const listen = Reflect.get(conn, "listen");
    const useTls = Reflect.get(conn, "useTls") === true;
    if (typeof listen === "string") {
      const normalized = buildWsEndpointFromHost(listen, useTls);
      if (normalized) endpoints.add(normalized);
    }
  }
  const inst = globals.installation;
  const envs = typeof inst === "object" && inst !== null ? Reflect.get(inst, "environments") : null;
  if (Array.isArray(envs)) {
    for (const env of envs) {
      if (typeof env !== "object" || env === null) continue;
      const endpoint = Reflect.get(env, "endpoint");
      if (typeof endpoint !== "string") continue;
      const normalized = buildWsEndpointFromHost(endpoint, Reflect.get(env, "useTls") === true);
      if (normalized) endpoints.add(normalized);
    }
  }
  return [...endpoints];
}

function isDevReloadSocketPath(pathname: string): boolean {
  return pathname === "/hot" || pathname.startsWith("/__vite");
}

function isRelayClientSocketUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.searchParams.get("role") === "client" && parsed.searchParams.has("serverId");
  } catch {
    return false;
  }
}

function isCandidateDaemonTransportUrl(rawUrl: string): boolean {
  const normalized = normalizeSocketEndpoint(rawUrl);
  if (!normalized) return false;
  try {
    return !isDevReloadSocketPath(new URL(rawUrl).pathname);
  } catch {
    return false;
  }
}

export function isAllowedDaemonSocketUrl(
  rawUrl: string,
  allowedEndpoints: readonly string[] = [],
): boolean {
  if (allowedEndpoints.length === 0) return false;
  const normalized = normalizeSocketEndpoint(rawUrl);
  if (!normalized || !isCandidateDaemonTransportUrl(rawUrl)) return false;
  const allowedSet = new Set(
    allowedEndpoints.map((url) => normalizeSocketEndpoint(url)).filter(Boolean),
  );
  return allowedSet.has(normalized);
}

const DAEMON_CLIENT_TYPES = new Set(["mobile", "browser", "cli", "mcp", "hub"]);
const DAEMON_TOP_LEVEL_INBOUND_TYPES = new Set(["hello", "ping", "recording_state"]);

function parseJsonObject(payloadData: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(payloadData);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Matches Vorteo's `WSHelloMessageSchema` handshake fields. */
export function isDaemonHelloFrame(response: { opcode: number; payloadData: string }): boolean {
  if (response.opcode !== 1) return false;
  const parsed = parseJsonObject(response.payloadData);
  if (!parsed || parsed.type !== "hello") return false;
  return (
    typeof parsed.clientId === "string" &&
    parsed.clientId.length > 0 &&
    typeof parsed.clientType === "string" &&
    DAEMON_CLIENT_TYPES.has(parsed.clientType) &&
    typeof parsed.protocolVersion === "number" &&
    Number.isInteger(parsed.protocolVersion)
  );
}

/** Matches Vorteo's daemon `status` -> `server_info` (`ServerInfoStatusPayloadSchema`) reply. */
export function isDaemonServerInfoFrame(response: {
  opcode: number;
  payloadData: string;
}): boolean {
  if (response.opcode !== 1) return false;
  const parsed = parseJsonObject(response.payloadData);
  if (!parsed || parsed.type !== "session") return false;
  const message = parsed.message;
  if (typeof message !== "object" || message === null) return false;
  if (Reflect.get(message, "type") !== "status") return false;
  const payload = Reflect.get(message, "payload");
  if (typeof payload !== "object" || payload === null) return false;
  const status = Reflect.get(payload, "status");
  const serverId = Reflect.get(payload, "serverId");
  return status === "server_info" && typeof serverId === "string" && serverId.trim().length > 0;
}

/**
 * Classifies an outbound frame on an ALREADY positively identified daemon WebSocket connection.
 * Unrelated or malformed payloads return `null`.
 */
export function parseDaemonSocketMessageType(
  response: { opcode: number; payloadData: string },
  options: { socketUrl: string; matchedExplicitEndpoint: boolean; sawDaemonHandshake: boolean },
): string | null {
  if (response.opcode === 2) {
    if (
      options.matchedExplicitEndpoint ||
      options.sawDaemonHandshake ||
      isRelayClientSocketUrl(options.socketUrl)
    ) {
      return "binary";
    }
    return null;
  }
  if (response.opcode !== 1) return null;
  const parsed = parseJsonObject(response.payloadData);
  if (!parsed) return null;
  const outer = parsed.type;
  if (typeof outer !== "string") return null;
  if (outer === "session") {
    const message = parsed.message;
    if (typeof message !== "object" || message === null) return null;
    const inner: unknown = Reflect.get(message, "type");
    if (typeof inner !== "string" || inner.length === 0) return null;
    return `session/${inner}`;
  }
  if (DAEMON_TOP_LEVEL_INBOUND_TYPES.has(outer)) {
    return outer;
  }
  return null;
}

interface TimedBytes {
  at: number;
  bytes: number;
}

interface TrackedRequest {
  type: string;
  url: string;
  startedAt: number;
  chunks: TimedBytes[];
  finishedAt: number | null;
  finishedBytes: number;
}

interface RecordedSocketFrame {
  requestId: string;
  at: number;
  response: { opcode: number; payloadData: string };
}

/**
 * Records network and daemon WebSocket activity for one navigation through the DevTools protocol,
 * stamping every byte chunk and frame with its CDP monotonic timestamp so post-cutoff activity
 * never leaks into collected totals.
 */
export class NavigationRecorder {
  private activeLoaderId: string | null = null;
  private documentStartedAt: number | null = null;
  private readonly requests = new Map<string, TrackedRequest>();
  private readonly socketUrls = new Map<string, string>();
  private readonly socketFrames: RecordedSocketFrame[] = [];
  private readonly socketEarliestAt = new Map<string, number>();
  private readonly socketHelloAt = new Map<string, number>();
  private readonly socketServerInfoAt = new Map<string, number>();

  private recordSocketTimestamp(requestId: string, timestamp: number): void {
    const previous = this.socketEarliestAt.get(requestId);
    if (previous === undefined || timestamp < previous) {
      this.socketEarliestAt.set(requestId, timestamp);
    }
  }

  constructor(cdp: Pick<CDPSession, "on">) {
    cdp.on("Network.requestWillBeSent", (event) => {
      if (event.request.url === "about:blank") return;
      if (event.type === "Document" && this.documentStartedAt === null) {
        this.documentStartedAt = event.timestamp;
        this.activeLoaderId = event.loaderId;
      }
      if (this.activeLoaderId !== null && event.loaderId !== this.activeLoaderId) return;
      this.requests.set(event.requestId, {
        type: event.type ?? "Other",
        url: event.request.url,
        startedAt: event.timestamp,
        chunks: [],
        finishedAt: null,
        finishedBytes: 0,
      });
    });
    cdp.on("Network.responseReceived", (event) => {
      const request = this.requests.get(event.requestId);
      if (!request) return;
      if (event.type) request.type = event.type;
      if (event.response.encodedDataLength > 0) {
        request.chunks.push({ at: event.timestamp, bytes: event.response.encodedDataLength });
      }
    });
    cdp.on("Network.dataReceived", (event) => {
      const request = this.requests.get(event.requestId);
      if (request && event.encodedDataLength > 0) {
        request.chunks.push({ at: event.timestamp, bytes: event.encodedDataLength });
      }
    });
    cdp.on("Network.loadingFinished", (event) => {
      const request = this.requests.get(event.requestId);
      if (request) {
        request.finishedAt = event.timestamp;
        request.finishedBytes = event.encodedDataLength;
      }
    });
    cdp.on("Network.webSocketCreated", (event) => {
      if (this.documentStartedAt === null) return;
      this.socketUrls.set(event.requestId, event.url);
    });
    cdp.on("Network.webSocketWillSendHandshakeRequest", (event) => {
      if (!this.socketUrls.has(event.requestId)) return;
      this.recordSocketTimestamp(event.requestId, event.timestamp);
    });
    cdp.on("Network.webSocketHandshakeResponseReceived", (event) => {
      if (!this.socketUrls.has(event.requestId)) return;
      this.recordSocketTimestamp(event.requestId, event.timestamp);
    });
    cdp.on("Network.webSocketFrameSent", (event) => {
      if (!this.socketUrls.has(event.requestId)) return;
      this.recordSocketTimestamp(event.requestId, event.timestamp);
      const response = {
        opcode: event.response.opcode,
        payloadData: event.response.payloadData,
      };
      if (isDaemonHelloFrame(response)) {
        const previous = this.socketHelloAt.get(event.requestId);
        if (previous === undefined || event.timestamp < previous) {
          this.socketHelloAt.set(event.requestId, event.timestamp);
        }
      }
      this.socketFrames.push({
        requestId: event.requestId,
        at: event.timestamp,
        response,
      });
    });
    cdp.on("Network.webSocketFrameReceived", (event) => {
      if (!this.socketUrls.has(event.requestId)) return;
      this.recordSocketTimestamp(event.requestId, event.timestamp);
      if (
        isDaemonServerInfoFrame({
          opcode: event.response.opcode,
          payloadData: event.response.payloadData,
        })
      ) {
        const previous = this.socketServerInfoAt.get(event.requestId);
        if (previous === undefined || event.timestamp < previous) {
          this.socketServerInfoAt.set(event.requestId, event.timestamp);
        }
      }
    });
  }

  reset(): void {
    this.activeLoaderId = null;
    this.documentStartedAt = null;
    this.requests.clear();
    this.socketUrls.clear();
    this.socketFrames.length = 0;
    this.socketEarliestAt.clear();
    this.socketHelloAt.clear();
    this.socketServerInfoAt.clear();
  }

  stylesheetUrls(cutoffCdpTimestamp: number): string[] {
    const urls: string[] = [];
    for (const request of this.requests.values()) {
      if (request.type === "Stylesheet" && request.startedAt <= cutoffCdpTimestamp) {
        urls.push(request.url);
      }
    }
    return urls;
  }

  private collectRequests(cutoffCdpTimestamp: number) {
    let scriptWireBytes = 0;
    let stylesheetWireBytes = 0;
    let scriptRequests = 0;
    let stylesheetRequests = 0;
    for (const request of this.requests.values()) {
      if (request.startedAt > cutoffCdpTimestamp) continue;
      let chunkBytes = 0;
      for (const chunk of request.chunks) {
        if (chunk.at <= cutoffCdpTimestamp) chunkBytes += chunk.bytes;
      }
      const bytes =
        request.finishedAt !== null && request.finishedAt <= cutoffCdpTimestamp
          ? Math.max(request.finishedBytes, chunkBytes)
          : chunkBytes;
      if (request.type === "Script") {
        scriptWireBytes += bytes;
        scriptRequests += 1;
      } else if (request.type === "Stylesheet") {
        stylesheetWireBytes += bytes;
        stylesheetRequests += 1;
      }
    }
    return { scriptWireBytes, stylesheetWireBytes, scriptRequests, stylesheetRequests };
  }

  private collectDaemonSockets(
    cutoffCdpTimestamp: number,
    allowedDaemonEndpoints: readonly string[],
  ) {
    const identifiedDaemonSockets = new Map<
      string,
      { matchedExplicitEndpoint: boolean; sawDaemonHandshake: boolean }
    >();
    for (const [requestId, socketUrl] of this.socketUrls.entries()) {
      if (!isCandidateDaemonTransportUrl(socketUrl)) continue;
      const earliestAt = this.socketEarliestAt.get(requestId);
      const matchedExplicitEndpoint =
        earliestAt !== undefined &&
        earliestAt <= cutoffCdpTimestamp &&
        isAllowedDaemonSocketUrl(socketUrl, allowedDaemonEndpoints);
      const helloAt = this.socketHelloAt.get(requestId);
      const serverInfoAt = this.socketServerInfoAt.get(requestId);
      const sawDaemonHandshake =
        helloAt !== undefined &&
        helloAt <= cutoffCdpTimestamp &&
        serverInfoAt !== undefined &&
        serverInfoAt <= cutoffCdpTimestamp;
      if (matchedExplicitEndpoint || sawDaemonHandshake) {
        identifiedDaemonSockets.set(requestId, { matchedExplicitEndpoint, sawDaemonHandshake });
      }
    }

    const bootSocketMessageTypes: Record<string, number> = {};
    if (identifiedDaemonSockets.size === 0) {
      return { bootSocketMessages: null as number | null, bootSocketMessageTypes };
    }

    let bootSocketMessages = 0;
    for (const frame of this.socketFrames) {
      if (frame.at > cutoffCdpTimestamp) continue;
      const identity = identifiedDaemonSockets.get(frame.requestId);
      const socketUrl = this.socketUrls.get(frame.requestId);
      if (!identity || !socketUrl) continue;
      const messageType = parseDaemonSocketMessageType(frame.response, {
        socketUrl,
        matchedExplicitEndpoint: identity.matchedExplicitEndpoint,
        sawDaemonHandshake: identity.sawDaemonHandshake,
      });
      if (!messageType) continue;
      bootSocketMessages += 1;
      bootSocketMessageTypes[messageType] = (bootSocketMessageTypes[messageType] ?? 0) + 1;
    }
    return { bootSocketMessages: bootSocketMessages as number | null, bootSocketMessageTypes };
  }

  /**
   * Aggregates encoded bytes and daemon WebSocket frames observed on or before `cutoffCdpTimestamp`
   * (on CDP's monotonic clock). Post-cutoff chunks, post-cutoff completions, and unrelated sockets
   * are excluded. When no daemon socket is positively identified by either an explicit allowlist
   * endpoint or a verified `hello` + `server_info` protocol handshake, `bootSocketMessages` is
   * reported as `null` (unavailable) rather than `0`.
   */
  collect(cutoffCdpTimestamp: number, allowedDaemonEndpoints: readonly string[] = []) {
    if (this.documentStartedAt === null) throw new Error("The navigation sent no document request");
    return {
      ...this.collectRequests(cutoffCdpTimestamp),
      ...this.collectDaemonSockets(cutoffCdpTimestamp, allowedDaemonEndpoints),
    };
  }
}

export interface ColdReloadSession {
  measure: () => Promise<ColdReloadRun>;
}

export async function startColdReloadSession(
  page: Page,
  budget: ColdReloadBudget,
): Promise<ColdReloadSession> {
  await page.addInitScript(() => {
    const tasks: LongTaskEntry[] = [];
    window.__VORTEO_COLD_RELOAD_LONG_TASKS__ = tasks;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          tasks.push({ startTime: entry.startTime, duration: entry.duration });
      }).observe({ type: "longtask", buffered: true });
    } catch {
      // Browsers without Long Tasks report zero blocking time; Chromium always has it.
    }
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Performance.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  const recorder = new NavigationRecorder(cdp);

  return {
    measure: async () => {
      recorder.reset();
      await page.goto(budget.path, { waitUntil: "commit" });
      await page.waitForFunction(
        (selector) => {
          const element = document.querySelector(selector);
          if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement))
            return false;
          return !element.disabled && !element.readOnly && element.getClientRects().length > 0;
        },
        budget.composerSelector,
        { polling: "raf", timeout: 60_000 },
      );

      // Focus the composer, position the caret at the end so restored drafts deterministically
      // append our probe character, and stamp performance.now() synchronously inside the input
      // handler when that exact edit takes effect. Always undo the probe character and restore
      // the original selection in finally — even if acknowledgment or telemetry fails.
      const composer = page.locator(budget.composerSelector).first();
      await composer.focus();
      const probeState = await page.evaluate((selector) => {
        const element = document.querySelector(selector);
        if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)) {
          throw new Error(`Composer not found for selector: ${selector}`);
        }
        window.__VORTEO_COLD_RELOAD_ACK_CLEANUP__?.();
        const initialValue = element.value;
        const initialSelectionStart = element.selectionStart;
        const initialSelectionEnd = element.selectionEnd;
        const nextChar = initialValue.endsWith("x") ? "q" : "x";
        const expectedValue = initialValue + nextChar;
        element.focus();
        element.setSelectionRange(initialValue.length, initialValue.length);
        window.__VORTEO_COLD_RELOAD_ACK_MS__ = null;
        const onInput = () => {
          if (element.value === expectedValue) {
            window.__VORTEO_COLD_RELOAD_ACK_MS__ = performance.now();
            element.removeEventListener("input", onInput);
            window.__VORTEO_COLD_RELOAD_ACK_CLEANUP__ = null;
          }
        };
        element.addEventListener("input", onInput);
        window.__VORTEO_COLD_RELOAD_ACK_CLEANUP__ = () => {
          element.removeEventListener("input", onInput);
          window.__VORTEO_COLD_RELOAD_ACK_CLEANUP__ = null;
        };
        return {
          probeChar: nextChar,
          initialValue,
          expectedValue,
          initialSelectionStart,
          initialSelectionEnd,
        };
      }, budget.composerSelector);

      let composerInteractiveMs: number;
      let network: ReturnType<NavigationRecorder["collect"]>;
      let stylesheetUrls: string[];
      try {
        await page.keyboard.type(probeState.probeChar);
        await page.waitForFunction(() => window.__VORTEO_COLD_RELOAD_ACK_MS__ !== null, undefined, {
          polling: "raf",
          timeout: 10_000,
        });
        const stamped = await page.evaluate(() => window.__VORTEO_COLD_RELOAD_ACK_MS__);
        if (typeof stamped !== "number" || !Number.isFinite(stamped)) {
          throw new Error("Composer input acknowledgment did not record a timestamp");
        }
        composerInteractiveMs = stamped;

        // Align the browser's acknowledged-input timestamp onto CDP's monotonic clock.
        const evalBeforeMs = await page.evaluate(() => performance.now());
        const { metrics } = await cdp.send("Performance.getMetrics");
        const evalAfterMs = await page.evaluate(() => performance.now());
        const cdpNowSec = metrics.find((metric) => metric.name === "Timestamp")?.value;
        if (typeof cdpNowSec !== "number" || !Number.isFinite(cdpNowSec)) {
          throw new Error("CDP Performance.getMetrics did not return a Timestamp");
        }
        const cutoffCdpTimestamp = alignBrowserTimeToCdpSeconds({
          ackPerfNowMs: composerInteractiveMs,
          evalBeforeMs,
          cdpNowSec,
          evalAfterMs,
        });

        const discoveredEndpoints = await page.evaluate(() => ({
          initialConnection: Reflect.get(window, "__PASEO_INITIAL_DAEMON_CONNECTION__"),
          installation: Reflect.get(window, "__VORTEO_EXECUTION_INSTALLATION__"),
        }));
        const allowedDaemonEndpoints =
          budget.daemonSocketUrls.length > 0
            ? budget.daemonSocketUrls
            : extractDaemonSocketEndpointsFromGlobals(discoveredEndpoints);

        network = recorder.collect(cutoffCdpTimestamp, allowedDaemonEndpoints);
        stylesheetUrls = recorder.stylesheetUrls(cutoffCdpTimestamp);
      } finally {
        await page.evaluate(() => {
          window.__VORTEO_COLD_RELOAD_ACK_CLEANUP__?.();
        });
        const needsBackspace = await page.evaluate(
          ({ selector, expectedValue }) => {
            const element = document.querySelector(selector);
            if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)) {
              return false;
            }
            if (element.value !== expectedValue) return false;
            element.focus();
            element.setSelectionRange(element.value.length, element.value.length);
            return true;
          },
          { selector: budget.composerSelector, expectedValue: probeState.expectedValue },
        );
        if (needsBackspace) {
          await page.keyboard.press("Backspace");
        }
        await page.evaluate(
          ({ selector, start, end }) => {
            const element = document.querySelector(selector);
            if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)) {
              return;
            }
            if (typeof start === "number" && typeof end === "number") {
              const clampedStart = Math.min(start, element.value.length);
              const clampedEnd = Math.min(end, element.value.length);
              element.setSelectionRange(clampedStart, clampedEnd);
            }
          },
          {
            selector: budget.composerSelector,
            start: probeState.initialSelectionStart,
            end: probeState.initialSelectionEnd,
          },
        );
      }

      const browser = await page.evaluate(
        ({ cutoff, cdpStylesheetUrls }) => {
          const tasks = (window.__VORTEO_COLD_RELOAD_LONG_TASKS__ ?? [])
            .filter((task) => task.startTime <= cutoff)
            .map((task) => ({
              startTime: task.startTime,
              duration: Math.min(task.duration, Math.max(0, cutoff - task.startTime)),
            }))
            .filter((task) => task.duration > 50);
          const stylesheetSet = new Set(cdpStylesheetUrls);
          for (const link of document.querySelectorAll('link[rel~="stylesheet"]')) {
            const href = (link as HTMLLinkElement).href;
            if (href) stylesheetSet.add(href);
          }
          const resources = performance
            .getEntriesByType("resource")
            .filter((entry) => entry.startTime <= cutoff);
          const blockingStylesheets = resources.filter(
            (entry) =>
              Reflect.get(entry, "renderBlockingStatus") === "blocking" &&
              stylesheetSet.has(entry.name),
          ).length;
          const blockingScripts = resources.filter(
            (entry) =>
              Reflect.get(entry, "renderBlockingStatus") === "blocking" &&
              Reflect.get(entry, "initiatorType") === "script",
          ).length;
          return {
            totalBlockingTimeMs: tasks.reduce((sum, task) => sum + (task.duration - 50), 0),
            longTasks: tasks.length,
            longestTaskMs: tasks.reduce((longest, task) => Math.max(longest, task.duration), 0),
            blockingStylesheets,
            blockingScripts,
          };
        },
        { cutoff: composerInteractiveMs, cdpStylesheetUrls: stylesheetUrls },
      );
      return {
        composerInteractiveMs: Math.round(composerInteractiveMs),
        totalBlockingTimeMs: Math.round(browser.totalBlockingTimeMs),
        longTasks: browser.longTasks,
        longestTaskMs: Math.round(browser.longestTaskMs),
        blockingStylesheets: browser.blockingStylesheets,
        blockingScripts: browser.blockingScripts,
        ...network,
      };
    },
  };
}
