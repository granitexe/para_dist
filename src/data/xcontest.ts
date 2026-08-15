import { Gunzip } from "fflate";

export type ConnectionState =
  | "connecting"
  | "authenticating"
  | "live"
  | "reconnecting"
  | "offline"
  | "protocol-error";

export interface XContestUserInfo {
  readonly uid: string;
  readonly username: string;
  readonly fullname?: string;
  readonly nationality?: string;
}

export interface XContestStaticInfo {
  readonly user: XContestUserInfo;
  readonly faiClass: string;
  readonly simulation: boolean;
  readonly [key: string]: unknown;
}

export interface XContestFixDetails {
  readonly b?: number;
  readonly g?: number;
  readonly t?: string;
  readonly [key: string]: unknown;
}

export interface XContestFlightInfo {
  readonly lastFix: readonly [number, number, number, XContestFixDetails?];
  readonly metadata: { readonly t: string; readonly [key: string]: unknown };
  readonly isFlight: boolean;
  readonly landed: boolean;
  readonly [key: string]: unknown;
}

export interface LiveDataset {
  readonly staticByFlight: ReadonlyMap<string, XContestStaticInfo>;
  readonly infoByFlight: ReadonlyMap<string, XContestFlightInfo>;
  readonly receivedAtMs: number;
}

export interface XContestLiveClientOptions {
  readonly now?: () => number;
  readonly socketFactory?: (url: string) => WebSocket;
  readonly onDataset: (dataset: LiveDataset) => void;
  readonly onConnectionState: (state: ConnectionState) => void;
}

const XCONTEST_LIVE_URL = "wss://live2.xcontest.org/websock/webclient";
const XCONTEST_CONTEST = "live9999";
const XCONTEST_CHALLENGE_KEY =
  "bjIsOZnTlI5ktxO7uGTmJyfxBIonEtrwFPIaePVPPcAKj9YNlrm2TItjePlPySkD";
export const FRESH_FIX_MS = 120_000;

const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RETRY_SECONDS = [1, 2, 4, 8, 15, 30] as const;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwn(object: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function assertSafeJson(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSafeJson(item);
    }
    return;
  }
  if (!isPlainObject(value)) {
    return;
  }
  for (const key of Object.keys(value)) {
    if (
      key === "__proto__" ||
      key === "prototype" ||
      key === "constructor"
    ) {
      throw new Error("Unsafe protocol key");
    }
    assertSafeJson(value[key]);
  }
}

function cloneJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneJson);
  }
  if (isPlainObject(value)) {
    const clone: Record<string, unknown> = Object.create(null);
    for (const [key, child] of Object.entries(value)) {
      clone[key] = cloneJson(child);
    }
    return clone;
  }
  return value;
}

function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isPlainObject(patch)) {
    return cloneJson(patch);
  }

  const merged: Record<string, unknown> = Object.create(null);
  if (isPlainObject(target)) {
    for (const [key, value] of Object.entries(target)) {
      merged[key] = cloneJson(value);
    }
  }

  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete merged[key];
    } else {
      merged[key] = mergePatch(isPlainObject(target) ? target[key] : undefined, value);
    }
  }
  return merged;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sanitizeStaticInfo(value: unknown): XContestStaticInfo | undefined {
  if (!isPlainObject(value) || !isPlainObject(value.user)) {
    return undefined;
  }

  const uid = value.user.uid;
  const username = value.user.username;
  const fullname = value.user.fullname;
  const nationality = value.user.nationality;
  if (
    typeof uid !== "string" ||
    uid.trim().length === 0 ||
    uid.length > 128 ||
    typeof username !== "string" ||
    username.trim().length === 0 ||
    username.length > 64 ||
    (fullname !== undefined &&
      (typeof fullname !== "string" || fullname.length > 200)) ||
    (nationality !== undefined &&
      (typeof nationality !== "string" || !/^[a-z]{2}$/i.test(nationality))) ||
    typeof value.faiClass !== "string" ||
    typeof value.simulation !== "boolean"
  ) {
    return undefined;
  }

  const copy = cloneJson(value) as Record<string, unknown>;
  const user = copy.user as Record<string, unknown>;
  user.uid = uid.trim();
  user.username = username.trim();
  if (typeof fullname === "string") {
    user.fullname = fullname.trim();
  }
  if (typeof nationality === "string") {
    user.nationality = nationality.toUpperCase();
  }
  return copy as unknown as XContestStaticInfo;
}

