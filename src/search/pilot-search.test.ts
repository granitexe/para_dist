import { describe, expect, it } from "vitest";
import type { PilotFix } from "../domain/pilots";
import {
  PilotAliasStore,
  searchPilots,
  type AliasStorage,
  type LearnedAccount,
} from "./pilot-search";

function pilot(uid: string, username: string, fullName?: string): PilotFix {
  return {
    uid,
    flightId: uid,
    username,
    ...(fullName ? { fullName } : {}),
    countryIso: "SI",
    longitude: 14,
    latitude: 46,
    reportedAltitudeM: 1_800,
    fixTimeMs: 1_000,
    ageMs: 0,
  };
}

class MemoryStorage implements AliasStorage {
  value: string | null = null;
  removed = false;
  failWrites = false;

  getItem() {
    return this.value;
  }

  setItem(_key: string, value: string) {
    if (this.failWrites) {
      throw new Error("quota");
    }
    this.value = value;
  }

  removeItem() {
    this.removed = true;
    this.value = null;
  }
}

describe("searchPilots", () => {
  it("matches normalized names and usernames without merging distinct UIDs", () => {
    const live = pilot("live", "zgarcia", "Zoë García");
    const learned: LearnedAccount[] = [
      {
        uid: "learned",
        username: "zgarcia",
        fullName: "Zora Garcia",
        lastSeen: 1,
      },
    ];

    const byName = searchPilots("Zoe Garcia", [live], learned);
    expect(byName.rows[0]).toMatchObject({ uid: "live", live: true });
    const byUsername = searchPilots("zgarcia", [live], learned);
    expect(byUsername.rows.map((row) => row.uid)).toEqual(["live", "learned"]);
    expect(byUsername.hasExactUsername).toBe(true);
    expect(searchPilots("unknown-user", [live], learned)).toMatchObject({
      rows: [],
      matchCount: 0,
      hasExactUsername: false,
    });
  });

  it("shows only live pilots at empty input and caps disclosed matches at 30", () => {
    const pilots = Array.from({ length: 35 }, (_, index) =>
      pilot(`uid-${index.toString().padStart(2, "0")}`, `pilot${index}`, `Sample ${index}`),
    );
    const learned: LearnedAccount[] = [
      { uid: "grounded", username: "grounded", fullName: "Aaron", lastSeen: 1 },
    ];

    const empty = searchPilots("", [pilots[1]!, pilots[0]!], learned);
    expect(empty.rows.map((row) => row.uid)).toEqual(["uid-00", "uid-01"]);
    const matched = searchPilots("sample", pilots, learned);
    expect(matched.matchCount).toBe(35);
    expect(matched.rows).toHaveLength(30);
    expect(matched.rows.every((row) => row.live)).toBe(true);
  });
});

describe("PilotAliasStore", () => {
  it("removes corrupt storage and keeps working in memory after quota failure", () => {
    const storage = new MemoryStorage();
    storage.value = "{bad json";
    const store = new PilotAliasStore(storage);
    expect(storage.removed).toBe(true);
    expect(store.getAll()).toEqual([]);

    storage.failWrites = true;
    const accounts = store.mergeLivePilots([pilot("uid", "pilot", "Pilot Name")], 5_000);
    expect(accounts).toEqual([
      {
        uid: "uid",
        username: "pilot",
        fullName: "Pilot Name",
        countryIso: "SI",
        lastSeen: 5_000,
      },
    ]);
  });

  it("updates by UID, preserves username collisions, and sorts by last seen", () => {
    const storage = new MemoryStorage();
    const store = new PilotAliasStore(storage);
    store.mergeLivePilots([pilot("one", "shared"), pilot("two", "shared")], 1_000);
    store.mergeLivePilots([pilot("one", "renamed")], 2_000);

    expect(store.getAll().map(({ uid, username }) => ({ uid, username }))).toEqual([
      { uid: "one", username: "renamed" },
      { uid: "two", username: "shared" },
    ]);
    expect(JSON.parse(storage.value ?? "[]")).toHaveLength(2);
  });
});
