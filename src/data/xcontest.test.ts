import { describe, expect, it, vi } from "vitest";
import { gzipSync } from "fflate";
import { XContestLiveClient, type ConnectionState } from "./xcontest";

const FLIGHT_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_FLIGHT_ID = "22222222-2222-4222-8222-222222222222";
const CHALLENGE_BASE64 =
  "fRL4SQ5M1w/WzfUDpZkJm1QejxGU7AecnMg4WVeliBAw4gR7JIPcTQLvjTBL7tz2KDZFuSG6rYMKWwbnSoJemsf11GnNXi2M9Oo8qnaYPtmkgY6h/7Yx4/svS3itscz+XGaiFUCy8mnLoqcruhgwiyDUeQMbn7earHdYmWefwDA=";
const RESPONSE_BASE64 = "hap+96bIr54otjRhuEqV4oj4zAi8qbzwWZ1VltQUEI8=";

class FakeSocket {
  binaryType: BinaryType = "blob";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly sent: unknown[] = [];
  closeCount = 0;

  send(data: unknown) {
    this.sent.push(data);
  }

  close() {
    this.closeCount += 1;
    this.onclose?.({} as CloseEvent);
  }

  open() {
    this.onopen?.({} as Event);
  }

  message(data: unknown) {
    this.onmessage?.({ data } as MessageEvent);
  }

  networkClose() {
    this.onclose?.({} as CloseEvent);
  }
}

function decodeBase64(value: string) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function encodeBase64(value: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(value)));
}

function parseSentMessage(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected an outgoing JSON object");
  }
  return parsed as Record<string, unknown>;
}

async function authenticate(socket: FakeSocket) {
  socket.open();
  socket.message(new Uint8Array(128).buffer);
  await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThanOrEqual(3));
}

function staticEnvelope(
  flightId = FLIGHT_ID,
  uid = "pilot-1",
  username = "pilot",
) {
  return { tag: "LiveStaticInfos", static: {
    [flightId]: {
      user: { uid, username },
      faiClass: "FAI-3 (PG)",
      simulation: false,
    },
  } };
}

function flightRecord(altitude = 1_800) {
  return {
    lastFix: [
      14,
      46,
      altitude,
      { g: altitude - 5, t: "2026-08-15T20:00:00.000Z" },
    ],
    isFlight: true,
    landed: false,
    optional: { keep: true, remove: true },
  };
}