function sanitizeFlightInfo(value: unknown): XContestFlightInfo | undefined {
  if (
    !isPlainObject(value) ||
    !Array.isArray(value.lastFix) ||
    value.lastFix.length < 3 ||
    !isFiniteNumber(value.lastFix[0]) ||
    value.lastFix[0] < -180 ||
    value.lastFix[0] > 180 ||
    !isFiniteNumber(value.lastFix[1]) ||
    value.lastFix[1] < -90 ||
    value.lastFix[1] > 90 ||
    !isFiniteNumber(value.lastFix[2]) ||
    typeof value.isFlight !== "boolean" ||
    typeof value.landed !== "boolean"
  ) {
    return undefined;
  }

  const details = value.lastFix[3];
  if (
    details !== undefined &&
    (!isPlainObject(details) ||
      (details.b !== undefined && !isFiniteNumber(details.b)) ||
      (details.g !== undefined && !isFiniteNumber(details.g)) ||
      (details.t !== undefined && typeof details.t !== "string"))
  ) {
    return undefined;
  }

  let fixTime: unknown;
  if (value.metadata !== undefined) {
    if (!isPlainObject(value.metadata)) {
      return undefined;
    }
    fixTime = value.metadata.t;
  } else if (isPlainObject(details)) {
    fixTime = details.t;
  }
  if (
    typeof fixTime !== "string" ||
    !Number.isFinite(Date.parse(fixTime))
  ) {
    return undefined;
  }

  const copy = cloneJson(value) as Record<string, unknown>;
  if (!isPlainObject(copy.metadata)) {
    const metadata: Record<string, unknown> = Object.create(null);
    metadata.t = fixTime;
    copy.metadata = metadata;
  }
  return copy as unknown as XContestFlightInfo;
}

function parseEnvelope(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error("Malformed protocol JSON");
  }
  if (!isPlainObject(parsed) || !hasOwn(parsed, "tag") || typeof parsed.tag !== "string") {
    throw new Error("Malformed protocol envelope");
  }
  return parsed;
}

function assertSafeObjectKeys(value: Record<string, unknown>): void {
  for (const key of Object.keys(value)) {
    if (
      key === "__proto__" ||
      key === "prototype" ||
      key === "constructor"
    ) {
      throw new Error("Unsafe protocol key");
    }
  }
}

function validateFlightMap(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error("Malformed protocol map");
  }
  assertSafeJson(value);
  for (const id of Object.keys(value)) {
    if (!UUID_PATTERN.test(id)) {
      throw new Error("Malformed flight identifier");
    }
  }
  return value;
}

function readCoreMap(
  envelope: Record<string, unknown>,
  field: "static" | "info",
): Record<string, unknown> {
  assertSafeObjectKeys(envelope);
  if (!hasOwn(envelope, field)) {
    throw new Error("Missing protocol map");
  }
  return validateFlightMap(envelope[field]);
}

function readMergeInfoMap(
  envelope: Record<string, unknown>,
): Record<string, unknown> {
  assertSafeObjectKeys(envelope);
  if (!hasOwn(envelope, "merge") || !isPlainObject(envelope.merge)) {
    throw new Error("Malformed merge envelope");
  }
  assertSafeObjectKeys(envelope.merge);
  if (!hasOwn(envelope.merge, "info")) {
    return Object.create(null) as Record<string, unknown>;
  }
  return validateFlightMap(envelope.merge.info);
}

