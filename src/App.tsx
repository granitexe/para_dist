import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PilotPicker } from "./components/PilotPicker";
import { PortraitGate } from "./components/PortraitGate";
import { SettingsScreen } from "./components/SettingsScreen";
import { TrackingScreen } from "./components/TrackingScreen";
import { WaitingScreen } from "./components/WaitingScreen";
import {
  XContestLiveClient,
  type ConnectionState,
  type LiveDataset,
} from "./data/xcontest";
import {
  IdentityRegistry,
  resolveWatchTarget,
  selectFlyingPilots,
  type WatchResolution,
  type WatchTarget,
} from "./domain/pilots";
import { PilotAliasStore, type LearnedAccount } from "./search/pilot-search";

export type RadarRangeKm = 2 | 5 | 10;
type DataState = "selecting" | "waiting" | "tracking";
type ForegroundSurface = "main" | "picker" | "settings";

const WATCH_STORAGE_KEY = "paraglider-radar.watch-target.v1";
const RANGE_STORAGE_KEY = "paraglider-radar.range.v1";
const PORTRAIT_QUERY = "(orientation: portrait) and (max-width: 900px)";

function loadWatchTarget(): WatchTarget | undefined {
  try {
    const raw = globalThis.localStorage.getItem(WATCH_STORAGE_KEY);
    if (raw === null) {
      return undefined;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid watch target");
    }
    const target = parsed as Record<string, unknown>;
    if (
      typeof target.username !== "string" ||
      target.username.length === 0 ||
      target.username.length > 64 ||
      /\s/.test(target.username) ||
      (target.uid !== undefined &&
        (typeof target.uid !== "string" ||
          target.uid.length === 0 ||
          target.uid.length > 128)) ||
      (target.fullName !== undefined &&
        (typeof target.fullName !== "string" || target.fullName.length > 200)) ||
      (target.countryIso !== undefined &&
        (typeof target.countryIso !== "string" ||
          !/^[a-z]{2}$/i.test(target.countryIso)))
    ) {
      throw new Error("Invalid watch target");
    }
    return {
      username: target.username,
      ...(typeof target.uid === "string" ? { uid: target.uid } : {}),
      ...(typeof target.fullName === "string" ? { fullName: target.fullName } : {}),
      ...(typeof target.countryIso === "string"
        ? { countryIso: target.countryIso.toUpperCase() }
        : {}),
    };
  } catch {
    try {
      globalThis.localStorage.removeItem(WATCH_STORAGE_KEY);
    } catch {
      // Invalid or blocked persistence falls back to selecting.
    }
    return undefined;
  }
}

function persistWatchTarget(target: WatchTarget): void {
  try {
    globalThis.localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(target));
  } catch {
    // The active in-memory target remains usable for this session.
  }
}

function loadRange(): RadarRangeKm {
  try {
    const raw = globalThis.localStorage.getItem(RANGE_STORAGE_KEY);
    if (raw === null) {
      return 5;
    }
    const parsed = Number(raw);
    if (parsed === 2 || parsed === 5 || parsed === 10) {
      return parsed;
    }
    throw new Error("Invalid radar range");
  } catch {
    try {
      globalThis.localStorage.removeItem(RANGE_STORAGE_KEY);
    } catch {
      // The default remains available without persistence.
    }
    return 5;
  }
}

function persistRange(rangeKm: RadarRangeKm): void {
  try {
    globalThis.localStorage.setItem(RANGE_STORAGE_KEY, String(rangeKm));
  } catch {
    // The selected range remains active for this session.
  }
}

