import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { z } from "zod";
import { ApiError } from "../src/lib/api/errors.ts";
import { createApiClient } from "../src/lib/api/client.ts";
import { endpoints } from "../src/lib/api/registry.ts";
import { seedSchema } from "../src/lib/api/schemas/seed.ts";
import type { saveFloorPlanScanRequestSchema } from "../src/lib/api/schemas/floor-plans.ts";
import {
  addDays,
  addMonths,
  todayIn,
  zonedTimeToInstant,
} from "../src/lib/dates.ts";
import { boxOf } from "../src/lib/floor-plans/geometry.ts";
import { importSeed } from "./seed/import.ts";

const USAGE = `Usage: bun scripts/demo.ts --url <http://host:3000> [--locale de|en] [--out <file.json>]

Fills an empty server with an invented household: two people, the example seed
(seed/example.<locale>.json), finished tasks, contacts, defects, parts, costs
and an appointment. The server must have no user yet. Prints (and with --out
writes) the sign-in and the addresses of a few entries as JSON; the store
screenshots of the mobile apps are taken from it (mobile/scripts/screenshots).

Environment:
  HAUSWART_SETUP_TOKEN    the server's setup token, when it was started with one
  HAUSWART_DEMO_PASSWORD  the password of both people instead of the published one
                          (then left out of the output)`;

export const DEMO_USERNAME = "demo";
export const DEMO_PASSWORD = "demo-household-only";

type Locale = "de" | "en";

const TEXTS = {
  de: {
    first: "Anna",
    second: "Ben",
    management: "Hausverwaltung",
    managementCompany: "Muster Verwaltung AG",
    plumber: "Sanitär Notdienst",
    plumberCompany: "Muster Sanitär GmbH",
    defectTap: "Wasserhahn tropft",
    defectTapDetail: "Spüle, Kaltwasser",
    defectJoint: "Riss in der Silikonfuge",
    defectJointDetail: "Duschwanne, linke Ecke",
    defectFloor: "Kratzer im Parkett",
    defectFloorDetail: "Vor der Balkontür",
    reported: "Der Verwaltung gemeldet.",
    fixed: "Vom Bodenleger ausgebessert.",
    partFilter: "Aktivkohlefilter DA-60",
    partBags: "Kehrichtsäcke 35 l",
    partDescaler: "Entkalker",
    supplier: "Musterwerk Shop",
    costs: [
      ["Wocheneinkauf", "groceries", 14230, 1],
      ["Strom Oktober", "utilities", 8640, 3],
      ["Aktivkohlefilter", "household", 3490, 5],
      ["Abendessen zu zweit", "dining", 9600, 8],
      ["Wocheneinkauf", "groceries", 12875, 9],
      ["Internet", "subscriptions", 5900, 12],
      ["Reparatur Geschirrspüler", "repair", 21800, 15],
      ["Pflanzenerde und Dünger", "household", 2760, 18],
      ["Hausratversicherung", "insurance", 31200, 24],
    ],
    policies: {
      household: "Hausrat und Haftpflicht",
      car: "Motorfahrzeugversicherung",
    },
    recurring: {
      internet: "Internet",
      management: "Akonto Stockwerkeigentum",
    },
    appointment: "Winterreifen montieren",
    garage: "Garage Muster",
    station: "Tankstelle Muster",
    fuel: "",
    plan: "Wohnung",
    page: "Übergabe für die Vertretung",
    slug: "uebergabe",
    pageBody: `Alles, was du für die Woche brauchst. Bei Fragen steht der Kontakt auf dem Notfallblatt.

:::warning
**Vor dem Verlassen:** Herd aus, Fenster zu, Wasserhahn der Waschmaschine schliessen.
:::

## Pflanzen

- Die Monstera braucht einmal pro Woche Wasser, etwa einen halben Liter.
- Die Kräuter auf dem Balkon nur, wenn die Erde trocken ist.

## Kehricht

Am Mittwoch bis 7 Uhr vor das Haus stellen. Säcke liegen unter der Spüle.

:::secret
WLAN: **Musternetz**, Passwort: \`beispiel-passwort\`
:::

## Waschmaschine

1. Flusensieb vorne rechts prüfen.
2. Höchstens 6 kg einfüllen.
3. Nach dem Waschen die Tür offen lassen.
`,
    books: {} as Record<string, string>,
  },
  en: {
    first: "Anna",
    second: "Ben",
    management: "Property management",
    managementCompany: "Sample Property Ltd",
    plumber: "Emergency plumber",
    plumberCompany: "Sample Plumbing Ltd",
    defectTap: "Dripping tap",
    defectTapDetail: "Sink, cold water",
    defectJoint: "Crack in the silicone joint",
    defectJointDetail: "Shower tray, left corner",
    defectFloor: "Scratch in the parquet",
    defectFloorDetail: "In front of the balcony door",
    reported: "Reported to the property management.",
    fixed: "Touched up by the floor fitter.",
    partFilter: "Carbon filter DA-60",
    partBags: "Rubbish bags 35 l",
    partDescaler: "Descaler",
    supplier: "Musterwerk shop",
    costs: [
      ["Weekly shop", "groceries", 14230, 1],
      ["Electricity October", "utilities", 8640, 3],
      ["Carbon filter", "household", 3490, 5],
      ["Dinner for two", "dining", 9600, 8],
      ["Weekly shop", "groceries", 12875, 9],
      ["Internet", "subscriptions", 5900, 12],
      ["Dishwasher repair", "repair", 21800, 15],
      ["Potting soil and fertiliser", "household", 2760, 18],
      ["Contents insurance", "insurance", 31200, 24],
    ],
    policies: {
      household: "Contents and liability insurance",
      car: "Car insurance",
    },
    recurring: { internet: "Internet", management: "Service charge" },
    appointment: "Fit the winter tyres",
    garage: "Sample Garage",
    station: "Sample filling station",
    // The books a new server starts with and the entries it writes for a fill-up have German names.
    fuel: "Fuel",
    plan: "Flat",
    page: "Handover for the stand-in",
    slug: "handover",
    pageBody: `Everything you need for the week. For questions, the contact is on the emergency sheet.

:::warning
**Before you leave:** hob off, windows shut, close the washing machine's tap.
:::

## Plants

- The monstera needs water once a week, about half a litre.
- The herbs on the balcony only when the soil is dry.

## Rubbish

Put it out in front of the house by 7 on Wednesday. Bags are under the sink.

:::secret
Wi-Fi: **Samplenet**, password: \`example-password\`
:::

## Washing machine

1. Check the lint filter at the front right.
2. Load 6 kg at most.
3. Leave the door open after washing.
`,
    books: { Wohnung: "Flat", Haushalt: "Household", Auto: "Car" } as Record<
      string,
      string
    >,
  },
} as const;