function joinChunks(chunks: readonly Uint8Array[], length: number): Uint8Array {
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function decompressNative(bytes: Uint8Array): Promise<Uint8Array> {
  const sourceBuffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const stream = new Blob([sourceBuffer])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;

  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        break;
      }
      length += result.value.byteLength;
      if (length > MAX_DECOMPRESSED_BYTES) {
        await reader.cancel();
        throw new Error("Decompressed protocol frame is too large");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return joinChunks(chunks, length);
}

function decompressFallback(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  let tooLarge = false;
  const inflater = new Gunzip((chunk) => {
    length += chunk.byteLength;
    if (length > MAX_DECOMPRESSED_BYTES) {
      tooLarge = true;
      return;
    }
    chunks.push(chunk);
  });
  inflater.push(bytes, true);
  if (tooLarge) {
    throw new Error("Decompressed protocol frame is too large");
  }
  return joinChunks(chunks, length);
}

async function decodeCompressedFrame(bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > MAX_FRAME_BYTES) {
    throw new Error("Compressed protocol frame is too large");
  }
  const output =
    typeof globalThis.DecompressionStream === "function"
      ? await decompressNative(bytes)
      : decompressFallback(bytes);
  return textDecoder.decode(output);
}

async function frameBytes(data: unknown): Promise<Uint8Array> {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    if (data.size > MAX_FRAME_BYTES) {
      throw new Error("Binary protocol frame is too large");
    }
    return new Uint8Array(await data.arrayBuffer());
  }
  throw new Error("Unsupported protocol frame");
}

export class XContestLiveClient {
  private readonly now: () => number;
  private readonly socketFactory: (url: string) => WebSocket;
  private readonly onDataset: (dataset: LiveDataset) => void;
  private readonly onConnectionState: (state: ConnectionState) => void;
  private staticByFlight = new Map<string, XContestStaticInfo>();
  private infoByFlight = new Map<string, XContestFlightInfo>();
  private requestedStaticIds = new Set<string>();
  private socket: WebSocket | undefined;
  private generation = 0;
  private frameQueue = Promise.resolve();
  private hasBaseline = false;
  private authenticated = false;
  private stopped = true;
  private suspended = false;
  private protocolLatched = false;
  private retryAttempt = 0;
  private retryTimer: number | undefined;
  private state: ConnectionState | undefined;

