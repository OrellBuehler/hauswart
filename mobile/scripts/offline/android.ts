import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { endpoints } from "../../../src/lib/api/registry.ts";
import {
  clearData,
  contains,
  crashes,
  fill,
  find,
  flightMode,
  forceStop,
  forgetCrashes,
  isVisible,
  keepEvidence,
  key,
  killInBackground,
  label,
  pushPicture,
  screen,
  scroll,
  see,
  shell,
  sleep,
  start,
  startsWith,
  tap,
  tapLast,
  tapNth,
  until,
  type Match,
} from "./device.ts";
import { startServer, type Seen } from "./server.ts";

// Offline check of the Android app: a debug build on a running emulator against the built server
// with the demo household. The connection is cut with flight mode or by the proxy in server.ts, the
// app is used through its real screens, and the server is asked what arrived.
//
// Usage: bun mobile/scripts/offline/android.ts <output dir> [group]   (needs `bun run build` and
// the installed debug app; without a group every scenario runs)

/** The groups run at the same time in CI, each on an emulator of its own. */
const GROUPS = ["screens", "entries", "faults", "account"] as const;
type Group = (typeof GROUPS)[number];

const [OUT, group] = process.argv.slice(2);
if (!OUT || (group && !GROUPS.some((known) => known === group))) {
  console.error(
    `Usage: bun mobile/scripts/offline/android.ts <output dir> [${GROUPS.join("|")}]`,
  );
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const ROOT = join(import.meta.dirname, "../../..");
const mobileMessages = join(ROOT, "mobile/messages/en");
const messages: Record<string, string> = Object.assign(
  {},
  ...[
    join(ROOT, "messages/en.json"),
    ...readdirSync(mobileMessages).map((file) => join(mobileMessages, file)),
  ].map((file) => JSON.parse(readFileSync(file, "utf8"))),
);

function tr(name: string, params: Record<string, string> = {}): string {
  const message = messages[name];
  if (message === undefined) throw new Error(`No message ${name}`);
  return message.replace(
    /\{(\w+)\}/g,
    (whole, param) => params[param] ?? whole,
  );
}
/** The message up to its first parameter. */
const opening = (name: string) => tr(name).split("{")[0];

const OFFLINE = startsWith(opening("m_offline_hint"));
const WAITING: Match = (node) =>
  [tr("m_outbox_waiting"), tr("m_outbox_pending_unreachable")].includes(
    node.text,
  );
const NOTHING_WAITS = label(tr("m_outbox_empty"));

const server = await startServer(join(OUT, "server.log"));
const { api, links } = server;
const PAGE = { limit: 100 } as const;
const idOf = (link: string) => link.split("/").at(-1) ?? "";

const assert = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message);
};
const equal = (what: string, actual: unknown, expected: unknown) =>
  assert(actual === expected, `${what}: ${actual} instead of ${expected}`);

// ---- the app -----------------------------------------------------------------------------------

/** Starts the app anew (its process was ended) on an address of the web app. */
async function open(link: string) {
  await forceStop();
  await start({ ...server.signIn, screenshot_link: link });
}

async function openOutbox() {
  await forceStop();
  await start({ ...server.signIn, link_kind: "outbox" });
}

async function signInAndCopy() {
  await clearData();
  await open("/settings");
  await until(
    "the copy of the household to be complete",
    async () => {
      if (await isVisible(startsWith(opening("m_replica_current"))))
        return true;
      if (await isVisible(startsWith(opening("m_replica_incomplete"))))
        throw new Error("The copy of the household is not complete");
      return false;
    },
    420,
    2000,
  );
}

const outboxEmpties = (seconds = 150) =>
  see("an empty outbox", NOTHING_WAITS, seconds);

const close = () => tap("Close", label(tr("common_close")));

async function quickCost(amount: string) {
  await open("/costs");
  await tap("the button for a new cost", label(tr("cost_new")), 30);
  await fill("the amount", label(tr("cost_amount")), amount);
  await tap("the category", label(tr("cost_category_groceries")));
  await tap("Book", startsWith(opening("quick_save_amount")));
}

async function comment(taskId: string, text: string) {
  await open(`/tasks/${taskId}`);
  await fill("the comment", label(tr("comments_composer_label")), text);
  await tap("Send", label(tr("comments_send")));
}

const isPicture: Match = (node) =>
  node.id.endsWith("icon_thumbnail") || /^(Photo|Image) taken/.test(node.desc);

