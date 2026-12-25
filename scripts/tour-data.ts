import { readFileSync, writeFileSync } from "node:fs";
import { createApiClient } from "../src/lib/api/client.ts";
import { endpoints as e } from "../src/lib/api/registry.ts";
import { addDays, todayIn } from "../src/lib/dates.ts";

const file = process.argv[2]!;
const demo = JSON.parse(readFileSync(file, "utf8"));
let cookie = "";
const f: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("Origin", demo.url);
  if (cookie) headers.set("Cookie", cookie);
  const r = await fetch(input, { ...init, headers });
  const set = r.headers.getSetCookie().map((c) => c.split(";")[0]);
  if (set.length) cookie = set.join("; ");
  return r;
};
const api = createApiClient(f, demo.url);
await api.call(e.authLogin, {
  body: { username: demo.username, password: demo.password },
});
const h = await api.call(e.householdGet);
const today = todayIn(h.timezone, Date.now());
const d = (n: number) => addDays(today, n);
const q = { query: { limit: 100 } };
const rooms = (await api.call(e.roomsList, q)).items;
const assets = (await api.call(e.assetsList, q)).items;
const contacts = (await api.call(e.contactsList, q)).items;
const users = (await api.call(e.usersDirectory)).items;
const books = (await api.call(e.costBooksList, q)).items;
const tasks = (await api.call(e.tasksList, q)).items;
const defects = (await api.call(e.defectsList, q)).items;
const a = (slug: string) => assets.find((x) => x.slug === slug)!;
const car = a("familienauto");
const washer = a("waschmaschine");
const step = async (name: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    console.error(name, (err as Error).message, JSON.stringify((err as { details?: unknown }).details ?? ""));
  }
};
const insurer = await api.call(e.contactsCreate, {
  body: { kind: "other", name: "Muster Versicherung", company: "Muster Versicherungen AG", phone: "+41 00 000 00 02" },
});
await step("contacts", async () => {
  for (const [kind, name, company] of [
    ["installer", "Malerei Beispiel", "Beispiel Malerei GmbH"],
    ["manufacturer_support", "Musterwerk Service", "Musterwerk AG"],
    ["neighbor", "Familie Beispiel", null],
  ] as const)
    await api.call(e.contactsCreate, { body: { kind: kind as never, name, ...(company ? { company } : {}), phone: "+41 00 000 00 03" } });
});
let policy: { id: string } | undefined;
await step("policy", async () => {
  policy = await api.call(e.insurancePoliciesCreate, {
    body: { title: "Hausrat und Privathaftpflicht", type: "household", insurerContactId: insurer.id, policyNumber: "EX-0000-0001", premiumMinor: 31200, startDate: "2025-01-01", endDate: d(120), cancellationNoticeMonths: 3, deductibleMinor: 20000, assistancePhone: "+41 00 000 00 04", showOnEmergency: true },
  });
  await api.call(e.insurancePoliciesCreate, {
    body: { title: "Autoversicherung Vollkasko", type: "motor_full_casco", insurerContactId: insurer.id, premiumMinor: 84000, startDate: "2025-01-01", endDate: d(300), cancellationNoticeMonths: 1, assetIds: [car.id] },
  });
});
await step("budgets", async () => {
  await api.call(e.costBudgetsCreate, { body: { category: "groceries", period: "month", amountMinor: 60000 } as never });
  await api.call(e.costBudgetsCreate, { body: { category: "dining", period: "month", amountMinor: 10000 } as never });
  await api.call(e.costBudgetsCreate, { body: { bookId: books[2]!.id, period: "year", amountMinor: 300000 } as never });
});
let rec: { id: string } | undefined;
await step("recurring", async () => {
  rec = await api.call(e.costRecurrencesCreate, { body: { title: "Internet und TV", amountMinor: 5900, category: "subscriptions", frequency: "monthly", startDate: d(-60), paidByUserId: users[0]!.id } });
  await api.call(e.costRecurrencesCreate, { body: { title: "Garagenplatz", amountMinor: 14000, category: "household", frequency: "monthly", startDate: d(5), paidByUserId: users[1]!.id } as never });
});
await step("pages", async () => {
  await api.call(e.pagesCreate, { body: { title: "Boiler entkalken", slug: "boiler", section: "howto", pinned: true, bodyMd: "## Vorbereitung\n\n- Strom am Sicherungskasten **aus**\n- Wasserhahn zudrehen\n\n## Ablauf\n\n1. Deckel abschrauben\n2. Entkalker einfüllen\n3. 30 Minuten warten\n\n| Mittel | Menge |\n| --- | --- |\n| Entkalker | 250 ml |\n| Wasser | 1 l |" } });
  await api.call(e.pagesCreate, { body: { title: "Wasser abstellen", section: "emergency", pinned: true, bodyMd: "Der Haupthahn ist im Keller links neben der Tür. Im Uhrzeigersinn zudrehen." } });
  await api.call(e.pagesCreate, { body: { title: "Hausordnung", section: "rules", bodyMd: "Waschtag: Mittwoch. Nachtruhe ab 22 Uhr." } });
});
await step("tires", async () => {
  const w = await api.call(e.tireSetsCreate, { params: { id: car.id }, body: { season: "winter", brand: "Muster", model: "Snow 1", size: "205/55 R16 91H", dot: "3823", treadDepthMm: 6.5 } });
  await api.call(e.tireSetsCreate, { params: { id: car.id }, body: { season: "summer", brand: "Muster", model: "Sun 2", size: "205/55 R16 91V", dot: "1422", treadDepthMm: 4.2, storageLocation: "Garage Muster" } });
  await api.call(e.tireSetsMount, { params: { id: car.id, setId: w.id }, body: { date: d(-45) } } as never);
});
await step("log", async () => {
  await api.call(e.assetServiceLogCreate, { params: { id: washer.id }, body: { date: d(-90), kind: "repair", title: "Pumpe ersetzt", costMinor: 18000 } } as never);
  await api.call(e.assetServiceLogCreate, { params: { id: car.id }, body: { date: d(-200), title: "Service 40'000 km", costMinor: 62000, odometer: 40000 } } as never);
});
await step("notes", async () => {
  await api.call(e.assetNotesCreate, { params: { id: washer.id }, body: { body: "Klopft beim Schleudern ab 1200 Touren" } } as never);
});
await step("hints", async () => {
  await api.call(e.assetHintsCreate, { params: { id: washer.id }, body: { title: "Nach dem Waschen Tür offen lassen", kind: "tip", pinned: true } } as never);
});
await step("comments", async () => {
  await api.call(e.commentsCreate, { body: { entityType: "defect", entityId: defects[0]!.id, bodyMd: "Tropft jetzt auch bei **geschlossenem** Hahn." } });
});
await step("appointments", async () => {
  await api.call(e.appointmentsCreate, { body: { title: "Kaminfeger", startsAt: new Date(Date.now() + 9 * 86_400_000).toISOString(), contactId: contacts[0]!.id } as never });
});
const png = readFileSync(new URL("../static/icons/icon-512.png", import.meta.url));
await step("photo", async () => {
  for (const [type, id] of [["asset", washer.id], ["defect", defects[0]!.id], ["task", tasks[0]!.id]] as const) {
    const form = new FormData();
    form.set("ownerType", type);
    form.set("ownerId", id);
    form.set("file", new File([png], "foto.png", { type: "image/png" }));
    const r = await f(`${demo.url}/api/v1/attachments`, { method: "POST", body: form });
    if (!r.ok) throw new Error(await r.text());
  }
});
await step("receipt", async () => {
  const form = new FormData();
  form.set("kind", "receipt");
  form.set("file", new File([png], "beleg.png", { type: "image/png" }));
  form.set("note", "Baumarkt, Dübel und Schrauben");
  const r = await f(`${demo.url}/api/v1/ai-tasks`, { method: "POST", body: form });
  if (!r.ok) throw new Error(await r.text());
});
const parts = (await api.call(e.partsList, q)).items;
Object.assign(demo.links, {
  part: `/parts/${parts[0]!.id}`,
  car: `/garage/${car.id}`,
  car_tires: `/garage/${car.id}?part=tires`,
  car_energy: `/garage/${car.id}?part=energy`,
  car_papers: `/garage/${car.id}?part=papers`,
  policy: policy ? `/insurance/${policy.id}` : "/insurance",
  recurring_one: rec ? `/costs/recurring/${rec.id}` : "/costs/recurring",
  doc: "/docs/boiler",
  contact: `/contacts/${contacts[0]!.id}`,
  room: `/rooms/${rooms[0]!.id}`,
  book: books[0]!.id,
  garage: "/garage", rooms: "/rooms", docs: "/docs", insurance: "/insurance", warranties: "/warranties",
  emergency: "/emergency", notifications: "/notifications", search: "/search", settings: "/settings",
  budgets: "/costs/budgets", receipts: "/costs/receipts",
});
writeFileSync(file, JSON.stringify(demo, null, 2));
console.log("ok");
