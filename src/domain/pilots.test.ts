import { describe, expect, it } from "vitest";
import type {
  LiveDataset,
  XContestFlightInfo,
  XContestStaticInfo,
} from "../data/xcontest";
import {
  IdentityRegistry,
  getNearbyPilots,
  markerDiameterPx,
  resolveWatchTarget,
  selectFlyingPilots,
  type PilotFix,
} from "./pilots";

function staticInfo(uid: string, username: string): XContestStaticInfo {
  return {
    user: { uid, username },
    faiClass: "FAI-3 (PG)",
    simulation: false,
  };
}

function flightInfo(time: string, altitude = 1_800): XContestFlightInfo {
  return {
    lastFix: [14, 46, altitude, { g: altitude - 5 }],
    metadata: { t: time },
    isFlight: true,
    landed: false,
  };
}

function pilot(
  uid: string,
  username: string,
  latitude: number,
  longitude: number,
): PilotFix {
  return {
    uid,
    flightId: uid,
    username,
    latitude,
    longitude,
    reportedAltitudeM: 1_800,
    fixTimeMs: 1_000,
    ageMs: 0,
  };
}

describe("pilot normalization", () => {
  it("keeps the exact freshness boundary, rejects future fixes, and picks the newest UID flight", () => {
    const nowMs = Date.parse("2026-08-15T20:02:00.000Z");
    const staticByFlight = new Map<string, XContestStaticInfo>([
      ["old", staticInfo("same-uid", "pilot")],
      ["new", staticInfo("same-uid", "pilot")],
      ["future", staticInfo("future-uid", "future")],
      ["stale", staticInfo("stale-uid", "stale")],
    ]);
    const infoByFlight = new Map<string, XContestFlightInfo>([
      ["old", flightInfo("2026-08-15T20:00:00.000Z", 1_700)],
      ["new", flightInfo("2026-08-15T20:01:00.000Z", 1_800)],
      ["future", flightInfo("2026-08-15T20:02:00.001Z")],
      ["stale", flightInfo("2026-08-15T19:59:59.999Z")],
    ]);
    const dataset: LiveDataset = { staticByFlight, infoByFlight, receivedAtMs: nowMs };

    const pilots = selectFlyingPilots(dataset, nowMs);
    expect(pilots).toHaveLength(1);
    expect(pilots[0]).toMatchObject({
      uid: "same-uid",
      flightId: "new",
      reportedAltitudeM: 1_800,
      ageMs: 60_000,
    });

    const boundaryDataset: LiveDataset = {
      staticByFlight: new Map([["boundary", staticInfo("boundary", "boundary")]]),
      infoByFlight: new Map([
        ["boundary", flightInfo("2026-08-15T20:00:00.000Z")],
      ]),
      receivedAtMs: nowMs,
    };
    expect(selectFlyingPilots(boundaryDataset, nowMs)).toHaveLength(1);
    expect(selectFlyingPilots(boundaryDataset, nowMs + 1)).toHaveLength(0);
  });

  it("resolves UID targets only by UID and refuses duplicate usernames", () => {
    const one = pilot("uid-1", "shared", 46, 14);
    const two = pilot("uid-2", "SHARED", 46.01, 14);
    expect(resolveWatchTarget({ uid: "missing", username: "shared" }, [one])).toMatchObject({
      kind: "waiting",
      reason: "not-live",
    });
    expect(resolveWatchTarget({ username: "shared" }, [one, two])).toMatchObject({
      kind: "waiting",
      reason: "source-conflict",
    });
    expect(resolveWatchTarget({ username: "Shared" }, [one])).toMatchObject({
      kind: "resolved",
      pilot: { uid: "uid-1" },
      target: { uid: "uid-1", username: "shared" },
    });
  });
});

describe("pilot geometry and identities", () => {
  it("uses north-up haversine coordinates and horizontal-distance ordering", () => {
    const center = pilot("center", "center", 0, 179.999);
    const north = pilot("north", "north", 0.008_993_2, 179.999);
    const acrossDateLine = pilot("east", "east", 0, -179.983);
    const nearby = getNearbyPilots(center, [acrossDateLine, north, center], 5);

    expect(nearby.map((entry) => entry.uid)).toEqual(["north", "east"]);
    expect(nearby[0]?.distanceKm).toBeCloseTo(1, 3);
    expect(nearby[0]?.bearingRad).toBeCloseTo(0, 3);
    expect(nearby[0]?.radarX).toBeCloseTo(0, 3);
    expect(nearby[0]?.radarY).toBeCloseTo(-0.2, 3);
    expect(nearby[1]?.bearingRad).toBeCloseTo(Math.PI / 2, 2);
  });

  it("encodes vertical separation only in the 24–36 px marker size", () => {
    expect(markerDiameterPx(1_800, 1_820)).toBeCloseTo(35.76);
    expect(markerDiameterPx(1_800, 2_600)).toBeCloseTo(26.4);
    expect(markerDiameterPx(1_800, 4_000)).toBe(24);
  });

  it("keeps non-recycled, contrast-safe identities until the center changes", () => {
    const registry = new IdentityRegistry();
    const first = registry.get("center", "peer-a");
    const second = registry.get("center", "peer-b");
    expect(registry.get("center", "peer-a")).toBe(first);
    expect(first.ordinal).toBe(1);
    expect(second.ordinal).toBe(2);
    expect(second.color).not.toBe(first.color);
    for (const identity of [first, second]) {
      expect(identity.contrastOnRadar).toBeGreaterThanOrEqual(3);
      expect(identity.contrastOnRail).toBeGreaterThanOrEqual(3);
      expect(identity.textContrast).toBeGreaterThanOrEqual(4.5);
    }
    expect(registry.get("other-center", "peer-b").ordinal).toBe(1);
  });
});
