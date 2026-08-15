import { useMemo } from "react";
import type { ConnectionState } from "../data/xcontest";
import {
  getNearbyPilots,
  markerDiameterPx,
  type IdentityRegistry,
  type PilotFix,
} from "../domain/pilots";
import { HeightPanel } from "./HeightPanel";
import { RadarPlot } from "./RadarPlot";
import type { RadarPeer } from "./radar-types";

interface TrackingScreenProps {
  readonly selected: PilotFix;
  readonly allPilots: readonly PilotFix[];
  readonly connectionState: ConnectionState;
  readonly nowMs: number;
  readonly rangeKm: 2 | 5 | 10;
  readonly identityRegistry: IdentityRegistry;
  readonly onRangeChange: (rangeKm: 2 | 5 | 10) => void;
  readonly onSettings: () => void;
  readonly onChangePilot: () => void;
  readonly onRetry: () => void;
}

export function TrackingScreen({
  selected,
  allPilots,
  connectionState,
  nowMs,
  rangeKm,
  identityRegistry,
  onRangeChange,
  onSettings,
  onChangePilot,
  onRetry,
}: TrackingScreenProps) {
  const nearby = useMemo(
    () => getNearbyPilots(selected, allPilots, rangeKm),
    [selected, allPilots, rangeKm],
  );
  const peers = useMemo<readonly RadarPeer[]>(
    () =>
      nearby.map((pilot) => ({
        pilot,
        identity: identityRegistry.get(selected.uid, pilot.uid),
        diameterPx: markerDiameterPx(
          selected.reportedAltitudeM,
          pilot.reportedAltitudeM,
        ),
      })),
    [identityRegistry, nearby, selected.reportedAltitudeM, selected.uid],
  );
  const frozen = connectionState !== "live";
  const ageSeconds = Math.max(0, Math.floor((nowMs - selected.fixTimeMs) / 1_000));
  const fixStatus =
    connectionState === "protocol-error"
      ? `SOURCE UNAVAILABLE · LAST FIX ${ageSeconds}s`
      : frozen
        ? `RECONNECTING · LAST FIX ${ageSeconds}s`
        : `LIVE · FIX ${ageSeconds}s`;
  const transitionAnnouncement =
    connectionState === "live"
      ? "Live radar data ready"
      : connectionState === "protocol-error"
        ? "Radar frozen because the live source is unavailable"
        : "Radar frozen because the live connection was lost";

  return (
    <main className="tracking-shell">
      <section className="tracking-main" aria-label="North-up pilot radar">
        <header className="tracking-toolbar">
          <span className="tracking-fix-status">{fixStatus}</span>
          <button
            className="toolbar-action"
            type="button"
            onClick={onChangePilot}
            aria-label="Change pilot"
          >
            Pilot
          </button>
          {connectionState === "protocol-error" ? (
            <button className="toolbar-action" type="button" onClick={onRetry}>
              Retry
            </button>
          ) : null}
          <button
            className="toolbar-action toolbar-action--settings"
            type="button"
            onClick={onSettings}
            aria-label="Settings"
          >
            Settings
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {transitionAnnouncement}
          </span>
        </header>
        <div className={`tracking-safety${frozen ? " tracking-safety--frozen" : ""}`}>
          {frozen ? (
            <>
              <strong>FROZEN · CONNECTION LOST · last fix {ageSeconds}s</strong>
              <span> · Delayed · not collision avoidance</span>
            </>
          ) : (
            <span>Internet livetracking may be delayed — not collision avoidance</span>
          )}
        </div>
        <RadarPlot peers={peers} rangeKm={rangeKm} frozen={frozen} />
        <div className="range-controls" aria-label="Radar radius">
          {([2, 5, 10] as const).map((value) => (
            <button
              type="button"
              key={value}
              disabled={frozen}
              aria-pressed={rangeKm === value}
              onClick={() => onRangeChange(value)}
            >
              {value} km
            </button>
          ))}
        </div>
      </section>
      <HeightPanel
        selected={selected}
        peers={peers}
        rangeKm={rangeKm}
        frozen={frozen}
      />
    </main>
  );
}