async function photoFromLibrary(position: number) {
  await tap("Add photo", label(tr("m_defect_photos_add")));
  await tap("the photo library", label(tr("m_attach_from_library")));
  await see("the pictures of the device", isPicture, 40);
  await tapNth("picture", isPicture, position);
  await until(`photo ${position + 1} to be in the form`, async () => {
    const nodes = await screen();
    const confirm = nodes.find((node) =>
      /^(Add|Done)( \(\d+\))?$/.test(node.text),
    );
    if (confirm) await tap("the picker's button", label(confirm.text));
    else if (nodes.some(label(tr("defect_new")))) {
      const taken = nodes.filter(label(tr("m_defect_photos_remove")));
      if (taken.length > position) return true;
      await scroll();
    }
    return false;
  });
}

async function newDefect(title: string, photos: number) {
  await open("/defects");
  await tap("the new defect button", label(tr("defect_new")), 30);
  await fill("the title", label(tr("defect_title")), title);
  for (let i = 0; i < photos; i++) await photoFromLibrary(i);
}

const save = () => tap("Save", label(tr("common_save")));

// ---- the server --------------------------------------------------------------------------------

const all = async <T>(call: Promise<{ items: T[] }>) => (await call).items;
const tasks = await all(api.call(endpoints.tasksList, { query: PAGE }));
const parts = await all(api.call(endpoints.partsList, { query: PAGE }));
const contacts = await all(api.call(endpoints.contactsList, { query: PAGE }));
const rooms = await all(api.call(endpoints.roomsList, { query: PAGE }));
const defects = await all(api.call(endpoints.defectsList, { query: PAGE }));
const assets = await all(api.call(endpoints.assetsList, { query: PAGE }));
const appointments = await all(
  api.call(endpoints.appointmentsList, { query: PAGE }),
);
const cost = await api.call(endpoints.costsGet, {
  params: { id: idOf(links.cost) },
});

function named<T>(items: T[], name: (item: T) => string, value: string): T {
  const found = items.find((item) => name(item) === value);
  if (!found) throw new Error(`The demo household has no "${value}"`);
  return found;
}
const task = (title: string) => named(tasks, (t) => t.title, title);
const part = named(parts, (p) => p.name, "Descaler");
const dripping = named(defects, (d) => d.title, "Dripping tap");
const joint = named(defects, (d) => d.title, "Crack in the silicone joint");
const vehicleId = idOf(links.vehicle);

const page = await api.call(endpoints.pagesCreate, {
  body: { title: "Stopcock location", bodyMd: "Behind the **left** panel." },
});
const policy = await api.call(endpoints.insurancePoliciesCreate, {
  body: {
    title: "Household contents",
    premiumMinor: 31200,
    startDate: "2026-01-01",
  },
});

const costsOf = async (amountMinor: number) =>
  (await all(api.call(endpoints.costsList, { query: PAGE }))).filter(
    (entry) => entry.amountMinor === amountMinor,
  ).length;
const defectsOf = async (title: string) =>
  (await all(api.call(endpoints.defectsList, { query: PAGE }))).filter(
    (defect) => defect.title === title,
  );
const commentsOf = async (taskId: string, text: string) =>
  (
    await all(
      api.call(endpoints.commentsList, {
        query: { ...PAGE, entityType: "task", entityId: taskId },
      }),
    )
  ).filter((entry) => entry.bodyMd === text).length;
const completionsOf = async (taskId: string) =>
  (
    await all(
      api.call(endpoints.completionsList, { query: { ...PAGE, taskId } }),
    )
  ).length;
const photosOf = async (defectId: string) =>
  (
    await all(
      api.call(endpoints.attachmentsList, {
        query: { ...PAGE, ownerType: "defect", ownerId: defectId },
      }),
    )
  ).length;
const fillUps = async () =>
  (
    await all(
      api.call(endpoints.fuelLogsList, {
        params: { id: vehicleId },
        query: PAGE,
      }),
    )
  ).length;

const sentTo = (path: string, from: number): Seen[] =>
  server.seen
    .slice(from)
    .filter((entry) => entry.method === "POST" && entry.path === path);

// ---- the scenarios -----------------------------------------------------------------------------

type Scenario = [group: Group, name: string, run: () => Promise<void>];