  constructor(options: XContestLiveClientOptions) {
    this.now = options.now ?? Date.now;
    this.socketFactory = options.socketFactory ?? ((url) => new WebSocket(url));
    this.onDataset = options.onDataset;
    this.onConnectionState = options.onConnectionState;
  }

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.suspended = false;
    this.protocolLatched = false;
    globalThis.addEventListener?.("online", this.handleOnline);
    this.connect();
  }

  suspend(): void {
    if (this.stopped || this.suspended) {
      return;
    }
    this.suspended = true;
    this.clearRetryTimer();
    this.invalidateSocket();
    this.emitState("offline");
  }

  resume(): void {
    if (this.stopped) {
      return;
    }
    this.suspended = false;
    if (this.protocolLatched) {
      this.emitState("protocol-error");
      return;
    }
    if (!this.socket) {
      this.connect();
    }
  }

  retry(): void {
    if (this.stopped) {
      return;
    }
    this.protocolLatched = false;
    this.retryAttempt = 0;
    this.clearRetryTimer();
    this.invalidateSocket();
    if (!this.suspended) {
      this.connect();
    }
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.clearRetryTimer();
    globalThis.removeEventListener?.("online", this.handleOnline);
    this.invalidateSocket();
  }

  private readonly handleOnline = (): void => {
    if (
      !this.stopped &&
      !this.suspended &&
      !this.protocolLatched &&
      !this.socket
    ) {
      this.retryAttempt = 0;
      this.connect();
    }
  };

  private isBrowserOnline(): boolean {
    return typeof navigator === "undefined" || navigator.onLine !== false;
  }

  private emitState(next: ConnectionState): void {
    if (this.state === next) {
      return;
    }
    this.state = next;
    this.onConnectionState(next);
  }

  private connect(): void {
    if (this.stopped || this.suspended || this.protocolLatched) {
      return;
    }
    if (!this.isBrowserOnline()) {
      this.emitState("offline");
      return;
    }

    this.clearRetryTimer();
    const generation = ++this.generation;
    this.infoByFlight = new Map();
    this.requestedStaticIds = new Set();
    this.hasBaseline = false;
    this.authenticated = false;
    this.frameQueue = Promise.resolve();
    this.emitState("connecting");

    let socket: WebSocket;
    try {
      socket = this.socketFactory(XCONTEST_LIVE_URL);
    } catch {
      this.scheduleReconnect(generation);
      return;
    }
    this.socket = socket;
    socket.binaryType = "arraybuffer";

    socket.onopen = () => {
      if (this.isCurrent(generation, socket)) {
        this.emitState("authenticating");
      }
    };
    socket.onmessage = (event) => {
      const data = event.data as unknown;
      this.frameQueue = this.frameQueue
        .then(async () => {
          if (!this.isCurrent(generation, socket)) {
            return;
          }
          await this.processFrame(data, generation, socket);
        })
        .catch(() => {
          if (this.isCurrent(generation, socket)) {
            this.failProtocol(generation, socket);
          }
        });
    };
    socket.onclose = () => {
      if (!this.isCurrent(generation, socket)) {
        return;
      }
      this.socket = undefined;
      ++this.generation;
      this.infoByFlight = new Map();
      this.requestedStaticIds = new Set();
      this.hasBaseline = false;
      this.authenticated = false;
      if (!this.stopped && !this.suspended && !this.protocolLatched) {
        this.scheduleReconnect(this.generation);
      }
    };
    socket.onerror = () => {
      if (this.isCurrent(generation, socket) && !this.protocolLatched) {
        this.emitState(this.isBrowserOnline() ? "reconnecting" : "offline");
      }
    };
  }

  private isCurrent(generation: number, socket: WebSocket): boolean {
    return generation === this.generation && socket === this.socket;
  }

  private invalidateSocket(): void {
    const socket = this.socket;
    this.socket = undefined;
    ++this.generation;
    this.infoByFlight = new Map();
    this.requestedStaticIds = new Set();
    this.hasBaseline = false;
    this.authenticated = false;
    if (socket) {
      try {
        socket.close(1000, "client lifecycle");
      } catch {
        // The generation token already makes late events inert.
      }
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  private scheduleReconnect(generation: number): void {
    if (
      generation !== this.generation ||
      this.stopped ||
      this.suspended ||
      this.protocolLatched
    ) {
      return;
    }
    if (!this.isBrowserOnline()) {
      this.emitState("offline");
      return;
    }

    this.emitState("reconnecting");
    const baseSeconds = RETRY_SECONDS[Math.min(this.retryAttempt, RETRY_SECONDS.length - 1)]!;
    this.retryAttempt += 1;
    const delayMs = baseSeconds * 1_000 * (0.8 + Math.random() * 0.4);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (generation === this.generation) {
        this.connect();
      }
    }, delayMs);
  }

  private async processFrame(
    data: unknown,
    generation: number,
    socket: WebSocket,
  ): Promise<void> {
    if (!this.authenticated) {
      if (typeof data === "string") {
        throw new Error("Expected binary challenge");
      }
      const challenge = await frameBytes(data);
      if (challenge.byteLength !== 128) {
        throw new Error("Invalid challenge length");
      }
      const cryptoApi = globalThis.crypto;
      if (!cryptoApi?.subtle) {
        throw new Error("Web Crypto is unavailable");
      }
      const key = await cryptoApi.subtle.importKey(
        "raw",
        textEncoder.encode(XCONTEST_CHALLENGE_KEY),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const challengeBuffer = challenge.buffer.slice(
        challenge.byteOffset,
        challenge.byteOffset + challenge.byteLength,
      ) as ArrayBuffer;
      const signature = await cryptoApi.subtle.sign(
        "HMAC",
        key,
        challengeBuffer,
      );
      if (signature.byteLength !== 32 || !this.isCurrent(generation, socket)) {
        if (signature.byteLength !== 32) {
          throw new Error("Invalid challenge response");
        }
        return;
      }
      socket.send(signature);
      socket.send(
        JSON.stringify({
          tag: "WebFilterContest",
          contest: XCONTEST_CONTEST,
          staticInfos: this.staticByFlight.size === 0,
        }),
      );
      socket.send(JSON.stringify({ tag: "WebFollow", contents: [] }));
      this.authenticated = true;
      return;
    }

    let text: string;
    if (typeof data === "string") {
      if (data.length > MAX_FRAME_BYTES) {
        throw new Error("Text protocol frame is too large");
      }
      if (textEncoder.encode(data).byteLength > MAX_FRAME_BYTES) {
        throw new Error("Text protocol frame is too large");
      }
      text = data;
    } else {
      const compressed = await frameBytes(data);
      text = await decodeCompressedFrame(compressed);
    }
    if (!this.isCurrent(generation, socket)) {
      return;
    }

    const envelope = parseEnvelope(text);
    switch (envelope.tag) {
      case "LiveStaticInfos":
        this.applyStaticInfos(readCoreMap(envelope, "static"));
        break;
      case "LiveFlightInfos":
        this.applyFlightBaseline(readCoreMap(envelope, "info"));
        this.hasBaseline = true;
        this.retryAttempt = 0;
        this.emitState("live");
        break;
      case "LiveFlightMerge":
        if (this.hasBaseline) {
          this.applyFlightMerge(readMergeInfoMap(envelope));
        }
        break;
      default:
        return;
    }

    if (this.hasBaseline) {
      this.requestMissingStatic(socket);
      this.publishDataset();
    }
  }

  private applyStaticInfos(contents: Record<string, unknown>): void {
    for (const [flightId, raw] of Object.entries(contents)) {
      const info = sanitizeStaticInfo(raw);
      if (info) {
        this.staticByFlight.set(flightId, info);
        this.requestedStaticIds.delete(flightId);
      }
    }
  }

  private applyFlightBaseline(contents: Record<string, unknown>): void {
    const next = new Map<string, XContestFlightInfo>();
    for (const [flightId, raw] of Object.entries(contents)) {
      const info = sanitizeFlightInfo(raw);
      if (info) {
        next.set(flightId, info);
      }
    }
    this.infoByFlight = next;
  }

  private applyFlightMerge(contents: Record<string, unknown>): void {
    const next = new Map(this.infoByFlight);
    for (const [flightId, patch] of Object.entries(contents)) {
      if (patch === null) {
        next.delete(flightId);
        continue;
      }
      const merged = mergePatch(next.get(flightId), patch);
      const info = sanitizeFlightInfo(merged);
      if (info) {
        next.set(flightId, info);
      } else {
        next.delete(flightId);
      }
    }
    this.infoByFlight = next;
  }

  private requestMissingStatic(socket: WebSocket): void {
    const missing: string[] = [];
    for (const flightId of this.infoByFlight.keys()) {
      if (
        !this.staticByFlight.has(flightId) &&
        !this.requestedStaticIds.has(flightId)
      ) {
        this.requestedStaticIds.add(flightId);
        missing.push(flightId);
      }
    }
    if (missing.length > 0) {
      socket.send(JSON.stringify({ tag: "WebRequestInfo", contents: missing }));
    }
  }

  private publishDataset(): void {
    this.onDataset({
      staticByFlight: new Map(this.staticByFlight),
      infoByFlight: new Map(this.infoByFlight),
      receivedAtMs: this.now(),
    });
  }

  private failProtocol(generation: number, socket: WebSocket): void {
    if (!this.isCurrent(generation, socket)) {
      return;
    }
    this.protocolLatched = true;
    this.clearRetryTimer();
    this.socket = undefined;
    ++this.generation;
    this.infoByFlight = new Map();
    this.requestedStaticIds = new Set();
    this.hasBaseline = false;
    this.authenticated = false;
    this.emitState("protocol-error");
    try {
      socket.close(1002, "protocol error");
    } catch {
      // The protocol latch and generation token are authoritative.
    }
  }
}
