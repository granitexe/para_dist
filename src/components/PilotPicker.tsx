import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from "react";
import type { ConnectionState } from "../data/xcontest";
import type { PilotFix, WatchTarget } from "../domain/pilots";
import {
  searchPilots,
  type LearnedAccount,
  type PilotSearchResult,
  type PilotSearchRow,
} from "../search/pilot-search";
import { sourceStatusLabel } from "../ui/source-status";

interface PilotPickerProps {
  readonly query: string;
  readonly livePilots: readonly PilotFix[];
  readonly learnedAccounts: readonly LearnedAccount[];
  readonly connectionState: ConnectionState;
  readonly savedTarget?: WatchTarget;
  readonly scrollTop: number;
  readonly onQueryChange: (query: string) => void;
  readonly onScrollTopChange: (scrollTop: number) => void;
  readonly onSelect: (target: WatchTarget) => void;
  readonly onBack?: () => void;
}

function pickerTarget(row: PilotSearchRow): WatchTarget {
  return {
    uid: row.uid,
    username: row.username,
    ...(row.fullName ? { fullName: row.fullName } : {}),
    ...(row.countryIso ? { countryIso: row.countryIso } : {}),
  };
}

export function PilotPicker({
  query,
  livePilots,
  learnedAccounts,
  connectionState,
  savedTarget,
  scrollTop,
  onQueryChange,
  onScrollTopChange,
  onSelect,
  onBack,
}: PilotPickerProps) {
  const initialResult = useMemo(
    () => searchPilots(query, livePilots, learnedAccounts),
    // The first calculation is intentionally replaced by the 100 ms update effect.
    [],
  );
  const [displayedResult, setDisplayedResult] =
    useState<PilotSearchResult>(initialResult);
  const resultsRef = useRef<HTMLDivElement>(null);
  const interactionActive = useRef(false);
  const pendingResult = useRef<PilotSearchResult | undefined>(undefined);
  const scrollEndTimer = useRef<number | undefined>(undefined);

  const applyPendingResult = useCallback(() => {
    interactionActive.current = false;
    if (pendingResult.current) {
      setDisplayedResult(pendingResult.current);
      pendingResult.current = undefined;
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = searchPilots(query, livePilots, learnedAccounts);
      if (interactionActive.current) {
        pendingResult.current = next;
      } else {
        setDisplayedResult(next);
      }
    }, 100);
    return () => window.clearTimeout(timer);
  }, [query, livePilots, learnedAccounts]);

  useEffect(() => {
    window.addEventListener("pointerup", applyPendingResult);
    window.addEventListener("pointercancel", applyPendingResult);
    return () => {
      window.removeEventListener("pointerup", applyPendingResult);
      window.removeEventListener("pointercancel", applyPendingResult);
      if (scrollEndTimer.current !== undefined) {
        window.clearTimeout(scrollEndTimer.current);
      }
    };
  }, [applyPendingResult]);

  useLayoutEffect(() => {
    if (resultsRef.current) {
      resultsRef.current.scrollTop = scrollTop;
    }
  }, []);

  const handleResultsScroll = (event: UIEvent<HTMLDivElement>) => {
    interactionActive.current = true;
    onScrollTopChange(event.currentTarget.scrollTop);
    if (scrollEndTimer.current !== undefined) {
      window.clearTimeout(scrollEndTimer.current);
    }
    scrollEndTimer.current = window.setTimeout(applyPendingResult, 180);
  };

  const trimmedQuery = query.trim();
  const canWatchExact =
    /^[^\s]{2,64}$/.test(trimmedQuery) && !displayedResult.hasExactUsername;
  const status = sourceStatusLabel(connectionState);

  return (
    <main className="picker-shell" aria-label="Pilot selection">
      <section className="picker-controls">
        <div className="picker-title-row">
          {onBack ? (
            <button className="icon-action" type="button" onClick={onBack} aria-label="Back">
              ←
            </button>
          ) : null}
          <div>
            <p className="eyebrow">PARAGLIDER RADAR</p>
            <h1>Select yourself or the pilot to center</h1>
          </div>
        </div>
        <p
          className={`source-status source-status--${connectionState}`}
          role="status"
          aria-live="polite"
        >
          {status}
        </p>
        <p className="picker-help picker-help--directory">
          Public registered-name directory is not available — enter an exact username for a
          grounded pilot
        </p>
        <p className="picker-help picker-help--compact">Grounded: exact username only</p>
        <p className="safety-copy picker-help--safety">
          Internet livetracking may be delayed — not collision avoidance
        </p>
        <p className="safety-copy picker-help--compact">Delayed · not collision avoidance</p>
        <label className="search-label" htmlFor="pilot-search">
          Search username or real name
        </label>
        <div className="search-box">
          <input
            id="pilot-search"
            type="search"
            value={query}
            autoComplete="off"
            spellCheck={false}
            placeholder="Pilot username or name"
            onChange={(event) => onQueryChange(event.currentTarget.value)}
          />
          <button
            type="button"
            className="clear-search"
            aria-label="Clear search"
            disabled={query.length === 0}
            onClick={() => onQueryChange("")}
          >
            ×
          </button>
        </div>
        {savedTarget ? (
          <p className="saved-target">
            Current: {savedTarget.fullName ?? savedTarget.username} [{savedTarget.username}]
          </p>
        ) : null}
        <a
          className="source-link"
          href="https://www.xcontest.org/api.s/widget/live-map/all/"
          rel="noreferrer"
          target="_blank"
        >
          XContest live source
        </a>
      </section>

      <section className="picker-results" aria-label="Pilot results">
        <div
          className="result-scroll"
          ref={resultsRef}
          onPointerDown={() => {
            interactionActive.current = true;
          }}
          onScroll={handleResultsScroll}
        >
          <ul className="result-list">
            {displayedResult.rows.map((row) => {
              const visibleName = row.fullName
                ? `${row.fullName} [${row.username}]`
                : row.username;
              return (
                <li key={row.uid}>
                  <button
                    type="button"
                    className="pilot-result"
                    onClick={() => onSelect(pickerTarget(row))}
                    aria-label={`${visibleName}${row.countryIso ? `, ${row.countryIso}` : ""}. ${
                      row.live ? "Live now, center" : "Known account, wait"
                    }`}
                  >
                    <span className="pilot-result__identity">{visibleName}</span>
                    <span className="pilot-result__meta">
                      {row.countryIso ? `${row.countryIso} · ` : ""}
                      {row.live ? "LIVE NOW · CENTER" : "KNOWN ACCOUNT · WAIT"}
                    </span>
                  </button>
                </li>
              );
            })}
            {canWatchExact ? (
              <li>
                <button
                  type="button"
                  className="pilot-result pilot-result--manual"
                  onClick={() => onSelect({ username: trimmedQuery })}
                >
                  <span className="pilot-result__identity">
                    Watch exact username “{trimmedQuery}”
                  </span>
                  <span className="pilot-result__meta">UNVERIFIED USERNAME · WAIT</span>
                </button>
              </li>
            ) : null}
          </ul>
          {displayedResult.matchCount === 0 && !canWatchExact ? (
            <p className="empty-results">
              {query.trim().length === 0
                ? connectionState === "live"
                  ? "No fresh flying paragliders are currently available"
                  : "Local learned accounts remain searchable while the source reconnects"
                : "No matching learned or live pilots"}
            </p>
          ) : null}
          {displayedResult.matchCount > 30 ? (
            <p className="result-cap">
              Showing 30 of {displayedResult.matchCount} — type more
            </p>
          ) : null}
        </div>
      </section>
    </main>
  );
}