describe("XContestLiveClient", () => {
  it("answers the captured challenge and publishes a complete baseline", async () => {
    const socket = new FakeSocket();
    const states: ConnectionState[] = [];
    const onDataset = vi.fn();
    const client = new XContestLiveClient({
      now: () => 1_000,
      socketFactory: () => socket as unknown as WebSocket,
      onDataset,
      onConnectionState: (state) => states.push(state),
    });

    client.start();
    socket.open();
    expect(socket.binaryType).toBe("arraybuffer");
    expect(states).toEqual(["connecting", "authenticating"]);

    socket.message(decodeBase64(CHALLENGE_BASE64).buffer);
    await vi.waitFor(() => expect(socket.sent).toHaveLength(3));
    expect(encodeBase64(socket.sent[0] as ArrayBuffer)).toBe(RESPONSE_BASE64);
    expect(JSON.parse(socket.sent[1] as string)).toEqual({
      tag: "WebFilterContest",
      contest: "live9999",
      staticInfos: true,
    });
    expect(JSON.parse(socket.sent[2] as string)).toEqual({
      tag: "WebFollow",
      contents: [],
    });

    socket.message(
      JSON.stringify({ tag: "LiveStaticInfos", static: {
        [FLIGHT_ID]: {
          user: { uid: "pilot-1", username: "zgarcia", fullname: "Zoë García" },
          faiClass: "FAI-3 (PG)",
          simulation: false,
        },
      } }),
    );
    socket.message(
      JSON.stringify({ tag: "LiveFlightInfos", info: {
        [FLIGHT_ID]: {
          lastFix: [
            14,
            46,
            1800,
            { g: 1795, t: "2026-08-15T20:00:00.000Z" },
          ],
          isFlight: true,
          landed: false,
        },
      } }),
    );

    await vi.waitFor(() => expect(onDataset).toHaveBeenCalledOnce());
    const dataset = onDataset.mock.calls[0]?.[0];
    expect(dataset?.receivedAtMs).toBe(1_000);
    expect(dataset?.staticByFlight.get(FLIGHT_ID)?.user.username).toBe("zgarcia");
    expect(dataset?.infoByFlight.get(FLIGHT_ID)?.lastFix[2]).toBe(1800);
    expect(states.at(-1)).toBe("live");
    client.stop();
  });

  it("decodes delayed gzip before later text and applies RFC 7396 merges in order", async () => {
    const socket = new FakeSocket();
    const onDataset = vi.fn();
    const client = new XContestLiveClient({
      socketFactory: () => socket as unknown as WebSocket,
      onDataset,
      onConnectionState: vi.fn(),
    });
    client.start();
    await authenticate(socket);
    socket.message(JSON.stringify(staticEnvelope()));

    const blocked = Promise.withResolvers<void>();
    const compressed = gzipSync(
      new TextEncoder().encode(
        JSON.stringify({ tag: "LiveFlightInfos", info: { [FLIGHT_ID]: flightRecord() } }),
      ),
    );
    const delayedBlob = new Blob([compressed]);
    const readCompressed = delayedBlob.arrayBuffer.bind(delayedBlob);
    Object.defineProperty(delayedBlob, "arrayBuffer", {
      value: async () => {
        await blocked.promise;
        return readCompressed();
      },
    });
    socket.message(delayedBlob);
    socket.message(
      JSON.stringify({ tag: "LiveFlightMerge", merge: { info: {
        [FLIGHT_ID]: {
          lastFix: [14, 46, 1_900, { g: 1_895 }],
          optional: { remove: null },
        },
      } } }),
    );
    await Promise.resolve();
    expect(onDataset).not.toHaveBeenCalled();

    blocked.resolve();
    await vi.waitFor(() => expect(onDataset).toHaveBeenCalledTimes(2));
    const finalDataset = onDataset.mock.calls[1]?.[0];
    expect(finalDataset?.infoByFlight.get(FLIGHT_ID)?.lastFix[2]).toBe(1_900);
    const optional = finalDataset?.infoByFlight.get(FLIGHT_ID)?.optional as
      | Record<string, unknown>
      | undefined;
    expect(optional).toEqual({ keep: true });
    expect(Object.getPrototypeOf(optional ?? {})).toBeNull();
    client.stop();
  });

  it("batches missing static requests and publishes metadata arriving after info", async () => {
    const socket = new FakeSocket();
    const onDataset = vi.fn();
    const client = new XContestLiveClient({
      socketFactory: () => socket as unknown as WebSocket,
      onDataset,
      onConnectionState: vi.fn(),
    });
    client.start();
    await authenticate(socket);
    socket.message(
      JSON.stringify({ tag: "LiveFlightInfos", info: {
        [FLIGHT_ID]: flightRecord(),
        [SECOND_FLIGHT_ID]: flightRecord(2_000),
      } }),
    );
    await vi.waitFor(() => expect(onDataset).toHaveBeenCalledOnce());
    const requests = socket.sent
      .filter((value): value is string => typeof value === "string")
      .map(parseSentMessage)
      .filter((value) => value.tag === "WebRequestInfo");
    expect(requests).toEqual([
      {
        tag: "WebRequestInfo",
        contents: [FLIGHT_ID, SECOND_FLIGHT_ID],
      },
    ]);
    expect(onDataset.mock.calls[0]?.[0].staticByFlight.size).toBe(0);

    socket.message(JSON.stringify(staticEnvelope()));
    socket.message(
      JSON.stringify(staticEnvelope(SECOND_FLIGHT_ID, "pilot-2", "second")),
    );
    await vi.waitFor(() => expect(onDataset).toHaveBeenCalledTimes(3));
    expect(onDataset.mock.calls[2]?.[0].staticByFlight.size).toBe(2);
    const requestCount = socket.sent
      .filter((value): value is string => typeof value === "string")
      .map(parseSentMessage)
      .filter((value) => value.tag === "WebRequestInfo").length;
    expect(requestCount).toBe(1);
    client.stop();
  });

  it("deletes merged records and rejects merge patches before a reconnect baseline", async () => {
    const sockets: FakeSocket[] = [];
    const onDataset = vi.fn();
    const client = new XContestLiveClient({
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      onDataset,
      onConnectionState: vi.fn(),
    });
    client.start();
    await authenticate(sockets[0]!);
    sockets[0]!.message(JSON.stringify(staticEnvelope()));
    sockets[0]!.message(
      JSON.stringify({ tag: "LiveFlightInfos", info: { [FLIGHT_ID]: flightRecord() } }),
    );
    await vi.waitFor(() => expect(onDataset).toHaveBeenCalledOnce());
    sockets[0]!.message(
      JSON.stringify({ tag: "LiveFlightMerge", merge: { info: { [FLIGHT_ID]: null } } }),
    );
    await vi.waitFor(() => expect(onDataset).toHaveBeenCalledTimes(2));
    expect(onDataset.mock.calls[1]?.[0].infoByFlight.size).toBe(0);

    client.suspend();
    client.resume();
    await authenticate(sockets[1]!);
    expect(JSON.parse(sockets[1]!.sent[1] as string)).toMatchObject({
      tag: "WebFilterContest",
      staticInfos: false,
    });
    sockets[1]!.message(
      JSON.stringify({ tag: "LiveFlightMerge", merge: { info: { [FLIGHT_ID]: flightRecord(1_900) } } }),
    );
    await Promise.resolve();
    expect(onDataset).toHaveBeenCalledTimes(2);
    sockets[1]!.message(
      JSON.stringify({ tag: "LiveFlightInfos", info: { [FLIGHT_ID]: flightRecord(2_000) } }),
    );
    await vi.waitFor(() => expect(onDataset).toHaveBeenCalledTimes(3));
    expect(onDataset.mock.calls[2]?.[0].infoByFlight.get(FLIGHT_ID)?.lastFix[2]).toBe(
      2_000,
    );
    client.stop();
  });

  it("discards a delayed frame from a replaced socket generation", async () => {
    const sockets: FakeSocket[] = [];
    const onDataset = vi.fn();
    const client = new XContestLiveClient({
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      onDataset,
      onConnectionState: vi.fn(),
    });
    client.start();
    await authenticate(sockets[0]!);

    const blocked = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    const readComplete = Promise.withResolvers<void>();
    vi.stubGlobal("DecompressionStream", undefined);
    const oldCompressed = gzipSync(
      new TextEncoder().encode(
        JSON.stringify({ tag: "LiveFlightInfos", info: { [FLIGHT_ID]: flightRecord(1_700) } }),
      ),
    );
    const oldBlob = new Blob([oldCompressed]);
    const readOld = oldBlob.arrayBuffer.bind(oldBlob);
    Object.defineProperty(oldBlob, "arrayBuffer", {
      value: async () => {
        readStarted.resolve();
        await blocked.promise;
        const bytes = await readOld();
        readComplete.resolve();
        return bytes;
      },
    });
    sockets[0]!.message(oldBlob);
    await readStarted.promise;
    client.retry();
    await authenticate(sockets[1]!);
    sockets[1]!.message(
      JSON.stringify({ tag: "LiveFlightInfos", info: { [FLIGHT_ID]: flightRecord(2_100) } }),
    );
    await vi.waitFor(() => expect(onDataset).toHaveBeenCalledOnce());
    blocked.resolve();
    await readComplete.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(onDataset).toHaveBeenCalledOnce();
    expect(onDataset.mock.calls[0]?.[0].infoByFlight.get(FLIGHT_ID)?.lastFix[2]).toBe(
      2_100,
    );
    client.stop();
    vi.unstubAllGlobals();
  });

  it("ignores harmless unknown tags but latches unsafe core data until manual retry", async () => {
    const sockets: FakeSocket[] = [];
    const states: ConnectionState[] = [];
    const client = new XContestLiveClient({
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      onDataset: vi.fn(),
      onConnectionState: (state) => states.push(state),
    });
    client.start();
    await authenticate(sockets[0]!);
    sockets[0]!.message(
      '{\"tag\":\"LiveUserBeacon\",\"contents\":{\"constructor\":{\"ignored\":true}}}',
    );
    sockets[0]!.message(
      JSON.stringify({ tag: "LiveFlightInfos", info: { [FLIGHT_ID]: flightRecord() } }),
    );
    await vi.waitFor(() => expect(states.at(-1)).toBe("live"));
    sockets[0]!.message(
      JSON.stringify({ tag: "LiveFlightMerge", merge: { info: { [FLIGHT_ID]: { constructor: { unsafe: true } } } } }),
    );
    await vi.waitFor(() => expect(states.at(-1)).toBe("protocol-error"));
    expect(sockets).toHaveLength(1);

    client.retry();
    expect(sockets).toHaveLength(2);
    await authenticate(sockets[1]!);
    sockets[1]!.message(
      JSON.stringify({ tag: "LiveFlightInfos", info: {} }),
    );
    await vi.waitFor(() => expect(states.at(-1)).toBe("live"));
    client.stop();
  });

  it("fails closed on challenge, compressed-frame, and decompressed-output limits", async () => {
    const states: ConnectionState[] = [];
    const sockets: FakeSocket[] = [];
    const client = new XContestLiveClient({
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      onDataset: vi.fn(),
      onConnectionState: (state) => states.push(state),
    });
    client.start();
    sockets[0]!.open();
    sockets[0]!.message(new Uint8Array(127).buffer);
    await vi.waitFor(() => expect(states.at(-1)).toBe("protocol-error"));

    client.retry();
    await authenticate(sockets[1]!);
    sockets[1]!.message(new Uint8Array(8 * 1024 * 1024 + 1).buffer);
    await vi.waitFor(() => expect(states.at(-1)).toBe("protocol-error"));

    client.retry();
    await authenticate(sockets[2]!);
    const oversizedJson = JSON.stringify({
      tag: "UnknownLargePayload",
      padding: "x".repeat(32 * 1024 * 1024 + 1),
    });
    sockets[2]!.message(
      gzipSync(new TextEncoder().encode(oversizedJson)).buffer,
    );
    await vi.waitFor(
      () => expect(states.at(-1)).toBe("protocol-error"),
      { timeout: 5_000 },
    );
    client.stop();
  });
});
