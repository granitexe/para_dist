import { expect, test, type Page } from "@playwright/test";

interface FixturePilot {
  id: string;
  uid: string;
  username: string;
  fullName?: string;
  countryIso?: string;
  latitude: number;
  longitude: number;
  altitudeM: number;
  ageMs?: number;
  landed?: boolean;
  isFlight?: boolean;
  faiClass?: string;
  simulation?: boolean;
}

interface FixtureController {
  setPilots(pilots: FixturePilot[]): void;
  emitBaseline(): void;
  pauseBaselines(paused: boolean): void;
  disconnect(): void;
}

declare global {
  interface Window {
    __radarFixture: FixtureController;
  }
}

const CENTER_ID = "11111111-1111-4111-8111-111111111111";
const NORTH_ID = "22222222-2222-4222-8222-222222222222";
const EAST_ID = "33333333-3333-4333-8333-333333333333";
const SOUTH_ID = "44444444-4444-4444-8444-444444444444";
const runtimeErrors = new WeakMap<Page, string[]>();

function standardPilots(ages: Partial<Record<"center" | "north" | "east", number>> = {}) {
  return [
    {
      id: CENTER_ID,
      uid: "center-uid",
      username: "zgarcia",
      fullName: "Zoë García",
      countryIso: "SI",
      latitude: 46,
      longitude: 14,
      altitudeM: 1_800,
      ageMs: ages.center ?? 1_000,
    },
    {
      id: NORTH_ID,
      uid: "north-uid",
      username: "northpilot",
      fullName: "North Pilot",
      countryIso: "AT",
      latitude: 46.008_993_2,
      longitude: 14,
      altitudeM: 1_820,
      ageMs: ages.north ?? 1_000,
    },
    {
      id: EAST_ID,
      uid: "east-uid",
      username: "eastpilot",
      fullName: "East Pilot",
      countryIso: "IT",
      latitude: 46,
      longitude: 14.051_8,
      altitudeM: 2_600,
      ageMs: ages.east ?? 1_000,
    },
    {
      id: SOUTH_ID,
      uid: "south-uid",
      username: "southpilot",
      fullName: "South Pilot",
      countryIso: "FR",
      latitude: 45.937_05,
      longitude: 14,
      altitudeM: 1_700,
      ageMs: 1_000,
    },
  ] satisfies FixturePilot[];
}

async function installFixture(page: Page, initialPilots: FixturePilot[]) {
  await page.addInitScript(
    ({ pilots }) => {
      let currentPilots = pilots;
      let baselinesPaused = false;
      let latestSocket: SyntheticWebSocket | undefined;

      function protocolMaps() {
        const staticContents: Record<string, unknown> = Object.create(null);
        const infoContents: Record<string, unknown> = Object.create(null);
        for (const pilot of currentPilots) {
          staticContents[pilot.id] = {
            user: {
              uid: pilot.uid,
              username: pilot.username,
              ...(pilot.fullName ? { fullname: pilot.fullName } : {}),
              ...(pilot.countryIso ? { nationality: pilot.countryIso } : {}),
            },
            faiClass: pilot.faiClass ?? "FAI-3 (PG)",
            simulation: pilot.simulation ?? false,
          };
          infoContents[pilot.id] = {
            lastFix: [
              pilot.longitude,
              pilot.latitude,
              pilot.altitudeM,
              {
                g: pilot.altitudeM - 5,
                t: new Date(Date.now() - (pilot.ageMs ?? 1_000)).toISOString(),
              },
            ],
            isFlight: pilot.isFlight ?? true,
            landed: pilot.landed ?? false,
          };
        }
        return { staticContents, infoContents };
      }

      function emitBaseline() {
        if (!latestSocket) {
          return;
        }
        const { staticContents, infoContents } = protocolMaps();
        latestSocket.onmessage?.(
          new MessageEvent("message", {
            data: JSON.stringify({ tag: "LiveStaticInfos", static: staticContents }),
          }),
        );
        latestSocket.onmessage?.(
          new MessageEvent("message", {
            data: JSON.stringify({ tag: "LiveFlightInfos", info: infoContents }),
          }),
        );
      }

      class SyntheticWebSocket {
        binaryType: BinaryType = "blob";
        onopen: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(_url: string) {
          latestSocket = this;
          queueMicrotask(() => {
            this.onopen?.(new Event("open"));
            this.onmessage?.(
              new MessageEvent("message", { data: new Uint8Array(128).buffer }),
            );
          });
        }

        send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
          if (typeof data !== "string") {
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(data) as unknown;
          } catch {
            return;
          }
          if (
            parsed !== null &&
            typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            "tag" in parsed &&
            parsed.tag === "WebFollow" &&
            !baselinesPaused
          ) {
            queueMicrotask(emitBaseline);
          }
        }

        close() {
          this.onclose?.(new CloseEvent("close", { code: 1000 }));
        }
      }

      Object.defineProperty(globalThis, "WebSocket", {
        configurable: true,
        writable: true,
        value: SyntheticWebSocket,
      });
      window.__radarFixture = {
        setPilots(nextPilots) {
          currentPilots = nextPilots;
        },
        emitBaseline,
        pauseBaselines(paused) {
          baselinesPaused = paused;
        },
        disconnect() {
          latestSocket?.onclose?.(
            new CloseEvent("close", { code: 1006, reason: "synthetic loss" }),
          );
        },
      };
    },
    { pilots: initialPilots },
  );
}

