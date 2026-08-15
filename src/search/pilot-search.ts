import Fuse from "fuse.js";
import type { PilotFix } from "../domain/pilots";
import { normalizeSearchText } from "../domain/pilots";

export interface LearnedAccount {
  readonly uid: string;
  readonly username: string;
  readonly fullName?: string;
  readonly countryIso?: string;
  readonly lastSeen: number;
}

export interface PilotSearchRow {
  readonly uid: string;
  readonly username: string;
  readonly fullName?: string;
  readonly countryIso?: string;
  readonly live: boolean;
  readonly pilot?: PilotFix;
}

export interface PilotSearchResult {
  readonly rows: readonly PilotSearchRow[];
  readonly matchCount: number;
  readonly hasExactUsername: boolean;
}

export interface AliasStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface SearchCandidate extends PilotSearchRow {
  readonly normalizedUsername: string;
  readonly normalizedFullName: string;
  readonly normalizedName: string;
}

interface RankedCandidate {
  readonly candidate: SearchCandidate;
  readonly score: number;
}

const ALIASES_STORAGE_KEY = "paraglider-radar.aliases.v1";
const MAX_LEARNED_ACCOUNTS = 2_000;
const MAX_SEARCH_ROWS = 30;

export function searchPilots(
  query: string,
  livePilots: readonly PilotFix[],
  learnedAccounts: readonly LearnedAccount[],
): PilotSearchResult {
  const liveByUid = new Map(livePilots.map((pilot) => [pilot.uid, pilot]));
  const candidatesByUid = new Map<string, SearchCandidate>();

  for (const account of learnedAccounts.slice(0, MAX_LEARNED_ACCOUNTS)) {
    if (!isValidLearnedAccount(account)) {
      continue;
    }
    const live = liveByUid.get(account.uid);
    const username = live?.username ?? account.username;
    const fullName = live?.fullName ?? account.fullName;
    const countryIso = live?.countryIso ?? account.countryIso;
    candidatesByUid.set(account.uid, {
      uid: account.uid,
      username,
      ...(fullName ? { fullName } : {}),
      ...(countryIso ? { countryIso } : {}),
      live: Boolean(live),
      ...(live ? { pilot: live } : {}),
      normalizedUsername: normalizeSearchText(username),
      normalizedFullName: normalizeSearchText(fullName ?? ""),
      normalizedName: normalizeSearchText(fullName ?? username),
    });
  }

  for (const pilot of livePilots) {
    candidatesByUid.set(pilot.uid, {
      uid: pilot.uid,
      username: pilot.username,
      ...(pilot.fullName ? { fullName: pilot.fullName } : {}),
      ...(pilot.countryIso ? { countryIso: pilot.countryIso } : {}),
      live: true,
      pilot,
      normalizedUsername: normalizeSearchText(pilot.username),
      normalizedFullName: normalizeSearchText(pilot.fullName ?? ""),
      normalizedName: normalizeSearchText(pilot.fullName ?? pilot.username),
    });
  }

  const normalizedQuery = normalizeSearchText(query);
  let ranked: RankedCandidate[];
  if (normalizedQuery.length === 0) {
    ranked = [...candidatesByUid.values()]
      .filter((candidate) => candidate.live)
      .sort(
        (left, right) =>
          left.normalizedName.localeCompare(right.normalizedName) ||
          left.normalizedUsername.localeCompare(right.normalizedUsername) ||
          left.uid.localeCompare(right.uid),
      )
      .map((candidate) => ({ candidate, score: 0 }));
  } else {
    const fuse = new Fuse([...candidatesByUid.values()], {
      keys: [
        { name: "normalizedUsername", weight: 0.6 },
        { name: "normalizedFullName", weight: 0.4 },
      ],
      threshold: 0.32,
      ignoreLocation: true,
      minMatchCharLength: 2,
      includeScore: true,
      shouldSort: false,
    });
    ranked = fuse.search(normalizedQuery).map(({ item, score }) => ({
      candidate: item,
      score: score ?? 1,
    }));
    ranked.sort((left, right) => {
      const leftCandidate = left.candidate;
      const rightCandidate = right.candidate;
      return (
        Number(rightCandidate.live) - Number(leftCandidate.live) ||
        Number(rightCandidate.normalizedUsername === normalizedQuery) -
          Number(leftCandidate.normalizedUsername === normalizedQuery) ||
        Number(rightCandidate.normalizedUsername.startsWith(normalizedQuery)) -
          Number(leftCandidate.normalizedUsername.startsWith(normalizedQuery)) ||
        Number(rightCandidate.normalizedFullName.startsWith(normalizedQuery)) -
          Number(leftCandidate.normalizedFullName.startsWith(normalizedQuery)) ||
        left.score - right.score ||
        leftCandidate.normalizedName.localeCompare(rightCandidate.normalizedName) ||
        leftCandidate.uid.localeCompare(rightCandidate.uid)
      );
    });
  }

  const hasExactUsername = ranked.some(
    ({ candidate }) => candidate.normalizedUsername === normalizedQuery,
  );
  return {
    rows: ranked.slice(0, MAX_SEARCH_ROWS).map(({ candidate }) => ({
      uid: candidate.uid,
      username: candidate.username,
      ...(candidate.fullName ? { fullName: candidate.fullName } : {}),
      ...(candidate.countryIso ? { countryIso: candidate.countryIso } : {}),
      live: candidate.live,
      ...(candidate.pilot ? { pilot: candidate.pilot } : {}),
    })),
    matchCount: ranked.length,
    hasExactUsername,
  };
}

