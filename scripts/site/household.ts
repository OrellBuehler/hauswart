import { createApiClient, type ApiClient } from "../../src/lib/api/client.ts";
import { endpoints } from "../../src/lib/api/registry.ts";
import { addDays, addMonths, todayIn } from "../../src/lib/dates.ts";
import { guessParts } from "../../src/lib/garage/model-parts.ts";
import { service } from "../../src/lib/vehicles/templates.ts";
import { carModel } from "./car.ts";

export type Locale = "de" | "en";

/** What `scripts/demo.ts --out` writes. */
export interface Demo {
  url: string;
  locale: Locale;
  username: string;
  password: string;
  links: Record<string, string>;
}

const TEXTS = {
  de: {
    assistant: "Assistent",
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
    hints: [
      [
        "rule",
        "Tür nach dem Waschen offen lassen",
        "So trocknet die Dichtung.",
      ],
      [
        "tip",
        "Einmal im Monat mit 60 °C leer waschen",
        "Hält die Trommel sauber.",
      ],
      ["warning", "Wasserhahn zudrehen, wenn niemand da ist", ""],
    ],
    comment: "Der Plattenleger kommt am Dienstag um 9 Uhr, ich bin zu Hause.",
    mail: "Die Verwaltung hat den Eingang bestätigt und schickt einen Plattenleger.",
    groceries: "Wochenmarkt",
    rename: "Kehricht und Karton rausstellen",
    storage: "Keller, Regal links",
  },
  en: {
    assistant: "Assistant",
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
    hints: [
      ["rule", "Leave the door open after washing", "It lets the seal dry."],
      ["tip", "Run it empty at 60 °C once a month", "Keeps the drum clean."],
      ["warning", "Close the tap when nobody is home", ""],
    ],
    comment: "The tiler comes on Tuesday at 9, I will be at home.",
    mail: "The management confirmed the report and will send a tiler.",
    groceries: "Farmers' market",
    rename: "Put out the rubbish and cardboard",
    storage: "Cellar, shelf on the left",
  },
} as const;

async function signIn(demo: Demo, username: string): Promise<ApiClient> {
  let cookie = "";
  const sessionFetch = (async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Origin", demo.url);
    if (cookie) headers.set("Cookie", cookie);
    const response = await fetch(input, { ...init, headers });
    const set = response.headers.getSetCookie().map((c) => c.split(";")[0]);
    if (set.length > 0) cookie = set.join("; ");
    return response;
  }) as typeof fetch;
  const client = createApiClient(sessionFetch, demo.url);
  await client.call(endpoints.authLogin, {
    body: { username, password: demo.password },
  });
  return client;
}

/**
 * Adds to the demo household what only the website shows: a handover page, care hints, a part to order, the car with
 * its tires and a 3D model, and changes by the second person and an assistant. Returns more addresses to capture.
 */