const scenarios: Scenario[] = [
  [
    "screens",
    "screens open from the copy after a cold start in flight mode",
    async () => {
      await flightMode(true);
      const oven = task("Clean the oven");
      const screens: [link: string, shows: string][] = [
        ["/", tr("nav_dashboard")],
        ["/tasks", oven.title],
        [`/tasks/${oven.id}`, oven.title],
        ["/defects", dripping.title],
        [`/defects/${joint.id}`, joint.title],
        ["/inventory", assets[0].name],
        [links.asset, assets.find((a) => links.asset.endsWith(a.id))!.name],
        ["/garage", assets.find((a) => a.id === vehicleId)!.name],
        [`/garage/${vehicleId}?part=energy`, tr("fuel_card_title")],
        [`/garage/${vehicleId}?part=tires`, tr("nav_back")],
        ["/rooms", rooms[0].name],
        [`/rooms/${rooms[0].id}`, rooms[0].name],
        ["/parts", part.name],
        [`/parts/${part.id}`, part.name],
        ["/contacts", contacts[0].name],
        [`/contacts/${contacts[0].id}`, contacts[0].name],
        ["/appointments", appointments[0].title],
        [`/appointments/${appointments[0].id}`, appointments[0].title],
        ["/costs", cost.title],
        [links.cost, cost.title],
        ["/docs", page.title],
        [`/docs/${page.slug}`, page.title],
        ["/insurance", policy.title],
        [`/insurance/${policy.id}`, policy.title],
        ["/emergency", tr("nav_back")],
        ["/warranties", tr("nav_back")],
        ["/notifications", tr("nav_back")],
      ];
      const missing: string[] = [];
      for (const [link, shows] of screens) {
        try {
          await open(link);
          await see(`the offline line on ${link}`, OFFLINE, 25);
          await find(`"${shows}" on ${link}`, contains(shows));
        } catch (err) {
          missing.push(`${link}: ${err instanceof Error ? err.message : err}`);
          await keepEvidence(OUT, `screen-${link.replace(/\W+/g, "-")}`);
        }
      }
      assert(missing.length === 0, missing.join("\n"));
    },
  ],
  [
    "entries",
    "what is entered in flight mode survives a kill and is sent once",
    async () => {
      const oven = task("Clean the oven");
      const rubbish = task("Put out the rubbish");
      const fridge = task("Clean and defrost the fridge");
      const kitchen = task("Clean the kitchen");
      const before = {
        oven: await completionsOf(oven.id),
        rubbish: await completionsOf(rubbish.id),
        fillUps: await fillUps(),
        stock: part.stockCount,
      };
      await flightMode(true);

      await open(`/tasks/${oven.id}`);
      await tap("Done", label(tr("task_complete")), 30);
      await find("the completion waiting", WAITING);

      await open(`/tasks/${rubbish.id}`);
      await tap("the task menu", label(tr("task_more_actions")), 30);
      await tap("Skip", label(tr("task_skip")));
      await see("the skip dialog", label(tr("task_skip_dialog_title")));
      await tap("Skip", label(tr("task_skip")));
      await find("the skip waiting", WAITING);

      await open(`/tasks/${fridge.id}`);
      await tap("the task menu", label(tr("task_more_actions")), 30);
      await tap("Snooze", label(tr("task_snooze")));
      await tap("Tomorrow", label(tr("snooze_tomorrow")));
      await tap("Snooze", label(tr("task_snooze_submit")));
      await find("the snooze waiting", WAITING);

      await quickCost("12.31");
      await see("the kept entry", label(tr("m_outbox_queued_cost")));
      await close();
      await see("the entry in the list", contains("12.31"));

      await newDefect("Loose skirting board", 2);
      await save();
      await see("the kept defect", label(tr("m_outbox_queued_change")));
      await close();

      await open(`/defects/${dripping.id}`);
      await tap("Mark as reported", label(tr("defect_action_reported")), 30);
      await see("the status dialog", label(tr("common_cancel")));
      await tapLast("Mark as reported", label(tr("defect_action_reported")));
      await see("the kept status", label(tr("m_outbox_queued_change")));
      await close();
      await find("the status waiting", WAITING);

      await comment(kitchen.id, "Written in flight mode");
      await find("the comment waiting", WAITING);

      await open(`/parts/${part.id}`);
      await tap("1 used", label(tr("part_quick_used")), 30);
      await find("the stock change waiting", WAITING);

      await open(`/garage/${vehicleId}?part=energy`);
      await tap("the fill-up button", label(tr("fuel_add")), 30);
      await fill("the amount", startsWith(opening("fuel_amount")), "61.5");
      await fill("the quantity", startsWith(opening("fuel_quantity")), "35.5");
      await fill(
        "the odometer",
        startsWith(opening("vehicle_odometer_value")),
        "43010",
      );
      await tap("Save", label(tr("fuel_save")));
      await find("the fill-up waiting", WAITING);

      await openOutbox();
      for (const line of [
        tr("m_outbox_label_task_complete", { title: oven.title }),
        tr("m_outbox_label_task_skip", { title: rubbish.title }),
        tr("m_outbox_label_task_snooze", { title: fridge.title }),
        "12.31",
        tr("m_outbox_label_defect_new", { title: "Loose skirting board" }),
        `Defect ${dripping.title}`,
        "Written in flight mode",
        `Stock: ${part.name}`,
        "35.5",
      ])
        await find(`"${line}" in the outbox`, contains(line));

      await flightMode(false);
      await outboxEmpties();
      await sleep(5000);

      equal("completions", await completionsOf(oven.id), before.oven + 1);
      equal("skips", await completionsOf(rubbish.id), before.rubbish + 1);
      const snoozed = await api.call(endpoints.tasksGet, {
        params: { id: fridge.id },
      });
      assert(
        JSON.stringify(snoozed).includes('"snoozedUntil":"'),
        "the fridge is not snoozed",
      );
      equal("cost entries", await costsOf(1231), 1);
      const made = await defectsOf("Loose skirting board");
      equal("defects", made.length, 1);
      equal("photos", await photosOf(made[0].id), 2);
      const reported = await api.call(endpoints.defectsGet, {
        params: { id: dripping.id },
      });
      equal("the defect's status", reported.status, "reported");
      equal(
        "comments",
        await commentsOf(kitchen.id, "Written in flight mode"),
        1,
      );
      const stock = await api.call(endpoints.partsGet, {
        params: { id: part.id },
      });
      equal("the stock", stock.stockCount, before.stock - 1);
      equal("fill-ups", await fillUps(), before.fillUps + 1);
    },
  ],
  [
    "entries",
    "what waits is sent while the app is closed",
    async () => {
      await flightMode(true);
      await quickCost("12.32");
      await see("the kept entry", label(tr("m_outbox_queued_cost")));
      await key("HOME");
      await sleep(3000);
      await killInBackground();
      await flightMode(false);
      await until(
        "the entry to arrive without the app being opened",
        async () => (await costsOf(1232)) > 0,
        300,
        3000,
      );
      await openOutbox();
      await outboxEmpties();
      equal("cost entries", await costsOf(1232), 1);
    },
  ],
  [
    "faults",
    "a lost answer does not book twice",
    async () => {
      const from = server.seen.length;
      server.setRule(({ method, path }) =>
        method === "POST" && path === "/api/v1/costs"
          ? "lose-answer"
          : undefined,
      );
      await quickCost("12.33");
      await see("the kept entry", label(tr("m_outbox_queued_cost")), 90);
      equal("cost entries before the retry", await costsOf(1233), 1);
      await openOutbox();
      server.setRule(() => undefined);
      await outboxEmpties();
      equal("cost entries", await costsOf(1233), 1);
      const sent = sentTo("/api/v1/costs", from);
      assert(sent.length > 1, "the entry was never sent again");
    },
  ],
  [
    "faults",
    "a kill in the middle of sending does not book twice",
    async () => {
      server.setRule(({ method, path }) =>
        method === "POST" && path === "/api/v1/costs"
          ? "hold-answer"
          : undefined,
      );
      await quickCost("12.34");
      await until("the server to book the entry", async () => {
        return (await costsOf(1234)) > 0;
      });
      await forceStop();
      server.setRule(() => undefined);
      await openOutbox();
      await outboxEmpties();
      equal("cost entries", await costsOf(1234), 1);
    },
  ],
  [
    "faults",
    "a kill between a new defect and its photos makes no second defect",
    async () => {
      server.setRule(({ method, path }) =>
        method === "POST" && path === "/api/v1/attachments"
          ? "drop"
          : undefined,
      );
      await newDefect("Broken door handle", 2);
      await save();
      await until("the server to have the defect", async () => {
        return (await defectsOf("Broken door handle")).length > 0;
      });
      await sleep(2000);
      await forceStop();
      const [first] = await defectsOf("Broken door handle");
      equal("photos before the retry", await photosOf(first.id), 0);
      server.setRule(() => undefined);
      await openOutbox();
      await outboxEmpties();
      const made = await defectsOf("Broken door handle");
      equal("defects", made.length, 1);
      equal("photos", await photosOf(made[0].id), 2);
    },
  ],
  [
    "faults",
    "a login page or a broken proxy in between refuses nothing",
    async () => {
      const page = (status: number) => ({
        status,
        type: "text/html",
        body: "<html><body>Sign in to the guest network</body></html>",
      });
      const amounts = [
        [200, "12.35", 1235],
        [401, "12.36", 1236],
        [502, "12.37", 1237],
      ] as const;
      for (const [status, amount] of amounts) {
        server.setRule(() => page(status));
        await quickCost(amount);
        await see(
          `the entry kept behind a ${status} page`,
          label(tr("m_outbox_queued_cost")),
          60,
        );
      }
      await openOutbox();
      for (const [, amount] of amounts)
        await find(`${amount} still waiting`, contains(amount));
      assert(
        !(await isVisible(startsWith(opening("m_outbox_rejected")))),
        "an entry was marked as refused",
      );
      server.setRule(() => undefined);
      await outboxEmpties();
      for (const [, , minor] of amounts)
        equal(`cost entries of ${minor}`, await costsOf(minor), 1);
    },
  ],
  [
    "account",
    "a refused change stays with its reason and holds up nothing",
    async () => {
      const bathroom = task("Clean the bathroom");
      await flightMode(true);
      await open(`/defects/${joint.id}`);
      await tap("Set in progress", label(tr("defect_action_in_progress")), 30);
      await see("the status dialog", label(tr("common_cancel")));
      await tapLast("Set in progress", label(tr("defect_action_in_progress")));
      await see("the kept status", label(tr("m_outbox_queued_change")));
      await comment(bathroom.id, "After the refused change");
      await find("the comment waiting", WAITING);
      await api.call(endpoints.defectsStatus, {
        params: { id: joint.id },
        body: { status: "in_progress" },
      });
      await flightMode(false);
      await until(
        "the comment behind the refused change to arrive",
        async () =>
          (await commentsOf(bathroom.id, "After the refused change")) > 0,
        120,
        2000,
      );
      await open(`/defects/${joint.id}`);
      await find(
        "the reason on the defect",
        startsWith(opening("m_outbox_task_refused_reason")),
      );
      await openOutbox();
      await tap("the entry's menu", label(tr("m_outbox_actions")), 30);
      await tap("Discard", label(tr("m_outbox_discard")));
      await see("the question", label(tr("m_outbox_discard_title")));
      await tap("Discard", label(tr("m_outbox_discard")));
      await outboxEmpties(30);
      equal(
        "comments",
        await commentsOf(bathroom.id, "After the refused change"),
        1,
      );
    },
  ],
  [
    "account",
    "a camera photo survives the end of the process",
    async () => {
      const resolved = await shell([
        "cmd",
        "package",
        "resolve-activity",
        "--brief",
        "-a",
        "android.media.action.IMAGE_CAPTURE",
      ]);
      const camera = resolved.trim().split("\n").at(-1)?.split("/")[0] ?? "";
      assert(camera.includes("."), `No camera app: ${resolved}`);
      for (const permission of [
        "CAMERA",
        "RECORD_AUDIO",
        "ACCESS_FINE_LOCATION",
        "ACCESS_COARSE_LOCATION",
      ])
        await shell(
          ["pm", "grant", camera, `android.permission.${permission}`],
          { ok: false },
        );
      await flightMode(true);
      await newDefect("Cracked window pane", 0);
      await tap("Add photo", label(tr("m_defect_photos_add")));
      await tap("Take photo", label(tr("attach_take_photo")));
      await until("the camera to come forward", async () =>
        (await shell(["dumpsys", "activity", "activities"]))
          .split("\n")
          .some(
            (line) => line.includes("ResumedActivity") && line.includes(camera),
          ),
      );
      await sleep(4000);
      await killInBackground();
      const done = label("Done");
      await until(
        "the camera's picture",
        async () => {
          if (await isVisible(done)) return true;
          const shutter = label("Shutter");
          if (await isVisible(shutter)) await tap("the shutter", shutter);
          else await key("CAMERA");
          await sleep(3000);
          return isVisible(done);
        },
        90,
        2000,
      );
      await tap("the camera's Done", done);
      await see(
        "the form after the process was ended",
        label(tr("defect_new")),
        40,
      );
      await find("the title as typed", label("Cracked window pane"));
      await find("the photo", label(tr("m_defect_photos_remove")));
      await save();
      await see("the kept defect", label(tr("m_outbox_queued_change")));
      await flightMode(false);
      await openOutbox();
      await outboxEmpties();
      const made = await defectsOf("Cracked window pane");
      equal("defects", made.length, 1);
      equal("photos", await photosOf(made[0].id), 1);
    },
  ],
  [
    "account",
    "entries outlive a session that ended and are sent after signing in again",
    async () => {
      await flightMode(true);
      await quickCost("12.38");
      await see("the kept entry", label(tr("m_outbox_queued_cost")));
      await server.endAppSessions();
      await flightMode(false);
      await see("the sign-in", label(tr("auth_password")), 120);
      equal("cost entries while signed out", await costsOf(1238), 0);
      await openOutbox();
      await until(
        "the entry to arrive",
        async () => (await costsOf(1238)) > 0,
        120,
        2000,
      );
      await sleep(5000);
      equal("cost entries", await costsOf(1238), 1);
    },
  ],
  [
    "account",
    "signing out asks before it discards what waits",
    async () => {
      await flightMode(true);
      await quickCost("12.39");
      await see("the kept entry", label(tr("m_outbox_queued_cost")));
      const signOut = async () => {
        await open("/settings");
        await tap("Sign out", label(tr("auth_logout")), 30);
        await see("the question", label(tr("m_settings_signout_title")));
        await tap("Sign out", label(tr("auth_logout")));
        await see(
          "the warning about the waiting entry",
          startsWith("1 entry is not sent yet"),
          60,
        );
      };
      await signOut();
      await tap("Cancel", label(tr("common_cancel")));
      await openOutbox();
      await find("the entry after cancelling", contains("12.39"));
      await signOut();
      await tap(
        "Sign out and discard",
        label(tr("m_settings_signout_discard")),
      );
      await see("the sign-in", label(tr("auth_password")), 60);
      await flightMode(false);
      await openOutbox();
      await outboxEmpties(60);
      equal("cost entries", await costsOf(1239), 0);
    },
  ],
];

