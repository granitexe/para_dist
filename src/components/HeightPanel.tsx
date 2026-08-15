import type { PilotFix } from "../domain/pilots";
import type { RadarPeer } from "./radar-types";

interface HeightPanelProps {
  readonly selected: PilotFix;
  readonly peers: readonly RadarPeer[];
  readonly rangeKm: number;
  readonly frozen: boolean;
}

const integerFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});
const CARDINAL_DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

function completeIdentity(pilot: PilotFix): string {
  return pilot.fullName ? `${pilot.fullName} [${pilot.username}]` : pilot.username;
}

function horizontalDistance(distanceKm: number): string {
  if (!Number.isFinite(distanceKm)) {
    return "—";
  }
  if (distanceKm < 1) {
    const metres = Math.round((distanceKm * 1_000) / 10) * 10;
    return `${integerFormatter.format(metres)} m`;
  }
  return `${distanceKm.toFixed(1)} km`;
}

export function HeightPanel({ selected, peers, rangeKm, frozen }: HeightPanelProps) {
  const selectedAltitude = Number.isFinite(selected.reportedAltitudeM)
    ? `${integerFormatter.format(Math.round(selected.reportedAltitudeM))} m`
    : "—";
  const frozenPrefix = frozen ? "LAST " : "";

  return (
    <aside
      className={`height-panel${frozen ? " height-panel--frozen" : ""}`}
      aria-label="Reported pilot altitudes"
      data-testid="height-panel"
    >
      <div
        className="height-center height-data"
        aria-label={`${completeIdentity(selected)}, ${
          frozen ? "last " : ""
        }XContest-reported altitude ${selectedAltitude}`}
      >
        <span className="height-center__label">CENTER PILOT · REPORTED ALTITUDE</span>
        <span
          className="height-center__identity"
          title={completeIdentity(selected)}
        >
          {completeIdentity(selected)}
        </span>
        <strong className="height-center__altitude" data-testid="center-altitude">
          {frozenPrefix}
          {selectedAltitude}
        </strong>
      </div>
      <div className="height-nearby-header height-data">
        NEARBY · {peers.length} · NEAREST FIRST
      </div>
      <div className="height-list height-data" role="list">
        {peers.map(({ pilot, identity }) => {
          const altitude = Number.isFinite(pilot.reportedAltitudeM)
            ? `${integerFormatter.format(Math.round(pilot.reportedAltitudeM))} m`
            : "—";
          const deltaM = Math.round(
            pilot.reportedAltitudeM - selected.reportedAltitudeM,
          );
          const deltaDisplay = Number.isFinite(deltaM)
            ? `${deltaM >= 0 ? "+" : "−"}${integerFormatter.format(Math.abs(deltaM))} m`
            : "—";
          const deltaWords = Number.isFinite(deltaM)
            ? deltaM === 0
              ? "same reported altitude"
              : `${integerFormatter.format(Math.abs(deltaM))} metres ${
                  deltaM > 0 ? "higher" : "lower"
                }`
            : "altitude difference unavailable";
          const distance = horizontalDistance(pilot.distanceKm);
          const bearingDegrees = Number.isFinite(pilot.bearingRad)
            ? Math.round((pilot.bearingRad * 180) / Math.PI) % 360
            : undefined;
          const cardinal =
            bearingDegrees === undefined
              ? "bearing unavailable"
              : CARDINAL_DIRECTIONS[Math.round(bearingDegrees / 45) % 8];
          const ariaLabel = `${completeIdentity(pilot)}, ${
            frozen ? "last " : ""
          }XContest-reported altitude ${altitude}, ${deltaWords}, horizontal distance ${distance}, bearing ${cardinal}${
            bearingDegrees === undefined ? "" : ` ${bearingDegrees} degrees`
          }`;

          return (
            <div
              className="height-row"
              role="listitem"
              key={pilot.uid}
              aria-label={ariaLabel}
              data-peer-uid={pilot.uid}
              data-ordinal={identity.ordinal}
            >
              <div className="height-row__top">
                <span
                  className="identity-badge"
                  style={{
                    backgroundColor: identity.color,
                    color: identity.textColor,
                  }}
                  aria-hidden="true"
                >
                  {identity.ordinal}
                </span>
                <strong className="height-row__altitude">
                  {frozenPrefix}
                  {altitude}
                </strong>
              </div>
              <div className="height-row__identity" title={completeIdentity(pilot)}>
                {pilot.username || pilot.fullName || "—"}
              </div>
              <div className="height-row__relative">
                {frozenPrefix}
                {deltaDisplay} · {frozenPrefix}
                {distance}
              </div>
            </div>
          );
        })}
        {peers.length === 0 ? (
          <p className="height-empty">No fresh pilots within {rangeKm} km</p>
        ) : null}
      </div>
    </aside>
  );
}