export async function dressHousehold(
  demo: Demo,
): Promise<Record<string, string>> {
  const t = TEXTS[demo.locale];
  const anna = await signIn(demo, demo.username);
  const ben = await signIn(demo, `${demo.username}2`);
  const { token } = await anna.call(endpoints.tokensCreate, {
    body: {
      name: t.assistant,
      kind: "mcp",
      scopes: ["read", "write", "docs:write", "costs:write"],
    },
  });
  const assistant = createApiClient(fetch, demo.url, { token });

  const household = await anna.call(endpoints.householdGet);
  const { user } = await ben.call(endpoints.authMe);
  const today = todayIn(household.timezone, Date.now());
  const all = { query: { limit: 100 } } as const;
  const [assets, tasks, parts, defects, policies] = await Promise.all([
    anna.call(endpoints.assetsList, all),
    anna.call(endpoints.tasksList, all),
    anna.call(endpoints.partsList, all),
    anna.call(endpoints.defectsList, all),
    anna.call(endpoints.insurancePoliciesList, all),
  ]);
  const idIn = (link: string) => link.split("/").pop()!;
  const washer = idIn(demo.links.asset);
  const car = idIn(demo.links.vehicle);
  const filterTask = idIn(demo.links.task);
  const hood = tasks.items.find((task) => task.id === filterTask)?.assetId;
  const monstera = tasks.items.find(
    (task) =>
      assets.items.find((asset) => asset.id === task.assetId)?.kind === "plant",
  );
  const filter = parts.items.find((part) => part.stockCount === 1);
  const joint = defects.items.find((defect) => defect.status === "reported");
  const carPolicy = policies.items.find((policy) =>
    policy.type.startsWith("motor"),
  );
  const rubbish = tasks.items.find((task) => task.trigger.type === "calendar");
  const fridge = assets.items.find((asset) => asset.replacementCostMinor);
  if (
    !hood ||
    !monstera ||
    !filter ||
    !joint ||
    !carPolicy ||
    !rubbish ||
    !fridge
  )
    throw new Error("scripts/demo.ts no longer makes what the website shows");

  await anna.call(endpoints.pagesCreate, {
    body: { title: t.page, slug: t.slug, section: "rules", bodyMd: t.pageBody },
  });
  for (const [kind, title, bodyMd] of t.hints)
    await anna.call(endpoints.assetHintsCreate, {
      params: { id: washer },
      body: { kind, title, bodyMd, pinned: kind !== "tip" },
    });
  await anna.call(endpoints.assetsUpdate, {
    params: { id: washer },
    body: { serialNumber: "WM1000-000000", barcode: "2000000000015" },
  });
  await anna.call(endpoints.assetsUpdate, {
    params: { id: hood },
    body: {
      purchaseDate: addMonths(today, -23),
      warrantyUntil: addDays(today, 41),
    },
  });
  await anna.call(endpoints.assetsUpdate, {
    params: { id: fridge.id },
    body: { warrantyUntil: addMonths(today, -14) },
  });

  await anna.call(endpoints.assetPartsLink, {
    params: { id: hood },
    body: { partId: filter.id },
  });
  await anna.call(endpoints.taskPartsLink, {
    params: { id: filterTask },
    body: { partId: filter.id, qty: 1 },
  });
  await anna.call(endpoints.partsStock, {
    params: { id: filter.id },
    body: { delta: -1, reason: "used" },
  });

  const winter = await anna.call(endpoints.tireSetsCreate, {
    params: { id: car },
    body: { season: "winter", treadDepthMm: 6.5, size: "205/55 R16 91H" },
  });
  await anna.call(endpoints.tireSetsMount, {
    params: { id: car, setId: winter.id },
    body: {},
  });
  await anna.call(endpoints.tireSetsCreate, {
    params: { id: car },
    body: {
      season: "summer",
      treadDepthMm: 5,
      size: "205/55 R16 91V",
      storageLocation: t.storage,
    },
  });
  await anna.call(endpoints.tasksCreate, {
    body: service({ assetId: car, today, locale: demo.locale }).task,
  });
  await anna.call(endpoints.insurancePoliciesUpdate, {
    params: { id: carPolicy.id },
    body: { assetIds: [car] },
  });
  const model = await anna.call(endpoints.vehicleModelPut, {
    params: { id: car },
    body: { file: new File([carModel() as BlobPart], "car.glb") },
  });
  await anna.call(endpoints.vehicleModelPatch, {
    params: { id: car },
    body: { parts: guessParts(model.nodes) },
  });

  await anna.call(endpoints.defectsAddEvent, {
    params: { id: joint.id },
    body: { type: "correspondence", bodyMd: t.mail },
  });
  await ben.call(endpoints.commentsCreate, {
    body: { entityType: "defect", entityId: joint.id, bodyMd: t.comment },
  });
  await assistant.call(endpoints.costsCreate, {
    body: {
      title: t.groceries,
      category: "groceries",
      amountMinor: 4680,
      date: today,
      paidByUserId: user.id,
    },
  });
  await ben.call(endpoints.tasksUpdate, {
    params: { id: rubbish.id },
    body: { title: t.rename },
  });
  await anna.call(endpoints.notificationsReadAll);

  return {
    rhythm: `/tasks/${monstera.id}/edit`,
    garage: `/garage/${car}?part=tires`,
    page: `/docs/${t.slug}`,
    joint: `/defects/${joint.id}`,
  };
}