// ---- the run -----------------------------------------------------------------------------------

const results: { name: string; error: string; seconds: number }[] = [];

async function attempt(name: string, run: () => Promise<void>) {
  const began = Date.now();
  let error = "";
  console.log(`\n▶ ${name}`);
  try {
    await run();
    const crash = await crashes();
    if (crash)
      throw new Error(`The app crashed or froze:\n${crash.slice(0, 3000)}`);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    await keepEvidence(OUT, name.replace(/\W+/g, "-"));
    await forgetCrashes();
  }
  const seconds = Math.round((Date.now() - began) / 1000);
  results.push({ name, error, seconds });
  console.log(error ? `✗ ${seconds} s\n${error}` : `✓ ${seconds} s`);
  return error === "";
}

/** A connection without faults, as every scenario starts. */
const calm = async () => {
  server.setRule(() => undefined);
  await flightMode(false);
};

try {
  await calm();
  await forgetCrashes();
  await key("HOME");
  await pushPicture("offline-check-1");
  let ready = await attempt(
    "the household is copied to the device",
    signInAndCopy,
  );
  await pushPicture("offline-check-2");
  for (const [of, name, run] of scenarios) {
    if (group && of !== group) continue;
    if (!ready && !(await attempt("a fresh start", signInAndCopy))) break;
    ready = await attempt(name, run);
    await calm();
  }
} finally {
  await server.stop();
}

const failed = results.filter((result) => result.error);
const summary = [
  `## Offline check (Android): ${group ?? "all"}`,
  "",
  "| Scenario | Result | Time |",
  "| --- | --- | --- |",
  ...results.map(
    ({ name, error, seconds }) =>
      `| ${name} | ${error ? "failed" : "passed"} | ${seconds} s |`,
  ),
  ...failed.flatMap(({ name, error }) => [
    "",
    `### ${name}`,
    "",
    "```",
    error.slice(0, 4000),
    "```",
  ]),
  "",
].join("\n");
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
process.exit(failed.length > 0 ? 1 : 0);
