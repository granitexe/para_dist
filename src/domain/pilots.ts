import { FRESH_FIX_MS, type LiveDataset } from "../data/xcontest";

export interface PilotFix {
  readonly uid: string;
  readonly flightId: string;
  readonly username: string;
  readonly fullName?: string;
  readonly countryIso?: string;
  readonly longitude: number;
  readonly latitude: number;
  readonly reportedAltitudeM: number;
  readonly supplementalAltitudeM?: number;
  readonly fixTimeMs: number;
  readonly ageMs: number;
}

export interface NearbyPilot extends PilotFix {
  readonly distanceKm: number;
  readonly bearingRad: number;
  readonly radarX: number;
  readonly radarY: number;
}

export interface WatchTarget {
  readonly uid?: string;
  readonly username: string;
  readonly fullName?: string;
  readonly countryIso?: string;
}

export type WatchResolution =
  | { readonly kind: "none" }
  | {
      readonly kind: "waiting";
      readonly reason: "not-live" | "source-conflict";
      readonly target: WatchTarget;
    }
  | {
      readonly kind: "resolved";
      readonly pilot: PilotFix;
      readonly target: Required<Pick<WatchTarget, "uid" | "username">> &
        Omit<WatchTarget, "uid" | "username">;
    };

export interface PilotIdentity {
  readonly ordinal: number;
  readonly color: string;
  readonly textColor: "#000000" | "#ffffff";
  readonly contrastOnRadar: number;
  readonly contrastOnRail: number;
  readonly textContrast: number;
}

const EARTH_RADIUS_KM = 6_371.0088;
const RADAR_BACKGROUND_LUMINANCE = relativeLuminanceFromHex("#07131d");
const RAIL_BACKGROUND_LUMINANCE = relativeLuminanceFromHex("#0d2230");
const GOLDEN_ANGLE_DEGREES = 137.507_764_05;

export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("en")
    .trim()
    .replace(/\s+/g, " ");
}

export function selectFlyingPilots(
  dataset: LiveDataset | undefined,
  nowMs: number,
): PilotFix[] {
  if (!dataset || !Number.isFinite(nowMs)) {
    return [];
  }

  const newestByUid = new Map<string, PilotFix>();
  for (const [flightId, flight] of dataset.infoByFlight) {
    const staticInfo = dataset.staticByFlight.get(flightId);
    if (
      !staticInfo ||
      staticInfo.faiClass !== "FAI-3 (PG)" ||
      staticInfo.simulation === true ||
      flight.isFlight !== true ||
      flight.landed !== false
    ) {
      continue;
    }

    const uid = staticInfo.user.uid.trim();
    const username = staticInfo.user.username.trim();
    const fixTimeMs = Date.parse(flight.metadata.t);
    const longitude = flight.lastFix[0];
    const latitude = flight.lastFix[1];
    const reportedAltitudeM = flight.lastFix[2];
    if (
      uid.length === 0 ||
      username.length === 0 ||
      !Number.isFinite(fixTimeMs) ||
      fixTimeMs > nowMs ||
      nowMs - fixTimeMs > FRESH_FIX_MS ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180 ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      !Number.isFinite(reportedAltitudeM)
    ) {
      continue;
    }

    const supplementalAltitude = flight.lastFix[3]?.g;
    const pilot: PilotFix = {
      uid,
      flightId,
      username,
      ...(staticInfo.user.fullname?.trim()
        ? { fullName: staticInfo.user.fullname.trim() }
        : {}),
      ...(staticInfo.user.nationality
        ? { countryIso: staticInfo.user.nationality.toUpperCase() }
        : {}),
      longitude,
      latitude,
      reportedAltitudeM,
      ...(typeof supplementalAltitude === "number" &&
      Number.isFinite(supplementalAltitude)
        ? { supplementalAltitudeM: supplementalAltitude }
        : {}),
      fixTimeMs,
      ageMs: nowMs - fixTimeMs,
    };

    const existing = newestByUid.get(uid);
    if (
      !existing ||
      pilot.fixTimeMs > existing.fixTimeMs ||
      (pilot.fixTimeMs === existing.fixTimeMs &&
        pilot.flightId.localeCompare(existing.flightId) < 0)
    ) {
      newestByUid.set(uid, pilot);
    }
  }
  return [...newestByUid.values()];
}

