import type { ConnectionState } from "../data/xcontest";
import type { WatchResolution, WatchTarget } from "../domain/pilots";
import { sourceStatusLabel } from "../ui/source-status";

interface WaitingScreenProps {
  readonly target: WatchTarget;
  readonly resolution: Extract<WatchResolution, { kind: "waiting" }>;
  readonly connectionState: ConnectionState;
  readonly onChooseAnother: () => void;
  readonly onRetry: () => void;
}

export function WaitingScreen({
  target,
  resolution,
  connectionState,
  onChooseAnother,
  onRetry,
}: WaitingScreenProps) {
  let waitingMessage: string;
  if (connectionState === "connecting" || connectionState === "authenticating") {
    waitingMessage = "Connecting — waiting for a current live snapshot";
  } else if (connectionState === "reconnecting" || connectionState === "offline") {
    waitingMessage = "Connection lost — waiting for a fresh live snapshot";
  } else if (connectionState === "protocol-error") {
    waitingMessage = "Source unavailable — live status cannot be verified";
  } else if (resolution.reason === "source-conflict") {
    waitingMessage =
      "Multiple live accounts use this username — no account was selected";
  } else {
    waitingMessage = "Pilot is not live with a fresh flying fix";
  }

  const visibleIdentity = target.fullName
    ? `${target.fullName} [${target.username}]`
    : target.username;

  return (
    <main className="waiting-shell">
      <section className="waiting-card" aria-labelledby="waiting-title">
        <div className="waiting-identity">
          <p className="eyebrow">WATCHING PILOT</p>
          <h1 id="waiting-title">{visibleIdentity}</h1>
          {target.countryIso ? <p className="country-code">{target.countryIso}</p> : null}
          <p className="waiting-message" role="status" aria-live="polite">
            {waitingMessage}
          </p>
          <p className="source-status">{sourceStatusLabel(connectionState)}</p>
          <p className="safety-copy">
            Internet livetracking may be delayed — not collision avoidance
          </p>
          <p className="directory-copy">
            Public registered-name directory is not available — grounded pilots require an
            exact username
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
        <div className="waiting-actions">
          <button className="primary-action" type="button" onClick={onChooseAnother}>
            Choose another pilot
          </button>
          {connectionState === "protocol-error" ? (
            <button className="secondary-action" type="button" onClick={onRetry}>
              Retry source
            </button>
          ) : null}
        </div>
      </section>
    </main>
  );
}