async function chooseCenterPilot(page: Page) {
  const search = page.getByRole("searchbox", {
    name: "Search username or real name",
  });
  await search.fill("zgarcia");
  const result = page.getByRole("button", {
    name: /Zoë García \[zgarcia\].*Live now, center/i,
  });
  await expect(result).toBeVisible();
  await result.click();
  await expect(page.getByTestId("center-altitude")).toContainText("1,800 m");
}

async function setPilotsAndEmit(page: Page, pilots: FixturePilot[]) {
  await page.evaluate((nextPilots) => {
    window.__radarFixture.setPilots(nextPilots);
    window.__radarFixture.emitBaseline();
  }, pilots);
}

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  runtimeErrors.set(page, errors);
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
});

test.afterEach(async ({ page }) => {
  expect(runtimeErrors.get(page) ?? []).toEqual([]);
});

test("searches by name and username, centers the radar, and preserves identities across ranges", async ({
  page,
}) => {
  await installFixture(page, standardPilots());
  await page.goto("/");
  await expect(page.getByText("Live source ready", { exact: true })).toBeVisible();

  const search = page.getByRole("searchbox", {
    name: "Search username or real name",
  });
  await search.fill("Zoë García");
  await expect(
    page.getByRole("button", { name: /Zoë García \[zgarcia\].*Live now, center/i }),
  ).toBeVisible();
  await search.fill("zgarcia");
  await page
    .getByRole("button", { name: /Zoë García \[zgarcia\].*Live now, center/i })
    .click();

  await expect(page.getByTestId("center-altitude")).toHaveText("1,800 m");
  await expect(page.locator(".height-row")).toHaveCount(2);
  await expect(page.locator(".height-row").nth(0)).toHaveAttribute(
    "data-peer-uid",
    "north-uid",
  );
  await expect(page.locator(".height-row").nth(1)).toHaveAttribute(
    "data-peer-uid",
    "east-uid",
  );

  const initialGeometry = await page.evaluate(() => {
    const center = document.querySelector<SVGCircleElement>("[data-testid='center-marker']");
    const svg = document.querySelector<SVGSVGElement>(".radar-svg");
    const markers = [...document.querySelectorAll<SVGCircleElement>(".radar-marker")].map(
      (marker) => ({
        uid: marker.dataset.peerUid,
        ordinal: marker.dataset.ordinal,
        color: marker.dataset.color,
        diameter: Number(marker.dataset.diameter),
      }),
    );
    return {
      centerX: Number(center?.getAttribute("cx")),
      centerY: Number(center?.getAttribute("cy")),
      expectedX: Number(svg?.getAttribute("width")) / 2,
      expectedY: Number(svg?.getAttribute("height")) / 2,
      markers,
    };
  });
  expect(initialGeometry.centerX).toBeCloseTo(initialGeometry.expectedX, 5);
  expect(initialGeometry.centerY).toBeCloseTo(initialGeometry.expectedY, 5);
  const northIdentity = initialGeometry.markers.find((marker) => marker.uid === "north-uid");
  const eastIdentity = initialGeometry.markers.find((marker) => marker.uid === "east-uid");
  expect(northIdentity?.diameter).toBeGreaterThan(eastIdentity?.diameter ?? Infinity);
  expect(northIdentity?.color).not.toBe(eastIdentity?.color);

  await page.getByRole("button", { name: "2 km" }).click();
  await expect(page.locator(".height-row")).toHaveCount(1);
  await expect(page.locator(".height-row")).toHaveAttribute("data-peer-uid", "north-uid");

  await page.getByRole("button", { name: "10 km" }).click();
  await expect(page.locator(".height-row")).toHaveCount(3);
  await expect(page.locator(".height-row").nth(2)).toHaveAttribute(
    "data-peer-uid",
    "south-uid",
  );
  const finalIdentities = await page.locator(".radar-marker").evaluateAll((markers) =>
    markers.map((marker) => ({
      uid: (marker as SVGCircleElement).dataset.peerUid,
      ordinal: (marker as SVGCircleElement).dataset.ordinal,
      color: (marker as SVGCircleElement).dataset.color,
    })),
  );
  expect(finalIdentities.find((identity) => identity.uid === "north-uid")).toMatchObject({
    ordinal: northIdentity?.ordinal,
    color: northIdentity?.color,
  });
  expect(finalIdentities.find((identity) => identity.uid === "east-uid")).toMatchObject({
    ordinal: eastIdentity?.ordinal,
    color: eastIdentity?.color,
  });

  await page.evaluate(() => {
    window.__radarFixture.pauseBaselines(true);
    window.__radarFixture.disconnect();
  });
  await expect(page.getByText(/FROZEN · CONNECTION LOST/)).toBeVisible();
  await expect(page.getByTestId("radar-plot")).toHaveClass(/radar-plot--frozen/);
  await expect(page.getByTestId("height-panel")).toHaveClass(/height-panel--frozen/);
  await expect(page.getByTestId("center-altitude")).toContainText("LAST 1,800 m");
  for (const range of ["2 km", "5 km", "10 km"]) {
    await expect(page.getByRole("button", { name: range })).toBeDisabled();
  }
});