/**
 * When the tasks of the seed start, in days from today and by their position in the file, so that
 * the household looks the same whenever the demo is made: one task overdue, some due today and
 * this week, the rest later. Tasks that are not listed keep the date of the file.
 */
const START_IN_DAYS: Record<number, number> = {
  0: -25,
  1: 12,
  2: -40,
  3: -2,
  5: 0,
  6: 0,
  7: 0,
  8: 0,
  9: 0,
};

/** Which of them were done how many days ago. */
const DONE_DAYS_AGO: Record<number, number> = {
  0: 20,
  2: 34,
};

/** The fill-ups of the car: days ago, odometer, litres, price in minor units. */
const FILL_UPS = [
  [30, 41_200, 38.2, 6840],
  [16, 41_830, 41.5, 7430],
  [6, 42_410, 39.7, 7215],
] as const;

type ScanRequest = z.input<typeof saveFloorPlanScanRequestSchema>;
type ScanRoom = ScanRequest["rooms"][number];
type Opening = NonNullable<ScanRoom["geometry"]["openings"]>[number];
type Furniture = NonNullable<ScanRoom["geometry"]["objects"]>[number];

/** A room of the demo's floor plan, written down in millimetres on the plan and stored around its own middle. */
function planRoom(
  roomId: string,
  corners: [number, number][],
  openings: [Opening["kind"], number, number, number, number][],
  objects: [Furniture["kind"], number, number, number, number][],
  devices: [string, number, number][],
): ScanRoom {
  const box = boxOf(corners.map(([x, y]) => ({ x, y })));
  const cx = Math.round((box.minX + box.maxX) / 2);
  const cy = Math.round((box.minY + box.maxY) / 2);
  const floor = corners.map(([x, y]) => ({ x: x - cx, y: y - cy }));
  return {
    roomId,
    x: cx,
    y: cy,
    geometry: {
      floor,
      walls: floor.map((a, i) => {
        const b = floor[(i + 1) % floor.length];
        return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
      }),
      openings: openings.map(([kind, x1, y1, x2, y2]) => ({
        kind,
        x1: x1 - cx,
        y1: y1 - cy,
        x2: x2 - cx,
        y2: y2 - cy,
      })),
      objects: objects.map(([kind, x, y, width, depth]) => ({
        kind,
        x: x - cx,
        y: y - cy,
        width,
        depth,
      })),
      height: 2400,
    },
    assets: devices.map(([assetId, x, y]) => ({
      assetId,
      x: x - cx,
      y: y - cy,
    })),
  };
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    locale: { type: "string", default: "de" },
    out: { type: "string" },
    help: { type: "boolean", default: false },
  },
});
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
if (!values.url) fail(`--url is required\n\n${USAGE}`);
if (values.locale !== "de" && values.locale !== "en")
  fail(`--locale is de or en\n\n${USAGE}`);
