import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PACKAGE = "ch.orellbuehler.hauswart";
const ACTIVITY = `${PACKAGE}/ch.orellbuehler.hauswart.android.MainActivity`;

/** One element of what is on screen, as uiautomator reports it. */
export interface UiNode {
  text: string;
  desc: string;
  id: string;
  cls: string;
  enabled: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type Match = (node: UiNode) => boolean;

export const label =
  (value: string): Match =>
  (node) =>
    node.text === value || node.desc === value;
export const startsWith =
  (value: string): Match =>
  (node) =>
    node.text.startsWith(value) || node.desc.startsWith(value);
export const contains =
  (value: string): Match =>
  (node) =>
    node.text.includes(value) || node.desc.includes(value);

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Calls `probe` until it gives something, or fails with what was waited for. */
export async function until<T>(
  what: string,
  probe: () => Promise<T | null | undefined | false>,
  seconds = 30,
  pauseMs = 500,
): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const found = await probe();
    if (found) return found;
    if (Date.now() > end)
      throw new Error(`Waited ${seconds} s in vain for: ${what}`);
    await sleep(pauseMs);
  }
}

const quote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

async function adb(args: string[], timeoutMs = 60_000) {
  const child = Bun.spawn(["adb", ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out: Buffer.from(out), err, code };
}

/** Runs a command on the device and returns what it printed; `ok: false` lets it fail. */
export async function shell(
  args: string[],
  options: { ok?: boolean } = {},
): Promise<string> {
  const { out, err, code } = await adb(["shell", args.map(quote).join(" ")]);
  if (code !== 0 && options.ok !== false)
    throw new Error(`adb shell ${args.join(" ")} failed: ${err || out}`);
  return out.toString("utf8");
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decode(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (whole, name: string) => {
    if (name.startsWith("#x"))
      return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith("#"))
      return String.fromCodePoint(parseInt(name.slice(1), 10));
    return ENTITIES[name] ?? whole;
  });
}

export function parseUi(xml: string): UiNode[] {
  return [...xml.matchAll(/<node((?:\s+[\w-]+="[^"]*")*)\s*\/?>/g)].flatMap(
    ([, source]) => {
      const attributes = Object.fromEntries(
        [...source.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [
          name,
          decode(value),
        ]),
      );
      const bounds = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(
        attributes.bounds ?? "",
      );
      if (!bounds) return [];
      const [x1, y1, x2, y2] = bounds.slice(1).map(Number);
      if (x2 <= x1 || y2 <= y1) return [];
      return [
        {
          text: attributes.text ?? "",
          desc: attributes["content-desc"] ?? "",
          id: attributes["resource-id"] ?? "",
          cls: attributes.class ?? "",
          enabled: attributes.enabled !== "false",
          x1,
          y1,
          x2,
          y2,
        },
      ];
    },
  );
}

let lastXml = "";

/** What is on screen now. uiautomator refuses while something moves, so it is asked again. */
export async function screen(): Promise<UiNode[]> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { out } = await adb(["exec-out", "uiautomator dump /dev/tty"]);
    const text = out.toString("utf8");
    const end = text.lastIndexOf("</hierarchy>");
    if (end >= 0) {
      lastXml = text.slice(0, end + "</hierarchy>".length);
      return parseUi(lastXml);
    }
    await sleep(500);
  }
  throw new Error("The screen could not be read (uiautomator)");
}

const textsOf = (nodes: UiNode[]) =>
  nodes
    .map((node) => node.text || node.desc)
    .filter(Boolean)
    .join(" | ")
    .slice(0, 600);

export async function see(
  what: string,
  match: Match,
  seconds = 30,
): Promise<UiNode> {
  let nodes: UiNode[] = [];
  try {
    return await until(
      what,
      async () => {
        nodes = await screen();
        return nodes.find(match);
      },
      seconds,
    );
  } catch (err) {
    throw new Error(
      `${err instanceof Error ? err.message : err}. On screen: ${textsOf(nodes)}`,
      { cause: err },
    );
  }
}

export const isVisible = async (match: Match) => (await screen()).some(match);

export const tapAt = (x: number, y: number) =>
  shell(["input", "tap", String(Math.round(x)), String(Math.round(y))]);

const tapNode = (node: UiNode) =>
  tapAt((node.x1 + node.x2) / 2, (node.y1 + node.y2) / 2);

let size: { width: number; height: number } | undefined;

async function displaySize() {
  if (size) return size;
  const found = /(\d+)x(\d+)/.exec(await shell(["wm", "size"]));
  if (!found) throw new Error("The display size is unknown");
  size = { width: Number(found[1]), height: Number(found[2]) };
  return size;
}

export async function scroll(direction: "down" | "up" = "down") {
  const { width, height } = await displaySize();
  const x = String(Math.round(width / 2));
  const low = String(Math.round(height * 0.7));
  const high = String(Math.round(height * 0.35));
  const [from, to] = direction === "down" ? [low, high] : [high, low];
  await shell(["input", "swipe", x, from, x, to, "400"]);
  await sleep(400);
}