test("expires peers and the centered pilot independently while disconnected", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-08-15T20:00:00.000Z") });
  const pilots = standardPilots({ center: 116_000, north: 119_200, east: 118_000 }).slice(
    0,
    3,
  );
  await installFixture(page, pilots);
  await page.goto("/");
  await expect(page.getByText("Live source ready", { exact: true })).toBeVisible();
  await page.clock.runFor(150);
  await chooseCenterPilot(page);
  await page.evaluate(() => {
    window.__radarFixture.pauseBaselines(true);
    window.__radarFixture.disconnect();
  });
  await expect(page.locator(".height-row")).toHaveCount(2);

  await page.clock.runFor(1_100);
  await expect(page.locator(".height-row")).toHaveCount(1);
  await expect(page.locator(".height-row")).toHaveAttribute("data-peer-uid", "east-uid");
  await page.clock.runFor(1_100);
  await expect(page.locator(".height-row")).toHaveCount(0);
  await expect(page.getByTestId("center-altitude")).toContainText("LAST 1,800 m");
  await page.clock.runFor(2_000);
  await expect(page.getByRole("heading", { name: "Zoë García [zgarcia]" })).toBeVisible();
  await expect(
    page.getByText(
      /(?:Connecting — waiting for a current live snapshot|Connection lost — waiting for a fresh live snapshot)/,
    ),
  ).toBeVisible();
});

