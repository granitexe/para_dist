import { useEffect, useRef, useState } from "react";
import type { ConnectionState } from "../data/xcontest";
import type { WatchTarget } from "../domain/pilots";
import { sourceStatusLabel } from "../ui/source-status";

interface SettingsScreenProps {
  readonly target?: WatchTarget;
  readonly learnedCount: number;
  readonly connectionState: ConnectionState;
  readonly onBack: () => void;
  readonly onChangePilot: () => void;
  readonly onClearLearned: () => void;
  readonly onRetry: () => void;
}

export function SettingsScreen({
  target,
  learnedCount,
  connectionState,
  onBack,
  onChangePilot,
  onClearLearned,
  onRetry,
}: SettingsScreenProps) {
  const backRef = useRef<HTMLButtonElement>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    backRef.current?.focus();
  }, []);

  const visibleIdentity = target
    ? target.fullName
      ? `${target.fullName} [${target.username}]`
      : target.username
    : "No watched pilot";

  return (
    <main className="settings-shell" aria-labelledby="settings-title">
      <section className="settings-controls">
        <div className="settings-title-row">
          <button
            ref={backRef}
            className="icon-action"
            type="button"
            onClick={onBack}
            aria-label="Back from Settings"
          >
            ←
          </button>
          <div>
            <p className="eyebrow">PARAGLIDER RADAR</p>
            <h1 id="settings-title">Settings</h1>
          </div>
        </div>
        <div className="settings-group">
          <span className="settings-label">WATCHED PILOT</span>
          <strong className="settings-identity" title={visibleIdentity}>
            {visibleIdentity}
          </strong>
          <button className="primary-action" type="button" onClick={onChangePilot}>
            Change pilot
          </button>
        </div>
        <div className="settings-group">
          <span className="settings-label">LIVE SOURCE</span>
          <span className="source-status" role="status">
            {sourceStatusLabel(connectionState)}
          </span>
          {connectionState === "protocol-error" ? (
            <button className="secondary-action" type="button" onClick={onRetry}>
              Retry source
            </button>
          ) : null}
        </div>
        <p className="safety-copy">
          Internet livetracking may be delayed — not collision avoidance
        </p>
      </section>

      <section className="settings-details" aria-label="Storage and source details">
        <div className="settings-detail-block">
          <h2>On-device storage</h2>
          <p>
            Only the watched target, radar range, learned identities, and last-seen times persist
            on this device. Positions stay in memory and vanish on reload.
          </p>
          <p>{learnedCount.toLocaleString()} learned pilot identities are stored.</p>
          <button
            className={confirmClear ? "danger-action" : "secondary-action"}
            type="button"
            onClick={() => {
              if (confirmClear) {
                onClearLearned();
                setConfirmClear(false);
              } else {
                setConfirmClear(true);
              }
            }}
          >
            {confirmClear ? "Confirm clear learned pilots" : "Clear learned pilots"}
          </button>
          {confirmClear ? (
            <button
              className="text-action"
              type="button"
              onClick={() => setConfirmClear(false)}
            >
              Cancel
            </button>
          ) : null}
        </div>
        <div className="settings-detail-block">
          <h2>Source limitations</h2>
          <p>
            Public registered-name directory is not available — enter an exact username for a
            grounded pilot. Learned identities are a local convenience, not a complete registry.
          </p>
          <p>
            Radar altitude values are XContest-reported metres with an undocumented datum.
          </p>
          <a
            className="source-link"
            href="https://www.xcontest.org/api.s/widget/live-map/all/"
            rel="noreferrer"
            target="_blank"
          >
            XContest live source
          </a>
        </div>
      </section>
    </main>
  );
}