export class PilotAliasStore {
  private readonly storage: AliasStorage | undefined;
  private accounts: LearnedAccount[];

  constructor(storage?: AliasStorage) {
    if (storage) {
      this.storage = storage;
    } else {
      try {
        this.storage = globalThis.localStorage;
      } catch {
        this.storage = undefined;
      }
    }
    this.accounts = this.readStoredAccounts();
  }

  getAll(): readonly LearnedAccount[] {
    return this.accounts;
  }

  mergeLivePilots(
    pilots: readonly PilotFix[],
    seenAtMs: number,
  ): readonly LearnedAccount[] {
    if (!Number.isFinite(seenAtMs) || seenAtMs < 0) {
      return this.accounts;
    }

    const byUid = new Map(this.accounts.map((account) => [account.uid, account]));
    for (const pilot of pilots) {
      const account: LearnedAccount = {
        uid: pilot.uid,
        username: pilot.username,
        ...(pilot.fullName ? { fullName: pilot.fullName } : {}),
        ...(pilot.countryIso ? { countryIso: pilot.countryIso } : {}),
        lastSeen: seenAtMs,
      };
      if (isValidLearnedAccount(account)) {
        byUid.set(pilot.uid, account);
      }
    }
    this.accounts = [...byUid.values()]
      .sort(
        (left, right) =>
          right.lastSeen - left.lastSeen || left.uid.localeCompare(right.uid),
      )
      .slice(0, MAX_LEARNED_ACCOUNTS);
    this.persist();
    return this.accounts;
  }

  clear(): void {
    this.accounts = [];
    try {
      this.storage?.removeItem(ALIASES_STORAGE_KEY);
    } catch {
      // In-memory state remains usable when storage is blocked.
    }
  }

  private readStoredAccounts(): LearnedAccount[] {
    let raw: string | null;
    try {
      raw = this.storage?.getItem(ALIASES_STORAGE_KEY) ?? null;
    } catch {
      return [];
    }
    if (raw === null) {
      return [];
    }

    try {
      const parsed = JSON.parse(raw) as unknown;
      if (
        !Array.isArray(parsed) ||
        parsed.length > MAX_LEARNED_ACCOUNTS ||
        !parsed.every(isValidLearnedAccount)
      ) {
        throw new Error("Invalid learned account storage");
      }
      return [...parsed]
        .sort(
          (left, right) =>
            right.lastSeen - left.lastSeen || left.uid.localeCompare(right.uid),
        )
        .slice(0, MAX_LEARNED_ACCOUNTS);
    } catch {
      try {
        this.storage?.removeItem(ALIASES_STORAGE_KEY);
      } catch {
        // Corrupt storage cannot block the in-memory fallback.
      }
      return [];
    }
  }

  private persist(): void {
    try {
      this.storage?.setItem(ALIASES_STORAGE_KEY, JSON.stringify(this.accounts));
    } catch {
      // Quota and privacy-mode failures degrade to this session's memory.
    }
  }
}

function isValidLearnedAccount(value: unknown): value is LearnedAccount {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const account = value as Record<string, unknown>;
  return (
    typeof account.uid === "string" &&
    account.uid.trim().length > 0 &&
    account.uid.length <= 128 &&
    typeof account.username === "string" &&
    account.username.trim().length > 0 &&
    account.username.length <= 64 &&
    (account.fullName === undefined ||
      (typeof account.fullName === "string" && account.fullName.length <= 200)) &&
    (account.countryIso === undefined ||
      (typeof account.countryIso === "string" &&
        /^[a-z]{2}$/i.test(account.countryIso))) &&
    typeof account.lastSeen === "number" &&
    Number.isFinite(account.lastSeen) &&
    account.lastSeen >= 0
  );
}