test("persists an exact grounded watch, learns its identity, and refuses duplicate usernames", async ({
  page,
}) => {
  await installFixture(page, []);
  await page.goto("/");
  await expect(page.getByText("Live source ready", { exact: true })).toBeVisible();
  const search = page.getByRole("searchbox", {
    name: "Search username or real name",
  });
  await search.fill("groundpilot");
  await page
    .getByRole("button", { name: /Watch exact username “groundpilot”.*unverified/i })
    .click();
  await expect(page.getByRole("heading", { name: "groundpilot" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "groundpilot" })).toBeVisible();
  const grounded: FixturePilot = {
    id: CENTER_ID,
    uid: "ground-uid",
    username: "groundpilot",
    fullName: "Zoë Ground",
    countryIso: "SI",
    latitude: 46,
    longitude: 14,
    altitudeM: 1_600,
  };
  await setPilotsAndEmit(page, [grounded]);
  await expect(page.getByTestId("center-altitude")).toHaveText("1,600 m");
  const savedTarget = await page.evaluate(() =>
    localStorage.getItem("paraglider-radar.watch-target.v1"),
  );
  expect(savedTarget).toContain('"uid":"ground-uid"');

  await setPilotsAndEmit(page, []);
  await expect(page.getByRole("button", { name: "Choose another pilot" })).toBeVisible();
  await page.getByRole("button", { name: "Choose another pilot" }).click();
  await page.getByRole("searchbox").fill("Zoe Ground");
  await expect(
    page.getByRole("button", { name: /Zoë Ground \[groundpilot\].*Known account, wait/i }),
  ).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem(
      "paraglider-radar.watch-target.v1",
      JSON.stringify({ username: "duplicate" }),
    );
  });
  await page.reload();
  const duplicatePilots: FixturePilot[] = [
    {
      ...grounded,
      id: NORTH_ID,
      uid: "duplicate-one",
      username: "duplicate",
      fullName: "Duplicate One",
    },
    {
      ...grounded,
      id: EAST_ID,
      uid: "duplicate-two",
      username: "DUPLICATE",
      fullName: "Duplicate Two",
    },
  ];
  await setPilotsAndEmit(page, duplicatePilots);
  await expect(
    page.getByText("Multiple live accounts use this username — no account was selected"),
  ).toBeVisible();
  await expect(page.locator(".tracking-shell")).toHaveCount(0);
});

test("preserves picker state through portrait gating and restores Settings focus", async ({
  page,
}) => {
  await installFixture(page, standardPilots());
  await page.goto("/");
  await expect(page.getByText("Live source ready", { exact: true })).toBeVisible();
  const search = page.getByRole("searchbox");
  await search.fill("zgar");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("heading", { name: "Rotate your phone to landscape" }),
  ).toBeFocused();
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await expect(page.locator("#pilot-search")).toHaveValue("zgar");

  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole("searchbox")).toHaveValue("zgar");
  await page.getByRole("searchbox").fill("zgarcia");
  await page
    .getByRole("button", { name: /Zoë García \[zgarcia\].*Live now, center/i })
    .click();
  const settingsButton = page.getByRole("button", { name: "Settings" });
  await settingsButton.click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back from Settings" })).toBeFocused();
  await expect(page.getByRole("button", { name: "2 km" })).toHaveCount(0);

  await page.goBack();
  await expect(page.getByTestId("center-altitude")).toContainText("1,800 m");
  await expect(settingsButton).toBeFocused();
  await settingsButton.click();
  await page.getByRole("button", { name: "Change pilot" }).click();
  await expect(page.getByText(/Current: Zoë García \[zgarcia\]/)).toBeVisible();

  await page.setViewportSize({ width: 740, height: 280 });
  await expect(page.getByText("Grounded: exact username only", { exact: true })).toBeVisible();
  await expect(page.getByText("Delayed · not collision avoidance", { exact: true })).toBeVisible();
  await expect(page.locator(".picker-help--directory")).toBeHidden();
  await expect(page.getByRole("searchbox")).toBeVisible();
});