/** Looks through the whole screen, down and then up again; the first look waits for it to load. */
export async function find(
  what: string,
  match: Match,
  seconds = 15,
): Promise<UiNode> {
  const end = Date.now() + seconds * 1000;
  const directions = ["down", "up"] as const;
  let turn = 0;
  let before = "";
  for (;;) {
    const nodes = await screen();
    const hit = nodes.find(match);
    if (hit) return hit;
    const now = textsOf(nodes);
    if (now === before && Date.now() > end) {
      turn += 1;
      if (turn === directions.length)
        throw new Error(`Not on this screen: ${what}. On screen: ${now}`);
    }
    before = now;
    await scroll(directions[turn]);
  }
}

export async function tap(what: string, match: Match, seconds = 15) {
  await tapNode(
    await find(what, (node) => match(node) && node.enabled, seconds),
  );
  await sleep(300);
}

/** Taps the element at `index` among those that match, in reading order. */
export async function tapNth(what: string, match: Match, index: number) {
  const node = await until(`${what} number ${index + 1}`, async () =>
    (await screen())
      .filter(match)
      .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
      .at(index),
  );
  await tapNode(node);
  await sleep(300);
}

const isInput = (node: UiNode) => node.cls === "android.widget.EditText";

/** The input whose label (inside its frame) matches. */
async function input(what: string, match: Match): Promise<UiNode> {
  let hit: UiNode | undefined;
  await find(what, (node) => {
    if (match(node) && isInput(node)) hit = node;
    return hit !== undefined || match(node);
  });
  if (hit) return hit;
  const nodes = await screen();
  const name = nodes.find(match);
  const x = name ? (name.x1 + name.x2) / 2 : 0;
  const y = name ? (name.y1 + name.y2) / 2 : 0;
  const frame = nodes.find(
    (node) =>
      isInput(node) &&
      node.x1 <= x &&
      node.x2 >= x &&
      node.y1 - 40 <= y &&
      node.y2 >= y,
  );
  if (!frame) throw new Error(`No input field for: ${what}`);
  return frame;
}

/** Types letters, digits, spaces, dots and commas into a field and checks that they arrived. */
export async function fill(what: string, match: Match, value: string) {
  await tapNode(await input(what, match));
  await sleep(500);
  await shell(["input", "text", value.replaceAll(" ", "%s")]);
  await see(`"${value}" in ${what}`, (n) => isInput(n) && n.text === value, 15);
  if (/mInputShown=true/.test(await shell(["dumpsys", "input_method"])))
    await key("BACK");
}

export async function key(name: string) {
  await shell(["input", "keyevent", `KEYCODE_${name}`]);
  await sleep(400);
}

export async function forceStop() {
  await shell(["am", "force-stop", PACKAGE]);
}

const processId = async () =>
  (await shell(["pidof", PACKAGE], { ok: false })).trim();

/** Ends the app the way the system does while something else is in front: its planned work stays. */
export async function killInBackground() {
  await until(
    "the app's process to end in the background",
    async () => {
      await shell(["am", "kill", PACKAGE]);
      return (await processId()) === "";
    },
    60,
    1000,
  );
}

export async function start(extras: Record<string, string>) {
  await shell([
    "am",
    "start",
    "-W",
    "-n",
    ACTIVITY,
    ...Object.entries(extras).flatMap(([name, value]) => ["--es", name, value]),
  ]);
}

export async function clearData() {
  await shell(["pm", "clear", PACKAGE]);
  await shell(
    ["pm", "grant", PACKAGE, "android.permission.POST_NOTIFICATIONS"],
    { ok: false },
  );
}

const hasNetwork = async () =>
  /Active default network: \d+/.test(await shell(["dumpsys", "connectivity"]));

export async function flightMode(on: boolean) {
  await shell([
    "cmd",
    "connectivity",
    "airplane-mode",
    on ? "enable" : "disable",
  ]);
  await until(
    on ? "the connection to go away" : "the connection to come back",
    async () => (await hasNetwork()) !== on,
    120,
    1000,
  );
}

export async function pushPicture(name: string) {
  await shell(["mkdir", "-p", "/sdcard/Pictures"]);
  await shell(["screencap", "-p", `/sdcard/Pictures/${name}.png`]);
  await shell([
    "content",
    "call",
    "--uri",
    "content://media",
    "--method",
    "scan_volume",
    "--arg",
    "external_primary",
  ]);
}

export async function crashes(): Promise<string> {
  const { out } = await adb(["logcat", "-b", "crash", "-d"]);
  const text = out.toString("utf8");
  return text.includes(PACKAGE) ? text : "";
}

/** Keeps the picture, the elements and the log of the moment something went wrong. */
export async function keepEvidence(dir: string, name: string) {
  mkdirSync(dir, { recursive: true });
  const picture = await adb(["exec-out", "screencap", "-p"]);
  writeFileSync(join(dir, `${name}.png`), picture.out);
  writeFileSync(join(dir, `${name}.xml`), lastXml);
  const log = await adb(["logcat", "-d", "-t", "3000"]);
  writeFileSync(join(dir, `${name}.log`), log.out);
}
