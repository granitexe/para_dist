import type { NearbyPilot, PilotIdentity } from "../domain/pilots";

export interface RadarPeer {
  readonly pilot: NearbyPilot;
  readonly identity: PilotIdentity;
  readonly diameterPx: number;
}