test("keeps the fixed rail usable at all landscape sizes", async ({ page }) => {
  await installFixture(page, standardPilots());
  await page.goto("/");
  await chooseCenterPilot(page);

  for (const viewport of [
    { width: 844, height: 390 },
    { width: 740, height: 360 },
    { width: 568, height: 320 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(page.getByTestId("height-panel")).toBeVisible();
    const layout = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".height-panel");
      const list = document.querySelector<HTMLElement>(".height-list");
      const visibleButtons = [...document.querySelectorAll<HTMLButtonElement>("button")]
        .filter((button) => button.getBoundingClientRect().width > 0)
        .map((button) => ({
          width: button.getBoundingClientRect().width,
          height: button.getBoundingClientRect().height,
        }));
      return {
        bodyScrollWidth: document.body.scrollWidth,
        bodyClientWidth: document.body.clientWidth,
        bodyScrollHeight: document.body.scrollHeight,
        bodyClientHeight: document.body.clientHeight,
        railRight: rail?.getBoundingClientRect().right,
        listOverflow: list ? getComputedStyle(list).overflowY : "missing",
        visibleButtons,
      };
    });
    expect(layout.bodyScrollWidth).toBe(layout.bodyClientWidth);
    expect(layout.bodyScrollHeight).toBe(layout.bodyClientHeight);
    expect(layout.railRight).toBeCloseTo(viewport.width, 1);
    expect(layout.listOverflow).toBe("auto");
    expect(layout.visibleButtons.every((button) => button.height >= 48)).toBe(true);
    expect(layout.visibleButtons.every((button) => button.width >= 48)).toBe(true);
  }
});

test("places 36 overlapping peers individually with leader lines and a scrolling rail", async ({
  page,
}) => {
  const longName = "A Very Long Synthetic Center Pilot Identity ".repeat(4).trim();
  const center: FixturePilot = {
    id: CENTER_ID,
    uid: "crowd-center",
    username: "crowdcenter",
    fullName: longName,
    latitude: 46,
    longitude: 14,
    altitudeM: 1_800,
  };
  const peers = Array.from({ length: 36 }, (_, index) => {
    const suffix = (index + 10).toString(16).padStart(12, "0");
    return {
      id: `aaaaaaaa-aaaa-4aaa-8aaa-${suffix}`,
      uid: `crowd-peer-${index}`,
      username: `crowd${index.toString().padStart(2, "0")}`,
      fullName: `Overlapping Pilot ${index}`,
      latitude: 46.008_993_2,
      longitude: 14,
      altitudeM: 2_900,
    } satisfies FixturePilot;
  });
  await installFixture(page, [center, ...peers]);
  await page.goto("/");
  await page.getByRole("searchbox").fill("crowdcenter");
  await page
    .getByRole("button", { name: new RegExp(`crowdcenter.*Live now, center`, "i") })
    .click();
  await expect(page.locator(".radar-marker")).toHaveCount(36);
  await expect(page.locator(".height-row")).toHaveCount(36);
  expect(await page.locator(".radar-leader").count()).toBeGreaterThanOrEqual(8);

  const geometry = await page.evaluate(() => {
    const disc = document.querySelector<SVGCircleElement>(".radar-disc");
    const centerX = Number(disc?.getAttribute("cx"));
    const centerY = Number(disc?.getAttribute("cy"));
    const radius = Number(disc?.getAttribute("r"));
    const markers = [...document.querySelectorAll<SVGCircleElement>(".radar-marker")].map(
      (marker) => ({
        x: Number(marker.getAttribute("cx")),
        y: Number(marker.getAttribute("cy")),
        radius: Number(marker.getAttribute("r")),
      }),
    );
    const allInside = markers.every(
      (marker) =>
        Math.hypot(marker.x - centerX, marker.y - centerY) + marker.radius + 2 <=
        radius + 0.01,
    );
    let overlapCount = 0;
    for (let left = 0; left < markers.length; left += 1) {
      for (let right = left + 1; right < markers.length; right += 1) {
        const a = markers[left]!;
        const b = markers[right]!;
        if (Math.hypot(a.x - b.x, a.y - b.y) < a.radius + b.radius + 3) {
          overlapCount += 1;
        }
      }
    }
    const list = document.querySelector<HTMLElement>(".height-list");
    return {
      allInside,
      overlapCount,
      listScrolls: (list?.scrollHeight ?? 0) > (list?.clientHeight ?? 0),
      bodyScrolls: document.body.scrollHeight > document.body.clientHeight,
      centerAccessibleName: document.querySelector(".height-center")?.getAttribute("aria-label"),
    };
  });
  expect(geometry.allInside).toBe(true);
  expect(geometry.overlapCount).toBe(0);
  expect(geometry.listScrolls).toBe(true);
  expect(geometry.bodyScrolls).toBe(false);
  expect(geometry.centerAccessibleName).toContain(longName);
});