export function resolveWatchTarget(
  target: WatchTarget | undefined,
  pilots: readonly PilotFix[],
): WatchResolution {
  if (!target) {
    return { kind: "none" };
  }

  let match: PilotFix | undefined;
  if (target.uid) {
    match = pilots.find((pilot) => pilot.uid === target.uid);
  } else {
    const normalizedUsername = normalizeSearchText(target.username);
    const matches = pilots.filter(
      (pilot) => normalizeSearchText(pilot.username) === normalizedUsername,
    );
    if (matches.length > 1) {
      return { kind: "waiting", reason: "source-conflict", target };
    }
    [match] = matches;
  }

  if (!match) {
    return { kind: "waiting", reason: "not-live", target };
  }
  return {
    kind: "resolved",
    pilot: match,
    target: {
      uid: match.uid,
      username: match.username,
      ...(match.fullName ? { fullName: match.fullName } : {}),
      ...(match.countryIso ? { countryIso: match.countryIso } : {}),
    },
  };
}

export function getNearbyPilots(
  selected: PilotFix,
  allPilots: readonly PilotFix[],
  rangeKm: number,
): NearbyPilot[] {
  if (!Number.isFinite(rangeKm) || rangeKm <= 0) {
    return [];
  }

  const latitude1 = degreesToRadians(selected.latitude);
  const nearby: NearbyPilot[] = [];
  for (const pilot of allPilots) {
    if (pilot.uid === selected.uid) {
      continue;
    }

    const latitude2 = degreesToRadians(pilot.latitude);
    const latitudeDelta = latitude2 - latitude1;
    let longitudeDelta = degreesToRadians(pilot.longitude - selected.longitude);
    longitudeDelta =
      ((longitudeDelta + Math.PI) % (2 * Math.PI) + 2 * Math.PI) %
        (2 * Math.PI) -
      Math.PI;
    const sinHalfLatitude = Math.sin(latitudeDelta / 2);
    const sinHalfLongitude = Math.sin(longitudeDelta / 2);
    const haversine =
      sinHalfLatitude * sinHalfLatitude +
      Math.cos(latitude1) *
        Math.cos(latitude2) *
        sinHalfLongitude *
        sinHalfLongitude;
    const centralAngle =
      2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(Math.max(0, 1 - haversine)));
    const distanceKm = EARTH_RADIUS_KM * centralAngle;
    if (distanceKm > rangeKm) {
      continue;
    }

    const bearingRad =
      (Math.atan2(
        Math.sin(longitudeDelta) * Math.cos(latitude2),
        Math.cos(latitude1) * Math.sin(latitude2) -
          Math.sin(latitude1) *
            Math.cos(latitude2) *
            Math.cos(longitudeDelta),
      ) +
        2 * Math.PI) %
      (2 * Math.PI);
    nearby.push({
      ...pilot,
      distanceKm,
      bearingRad,
      radarX: (Math.sin(bearingRad) * distanceKm) / rangeKm,
      radarY: (-Math.cos(bearingRad) * distanceKm) / rangeKm,
    });
  }

  nearby.sort(
    (left, right) =>
      left.distanceKm - right.distanceKm ||
      normalizeSearchText(left.username).localeCompare(
        normalizeSearchText(right.username),
      ) ||
      left.uid.localeCompare(right.uid),
  );
  return nearby;
}