const baseUrl = values.url.replace(/\/+$/, "");
const locale: Locale = values.locale;
const t = TEXTS[locale];
const setupToken = process.env.HAUSWART_SETUP_TOKEN || undefined;
const ownPassword = process.env.HAUSWART_DEMO_PASSWORD;
const password = ownPassword || DEMO_PASSWORD;

let cookie = "";
const sessionFetch = (async (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("Origin", baseUrl);
  if (cookie) headers.set("Cookie", cookie);
  const response = await fetch(input, { ...init, headers });
  const set = response.headers.getSetCookie().map((c) => c.split(";")[0]);
  if (set.length > 0) cookie = set.join("; ");
  return response;
}) as typeof fetch;

async function run() {
  const session = createApiClient(sessionFetch, baseUrl);
  const status = await session.call(endpoints.setupStatus);
  if (!status.needsSetup)
    fail("The server already has users; the demo needs an empty one.");

  const { user: first } = await session.call(endpoints.setup, {
    body: {
      username: DEMO_USERNAME,
      displayName: t.first,
      password,
      locale,
      setupToken,
    },
  });
  const { user: second } = await session.call(endpoints.usersCreate, {
    body: {
      username: "demo2",
      displayName: t.second,
      password,
      locale,
    },
  });
  const { token } = await session.call(endpoints.tokensCreate, {
    body: {
      name: "demo",
      kind: "integration",
      scopes: ["read", "write", "docs:write", "costs:write", "admin"],
    },
  });
  const api = createApiClient(fetch, baseUrl, { token });

  const seedFile = new URL(`../seed/example.${locale}.json`, import.meta.url);
  const seed = seedSchema.parse(JSON.parse(readFileSync(seedFile, "utf8")));
  const household = await api.call(endpoints.householdGet);
  const today = todayIn(household.timezone, Date.now());
  for (const [index, days] of Object.entries(START_IN_DAYS)) {
    const trigger = seed.tasks[Number(index)]?.trigger;
    if (trigger && "startDate" in trigger)
      trigger.startDate = addDays(today, days);
  }
  await importSeed(api, seed);
  const rooms = (await api.call(endpoints.roomsList, { query: { limit: 100 } }))
    .items;
  const assets = (
    await api.call(endpoints.assetsList, { query: { limit: 100 } })
  ).items;
  const tasks = (await api.call(endpoints.tasksList, { query: { limit: 100 } }))
    .items;
  const room = (index: number) => {
    const found = rooms.find((r) => r.slug === seed.rooms[index]?.key);
    if (!found) fail(`Room ${index} of the seed is missing`);
    return found;
  };
  const asset = (index: number) => {
    const found = assets.find((a) => a.slug === seed.assets[index]?.key);
    if (!found) fail(`Asset ${index} of the seed is missing`);
    return found;
  };
  const task = (index: number) => {
    const found = tasks.find((k) => k.externalRef === seed.tasks[index]?.key);
    if (!found) fail(`Task ${index} of the seed is missing`);
    return found;
  };

  for (const [index, daysAgo] of Object.entries(DONE_DAYS_AGO)) {
    await api.call(endpoints.tasksComplete, {
      params: { id: task(Number(index)).id },
      body: {
        completedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
      },
    });
  }

  const plan = await api.call(endpoints.floorPlansSaveScan, {
    body: {
      name: t.plan,
      rooms: [
        planRoom(
          room(0).id,
          [
            [0, 0],
            [3600, 0],
            [3600, 3200],
            [0, 3200],
          ],
          [
            ["window", 900, 0, 2500, 0],
            ["door", 2500, 3200, 3400, 3200],
          ],
          [
            ["refrigerator", 300, 350, 600, 650],
            ["sink", 1700, 300, 800, 600],
            ["dishwasher", 900, 300, 600, 600],
            ["stove", 3300, 1000, 600, 800],
            ["oven", 3300, 1850, 600, 700],
            ["table", 1200, 2300, 1200, 800],
          ],
          [
            [asset(1).id, 300, 350],
            [asset(2).id, 3300, 1850],
            [asset(3).id, 3300, 1000],
          ],
        ),
        planRoom(
          room(1).id,
          [
            [3750, 0],
            [6150, 0],
            [6150, 3200],
            [3750, 3200],
          ],
          [
            ["window", 4600, 0, 5300, 0],
            ["door", 4000, 3200, 4850, 3200],
          ],
          [
            ["bathtub", 5750, 900, 750, 1700],
            ["toilet", 4050, 1900, 550, 400],
            ["sink", 4050, 1000, 500, 700],
            ["washer_dryer", 5800, 2850, 600, 600],
          ],
          [[asset(0).id, 5800, 2850]],
        ),
        planRoom(
          room(4).id,
          [
            [6300, 0],
            [10300, 0],
            [10300, 3200],
            [6300, 3200],
          ],
          [
            ["window", 7400, 0, 9200, 0],
            ["door", 6500, 3200, 7350, 3200],
          ],
          [
            ["bed", 9250, 1700, 2050, 1600],
            ["storage", 6600, 1100, 600, 2000],
          ],
          [[asset(4).id, 8300, 80]],
        ),
        planRoom(
          room(2).id,
          [
            [0, 3350],
            [10300, 3350],
            [10300, 6350],
            [6150, 6350],
            [6150, 8350],
            [0, 8350],
          ],
          [
            ["door", 8800, 6350, 9700, 6350],
            ["window", 0, 4600, 0, 7000],
            ["window", 1700, 8350, 4500, 8350],
          ],
          [
            ["sofa", 2300, 7500, 2400, 950],
            ["television", 2300, 4100, 1300, 150],
            ["table", 2300, 6100, 1100, 600],
            ["table", 7600, 5400, 1800, 900],
            ["chair", 7200, 4700, 450, 450],
            ["chair", 8000, 4700, 450, 450],
          ],
          [[asset(5).id, 500, 7900]],
        ),
      ],
    },
  });

  const management = await api.call(endpoints.contactsCreate, {
    body: {
      kind: "property_mgmt",
      name: t.management,
      company: t.managementCompany,
      phone: "+41 00 000 00 00",
      email: "verwaltung@example.org",
    },
  });
  await api.call(endpoints.contactsCreate, {
    body: {
      kind: "emergency",
      name: t.plumber,
      company: t.plumberCompany,
      phone: "+41 00 000 00 01",
      emergency: true,
    },
  });

  const tap = await api.call(endpoints.defectsCreate, {
    body: {
      title: t.defectTap,
      severity: "medium",
      roomId: room(0).id,
      locationDetail: t.defectTapDetail,
      discoveredOn: addDays(today, -2),
    },
  });
  const joint = await api.call(endpoints.defectsCreate, {
    body: {
      title: t.defectJoint,
      severity: "high",
      roomId: room(1).id,
      locationDetail: t.defectJointDetail,
      discoveredOn: addDays(today, -12),
      responsibleContactId: management.id,
    },
  });
  await api.call(endpoints.defectsStatus, {
    params: { id: joint.id },
    body: {
      status: "reported",
      note: t.reported,
      reportedOn: addDays(today, -10),
    },
  });
  const floor = await api.call(endpoints.defectsCreate, {
    body: {
      title: t.defectFloor,
      severity: "low",
      roomId: room(2).id,
      locationDetail: t.defectFloorDetail,
      discoveredOn: addDays(today, -40),
    },
  });
  await api.call(endpoints.defectsStatus, {
    params: { id: floor.id },
    body: { status: "fixed", note: t.fixed, fixedOn: addDays(today, -21) },
  });

  await api.call(endpoints.partsCreate, {
    body: {
      name: t.partFilter,
      supplier: t.supplier,
      unitPriceMinor: 3490,
      stockCount: 1,
      minStock: 1,
    },
  });
  await api.call(endpoints.partsCreate, {
    body: {
      name: t.partBags,
      unitPriceMinor: 1990,
      stockCount: 4,
      minStock: 5,
      reorderQty: 10,
    },
  });
  await api.call(endpoints.partsCreate, {
    body: { name: t.partDescaler, stockCount: 2, minStock: 1 },
  });

  const books = await api.call(endpoints.costBooksList, {
    query: { limit: 100 },
  });
  for (const book of books.items) {
    const name = t.books[book.name];
    if (name)
      await api.call(endpoints.costBooksUpdate, {
        params: { id: book.id },
        body: { name },
      });
  }

  const payers = [first.id, second.id];
  for (const [daysAgo, odometer, quantity, amountMinor] of FILL_UPS) {
    await api.call(endpoints.fuelLogsCreate, {
      params: { id: asset(6).id },
      body: {
        date: addDays(today, -daysAgo),
        odometer,
        quantity,
        amountMinor,
        station: t.station,
        paidByUserId: first.id,
      },
    });
  }
  if (t.fuel) {
    const fuel = await api.call(endpoints.costsList, {
      query: { category: "fuel", limit: 100 },
    });
    for (const entry of fuel.items)
      await api.call(endpoints.costsUpdate, {
        params: { id: entry.id },
        body: { title: `${t.fuel} ${t.station}` },
      });
  }
  let firstCost: string | undefined;
  for (const [index, entry] of t.costs.entries()) {
    const [title, category, amountMinor, daysAgo] = entry;
    const created = await api.call(endpoints.costsCreate, {
      body: {
        title,
        category,
        amountMinor,
        date: addDays(today, -daysAgo),
        paidByUserId: payers[index % 2],
      },
    });
    firstCost ??= created.id;
  }

  // What the cost forecast is made of: contracts, a fridge near the end of its life, an oven past it, and what the car costs.
  for (const [title, type, premiumMinor, premiumPeriod, months] of [
    [t.policies.household, "household", 38400, "annual", -34],
    [t.policies.car, "motor_full_casco", 46200, "semiannual", -21],
  ] as const)
    await api.call(endpoints.insurancePoliciesCreate, {
      body: {
        title,
        type,
        premiumMinor,
        premiumPeriod,
        startDate: addMonths(today, months),
      },
    });
  for (const [title, category, amountMinor, interval, days] of [
    [t.recurring.internet, "subscriptions", 5900, 1, 18],
    [t.recurring.management, "utilities", 93000, 3, 40],
  ] as const)
    await api.call(endpoints.costRecurrencesCreate, {
      body: {
        title,
        category,
        amountMinor,
        frequency: "monthly",
        interval,
        startDate: addDays(today, days),
      },
    });
  for (const [index, months, replacementCostMinor] of [
    [1, -12 * 10 + 5, 145000],
    [2, -12 * 17, 180000],
  ] as const)
    await api.call(endpoints.assetsUpdate, {
      params: { id: asset(index).id },
      body: { installedDate: addMonths(today, months), replacementCostMinor },
    });
  for (const [index, expectedCostMinor] of [
    [3, 3490],
    [9, 9000],
  ] as const)
    await api.call(endpoints.tasksUpdate, {
      params: { id: task(index).id },
      body: { expectedCostMinor },
    });

  const appointmentDay = addDays(today, 3);
  const startsAt = zonedTimeToInstant(
    appointmentDay,
    "08:00",
    household.timezone,
  );
  await api.call(endpoints.appointmentsCreate, {
    body: {
      title: t.appointment,
      location: t.garage,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(startsAt + 3_600_000).toISOString(),
      assetId: asset(6).id,
    },
  });

  await api.call(endpoints.pagesCreate, {
    body: { title: t.page, slug: t.slug, section: "rules", bodyMd: t.pageBody },
  });

  const result = {
    url: baseUrl,
    locale,
    username: DEMO_USERNAME,
    // A password of one's own is never printed.
    ...(ownPassword ? {} : { password: DEMO_PASSWORD }),
    // Addresses as the web app has them; the mobile apps open the same ones.
    links: {
      home: "/",
      tasks: "/tasks",
      task: `/tasks/${task(3).id}`,
      costs: "/costs",
      cost: `/costs/${firstCost}`,
      forecast: "/costs/forecast",
      inventory: "/inventory",
      asset: `/assets/${asset(0).id}`,
      vehicle: `/assets/${asset(6).id}`,
      plants: "/plants",
      floorPlan: "/rooms/plan",
      floorPlanRoom: `/rooms/plan?room=${plan.rooms.find((r) => r.roomId === room(0).id)?.id}`,
      defects: "/defects",
      defect: `/defects/${tap.id}`,
      parts: "/parts",
      contacts: "/contacts",
      page: `/docs/${t.slug}`,
      appointments: "/appointments",
    },
  };
  const json = `${JSON.stringify(result, null, 2)}\n`;
  if (values.out) writeFileSync(values.out, json);
  console.log(json);
}

try {
  await run();
} catch (err) {
  if (err instanceof ApiError)
    fail(`The server refused a request: ${err.status} ${err.code}`);
  throw err;
}