export default function App() {
  const [watchTarget, setWatchTarget] = useState<WatchTarget | undefined>(loadWatchTarget);
  const [dataState, setDataState] = useState<DataState>(() =>
    watchTarget ? "waiting" : "selecting",
  );
  const [surface, setSurface] = useState<ForegroundSurface>("main");
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("connecting");
  const [dataset, setDataset] = useState<LiveDataset>();
  const [nowMs, setNowMs] = useState(Date.now);
  const [query, setQuery] = useState("");
  const [pickerScrollTop, setPickerScrollTop] = useState(0);
  const [rangeKm, setRangeKm] = useState<RadarRangeKm>(loadRange);
  const [aliasStore] = useState(() => new PilotAliasStore());
  const [identityRegistry] = useState(() => new IdentityRegistry());
  const [learnedAccounts, setLearnedAccounts] = useState<readonly LearnedAccount[]>(() => [
    ...aliasStore.getAll(),
  ]);
  const [portrait, setPortrait] = useState(() =>
    globalThis.matchMedia?.(PORTRAIT_QUERY).matches ?? false,
  );
  const clientRef = useRef<XContestLiveClient | undefined>(undefined);
  const appSurfaceRef = useRef<HTMLDivElement>(null);
  const gateHeadingRef = useRef<HTMLHeadingElement>(null);
  const rotationFocusRef = useRef<HTMLElement | undefined>(undefined);
  const settingsFocusReturnRef = useRef<HTMLElement | undefined>(undefined);
  const settingsExitSurface = useRef<ForegroundSurface>("main");

  useEffect(() => {
    const client = new XContestLiveClient({
      onDataset: (nextDataset) => {
        const receivedAt = Date.now();
        setDataset(nextDataset);
        const learned = aliasStore.mergeLivePilots(
          selectFlyingPilots(nextDataset, receivedAt),
          receivedAt,
        );
        setLearnedAccounts([...learned]);
      },
      onConnectionState: setConnectionState,
    });
    clientRef.current = client;
    client.start();
    return () => {
      client.stop();
      if (clientRef.current === client) {
        clientRef.current = undefined;
      }
    };
  }, [aliasStore]);

  useEffect(() => {
    let clockTimer: number | undefined;
    const updateVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (clockTimer !== undefined) {
          window.clearInterval(clockTimer);
          clockTimer = undefined;
        }
        clientRef.current?.suspend();
        return;
      }
      setNowMs(Date.now());
      clientRef.current?.resume();
      if (clockTimer === undefined) {
        clockTimer = window.setInterval(() => setNowMs(Date.now()), 1_000);
      }
    };
    document.addEventListener("visibilitychange", updateVisibility);
    updateVisibility();
    return () => {
      document.removeEventListener("visibilitychange", updateVisibility);
      if (clockTimer !== undefined) {
        window.clearInterval(clockTimer);
      }
    };
  }, []);

  useEffect(() => {
    const media = globalThis.matchMedia?.(PORTRAIT_QUERY);
    if (!media) {
      return;
    }
    const update = () => setPortrait(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const appSurface = appSurfaceRef.current;
    if (!appSurface) {
      return;
    }
    appSurface.inert = portrait;
    if (portrait) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && appSurface.contains(active)) {
        rotationFocusRef.current = active;
      }
      window.requestAnimationFrame(() => gateHeadingRef.current?.focus());
    } else {
      window.requestAnimationFrame(() => {
        if (rotationFocusRef.current?.isConnected) {
          rotationFocusRef.current.focus();
        }
      });
    }
  }, [portrait]);

  const livePilots = useMemo(
    () => selectFlyingPilots(dataset, nowMs),
    [dataset, nowMs],
  );
  const resolution = useMemo(
    () => resolveWatchTarget(watchTarget, livePilots),
    [watchTarget, livePilots],
  );

  useEffect(() => {
    if (!watchTarget) {
      if (dataState !== "selecting") {
        setDataState("selecting");
      }
      return;
    }
    if (resolution.kind === "resolved") {
      const resolvedTarget = resolution.target;
      if (
        watchTarget.uid !== resolvedTarget.uid ||
        watchTarget.username !== resolvedTarget.username ||
        watchTarget.fullName !== resolvedTarget.fullName ||
        watchTarget.countryIso !== resolvedTarget.countryIso
      ) {
        setWatchTarget(resolvedTarget);
        persistWatchTarget(resolvedTarget);
      }
      if (
        dataState !== "tracking" &&
        surface === "main" &&
        document.visibilityState === "visible"
      ) {
        setDataState("tracking");
      }
    } else if (dataState !== "waiting") {
      setDataState("waiting");
    }
  }, [dataState, resolution, surface, watchTarget]);

  const restoreSettingsFocus = useCallback(() => {
    window.requestAnimationFrame(() => {
      if (settingsFocusReturnRef.current?.isConnected) {
        settingsFocusReturnRef.current.focus();
        return;
      }
      appSurfaceRef.current
        ?.querySelector<HTMLButtonElement>('[aria-label="Settings"]')
        ?.focus();
    });
  }, []);

  useEffect(() => {
    if (surface !== "settings") {
      return;
    }
    const handlePopState = () => {
      const destination = settingsExitSurface.current;
      settingsExitSurface.current = "main";
      setSurface(destination);
      if (destination === "main") {
        restoreSettingsFocus();
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [restoreSettingsFocus, surface]);

  const selectTarget = (target: WatchTarget) => {
    persistWatchTarget(target);
    setWatchTarget(target);
    setDataState("waiting");
    setSurface("main");
  };

  const openSettings = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      settingsFocusReturnRef.current = active;
    }
    settingsExitSurface.current = "main";
    window.history.pushState({ paragliderRadar: "settings" }, "");
    setSurface("settings");
  };

  const leaveSettings = (destination: ForegroundSurface) => {
    settingsExitSurface.current = destination;
    window.history.back();
  };

  const chooseAnother = () => setSurface("picker");
  const retrySource = () => clientRef.current?.retry();
  const changeRange = (nextRange: RadarRangeKm) => {
    persistRange(nextRange);
    setRangeKm(nextRange);
  };

  let content: React.ReactNode;
  if (surface === "settings") {
    content = (
      <SettingsScreen
        target={watchTarget}
        learnedCount={learnedAccounts.length}
        connectionState={connectionState}
        onBack={() => leaveSettings("main")}
        onChangePilot={() => leaveSettings("picker")}
        onClearLearned={() => {
          aliasStore.clear();
          setLearnedAccounts([]);
        }}
        onRetry={retrySource}
      />
    );
  } else if (surface === "picker" || !watchTarget || dataState === "selecting") {
    content = (
      <PilotPicker
        query={query}
        livePilots={livePilots}
        learnedAccounts={learnedAccounts}
        connectionState={connectionState}
        savedTarget={watchTarget}
        scrollTop={pickerScrollTop}
        onQueryChange={setQuery}
        onScrollTopChange={setPickerScrollTop}
        onSelect={selectTarget}
        {...(watchTarget
          ? {
              onBack: () => {
                setSurface("main");
              },
            }
          : {})}
      />
    );
  } else if (resolution.kind === "resolved" && dataState === "tracking") {
    content = (
      <TrackingScreen
        selected={resolution.pilot}
        allPilots={livePilots}
        connectionState={connectionState}
        nowMs={nowMs}
        rangeKm={rangeKm}
        identityRegistry={identityRegistry}
        onRangeChange={changeRange}
        onSettings={openSettings}
        onChangePilot={chooseAnother}
        onRetry={retrySource}
      />
    );
  } else {
    const waitingResolution: Extract<WatchResolution, { kind: "waiting" }> =
      resolution.kind === "waiting"
        ? resolution
        : { kind: "waiting", reason: "not-live", target: watchTarget };
    content = (
      <WaitingScreen
        target={watchTarget}
        resolution={waitingResolution}
        connectionState={connectionState}
        onChooseAnother={chooseAnother}
        onRetry={retrySource}
      />
    );
  }

  return (
    <>
      <div
        className="app-surface"
        ref={appSurfaceRef}
        aria-hidden={portrait ? true : undefined}
      >
        {content}
      </div>
      {portrait ? (
        <PortraitGate ref={gateHeadingRef} connectionState={connectionState} />
      ) : null}
    </>
  );
}