export function markerDiameterPx(
  selectedAltitudeM: number,
  otherAltitudeM: number,
): number {
  if (!Number.isFinite(selectedAltitudeM) || !Number.isFinite(otherAltitudeM)) {
    return 24;
  }
  const separationM = Math.min(
    Math.abs(otherAltitudeM - selectedAltitudeM),
    1_000,
  );
  return Math.max(24, Math.min(36, 36 - (12 * separationM) / 1_000));
}

export class IdentityRegistry {
  private centerUid: string | undefined;
  private nextOrdinal = 1;
  private readonly identityByUid = new Map<string, PilotIdentity>();
  private readonly usedColors = new Set<string>();

  get(centerUid: string, peerUid: string): PilotIdentity {
    if (centerUid !== this.centerUid) {
      this.centerUid = centerUid;
      this.nextOrdinal = 1;
      this.identityByUid.clear();
      this.usedColors.clear();
    }

    const existing = this.identityByUid.get(peerUid);
    if (existing) {
      return existing;
    }

    let hash = 2_166_136_261;
    for (let index = 0; index < peerUid.length; index += 1) {
      hash ^= peerUid.charCodeAt(index);
      hash = Math.imul(hash, 16_777_619);
    }
    let hue = (hash >>> 0) % 360;
    let lightness = 0.72;
    let color = "";
    let markerLuminance = 0;
    let contrastOnRadar = 0;
    let contrastOnRail = 0;

    for (let attempt = 0; attempt < 720; attempt += 1) {
      markerLuminance = relativeLuminanceFromOklch(lightness, 0.18, hue);
      contrastOnRadar = contrastRatio(markerLuminance, RADAR_BACKGROUND_LUMINANCE);
      contrastOnRail = contrastRatio(markerLuminance, RAIL_BACKGROUND_LUMINANCE);
      color = `oklch(${(lightness * 100).toFixed(0)}% 0.18 ${hue.toFixed(2)})`;
      if (
        contrastOnRadar >= 3 &&
        contrastOnRail >= 3 &&
        !this.usedColors.has(color)
      ) {
        break;
      }
      if (contrastOnRadar < 3 || contrastOnRail < 3) {
        lightness = Math.min(0.92, lightness + 0.02);
      } else {
        hue = (hue + GOLDEN_ANGLE_DEGREES) % 360;
      }
    }

    const contrastWithBlack = contrastRatio(markerLuminance, 0);
    const contrastWithWhite = contrastRatio(markerLuminance, 1);
    const textColor =
      contrastWithBlack >= contrastWithWhite ? "#000000" : "#ffffff";
    const identity: PilotIdentity = {
      ordinal: this.nextOrdinal,
      color,
      textColor,
      contrastOnRadar,
      contrastOnRail,
      textContrast: Math.max(contrastWithBlack, contrastWithWhite),
    };
    this.nextOrdinal += 1;
    this.identityByUid.set(peerUid, identity);
    this.usedColors.add(color);
    return identity;
  }
}

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function contrastRatio(leftLuminance: number, rightLuminance: number): number {
  const lighter = Math.max(leftLuminance, rightLuminance);
  const darker = Math.min(leftLuminance, rightLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function relativeLuminanceFromHex(hex: string): number {
  const red = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const green = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const blue = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const linear = [red, green, blue].map((channel) =>
    channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function relativeLuminanceFromOklch(
  lightness: number,
  chroma: number,
  hueDegrees: number,
): number {
  const hue = degreesToRadians(hueDegrees);
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const lPrime = lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b;
  const mPrime = lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b;
  const sPrime = lightness - 0.089_484_177_5 * a - 1.291_485_548 * b;
  const l = lPrime ** 3;
  const m = mPrime ** 3;
  const s = sPrime ** 3;
  const red = Math.max(
    0,
    Math.min(1, 4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s),
  );
  const green = Math.max(
    0,
    Math.min(1, -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s),
  );
  const blue = Math.max(
    0,
    Math.min(1, -0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701 * s),
  );
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
