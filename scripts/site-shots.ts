import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { chromium, type Page } from "playwright-core";
import { dressHousehold, type Demo, type Locale } from "./site/household.ts";

const USAGE = `Usage: bun run site:shots [--only <name,name>] [--ios <dir>]

Takes the screenshots of the website (docs/assets/shots/<locale>/<name>-<light|dark>.webp) from an invented
household (scripts/demo.ts and scripts/site/household.ts), in German and English, light and dark, and the
picture shown for a shared link (docs/assets/og.png). Needs build/hauswart (bun run build) and Chromium: the one of Playwright, or any Chrome named by CHROMIUM_PATH.

  --only   only these shots, by name
  --ios    also take over the screens of the iPhone app from this folder: the unpacked artifact
           store-screenshots-ios of the workflow "Mobile Store Screenshots" (<locale>/<screen>.png)`;

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    ios: { type: "string" },
    help: { type: "boolean", default: false },
  },
});
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const root = new URL("..", import.meta.url).pathname;
const out = join(root, "docs/assets/shots");
const binary = join(root, "build/hauswart");
const only = values.only?.split(",");
const HOST = "hauswart.example.org";
const SCALE = 1.5;

interface Shot {
  name: string;
  /** A key of the demo's links or of what `dressHousehold` returns, or an address. */
  link: string;
  size?: [number, number];
  /** Only this element instead of the window. */
  element?: string;
  ready?: string;
}

const SHOTS: Shot[] = [
  { name: "dashboard", link: "home", size: [1280, 820] },
  { name: "tasks", link: "tasks" },
  { name: "rhythm", link: "rhythm" },
  { name: "asset", link: "asset", size: [1280, 1100] },
  { name: "warranty", link: "/warranties", element: "main table" },
  { name: "plan", link: "floorPlan" },
  { name: "garage", link: "garage", ready: "canvas" },
  { name: "costs", link: "costs", size: [1280, 1100] },
  { name: "forecast", link: "forecast", size: [1280, 1100] },
  { name: "defect", link: "joint" },
  { name: "docs", link: "page" },
  { name: "parts", link: "parts" },
  { name: "activity", link: "/activity" },
];

/** The screens of the iPhone app the site shows: file of the artifact -> name here. */
const APP_SCREENS: Record<string, string> = {
  dashboard: "app-dashboard-light",
  "dashboard-dark": "app-dashboard-dark",
  forecast: "app-forecast",
  floorplan: "app-plan",
};
const APP_WIDTH = 660;

async function webp(png: Buffer, file: string, width?: number) {
  const image = await loadImage(png);
  const w = width ?? image.width;
  const h = Math.round((image.height * w) / image.width);
  const canvas = createCanvas(w, h);
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, w, h);
  await writeFile(file, await canvas.encode("webp", 82));
}

async function startServer(dir: string, port: number, origin: string) {
  const server = spawn(binary, {
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      PORT: String(port),
      ORIGIN: origin,
      HAUSWART_COOKIE_SECURE: "false",
      HAUSWART_TZ: "Europe/Zurich",
      HAUSWART_SECRET_KEY: randomBytes(32).toString("base64"),
      DATABASE_PATH: join(dir, "hauswart.db"),
      HAUSWART_FILES_DIR: join(dir, "files"),
      HAUSWART_BACKUP_DIR: "",
    },
  });
  const ended = new Promise<void>((resolve) =>
    server.once("exit", () => resolve()),
  );
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`http://127.0.0.1:${port}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (up)
      return async () => {
        server.kill();
        await ended;
      };
    await Bun.sleep(100);
  }
  server.kill();
  throw new Error("The server did not start");
}

async function fill(dir: string, port: number, locale: Locale) {
  const url = `http://127.0.0.1:${port}`;
  const stop = await startServer(dir, port, url);
  try {
    const file = join(dir, "demo.json");
    const demo = Bun.spawn(
      [
        "bun",
        join(root, "scripts/demo.ts"),
        "--url",
        url,
        "--locale",
        locale,
        "--out",
        file,
      ],
      { stdout: "ignore", stderr: "inherit" },
    );
    if ((await demo.exited) !== 0) throw new Error("scripts/demo.ts failed");
    const result = JSON.parse(await readFile(file, "utf8")) as Demo;
    return {
      ...result,
      links: { ...result.links, ...(await dressHousehold(result)) },
    };
  } finally {
    await stop();
  }
}

async function capture(page: Page, demo: Demo, shot: Shot, file: string) {
  await page.setViewportSize({
    width: shot.size?.[0] ?? 1024,
    height: shot.size?.[1] ?? 880,
  });
  const path = shot.link.startsWith("/") ? shot.link : demo.links[shot.link];
  if (!path) throw new Error(`The demo has no address "${shot.link}"`);
  await page.goto(`http://${HOST}${path}`, { waitUntil: "networkidle" });
  if (shot.ready) await page.locator(shot.ready).waitFor();
  await page.waitForTimeout(shot.ready ? 2500 : 400);
  const target = shot.element
    ? page.locator(shot.element).first().locator("..")
    : page;
  await webp(await target.screenshot({ caret: "hide" }), file);
}

async function linkPicture() {
  const data = async (type: string, file: string) =>
    `data:${type};base64,${(await readFile(join(root, "docs/assets", file))).toString("base64")}`;
  const [font, logo, shot] = await Promise.all([
    data("font/woff2", "inter.woff2"),
    data("image/svg+xml", "favicon.svg"),
    data("image/webp", "shots/de/dashboard-light.webp"),
  ]);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 630 },
    });
    await page.setContent(`<!doctype html>
<style>
  @font-face { font-family: Inter; src: url(${font}) format("woff2"); font-weight: 100 900; }
  * { margin: 0; box-sizing: border-box; }
  body { position: relative; height: 630px; overflow: hidden; padding: 64px 72px; font-family: Inter; color: #2a1f17;
    background: radial-gradient(640px 420px at 6% 0, #c9dfd8, transparent 72%), #faf5ef; }
  .brand { display: flex; align-items: center; gap: 16px; font-size: 38px; font-weight: 600; letter-spacing: -0.02em; }
  .brand img { width: 58px; height: 58px; }
  h1 { margin: 66px 0 22px; font-size: 66px; line-height: 1.02; font-weight: 700; letter-spacing: -0.045em; }
  em { font-style: normal; color: #11806a; }
  p { font-size: 24px; line-height: 1.4; color: #6b5d52; }
  .shot { position: absolute; left: 600px; top: 86px; width: 900px; border-radius: 18px; border: 1px solid #e6dccf;
    transform: rotate(-3deg); box-shadow: 0 30px 70px rgb(60 40 20 / 0.25); }
</style>
<div class="brand"><img src="${logo}" alt="" />hauswart</div>
<h1>Damit die<br />Wohnung <em>läuft</em>,<br />auch wenn du<br />nicht da bist.</h1>
<p>Selbst gehostete Wohnungsverwaltung<br />für deinen Haushalt.</p>
<img class="shot" src="${shot}" alt="" />`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(root, "docs/assets/og.png") });
  } finally {
    await browser.close();
  }
}

async function shoot(locale: Locale, port: number) {
  const dir = await mkdtemp(join(tmpdir(), "hauswart-shots-"));
  try {
    const demo = await fill(dir, port, locale);
    const stop = await startServer(dir, port, `http://${HOST}`);
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: [
        `--host-resolver-rules=MAP ${HOST}:80 127.0.0.1:${port}`,
        "--no-proxy-server",
        "--enable-unsafe-swiftshader",
      ],
    });
    try {
      await mkdir(join(out, locale), { recursive: true });
      const captureAll = async (colorScheme: "light" | "dark") => {
        const context = await browser.newContext({
          colorScheme,
          deviceScaleFactor: SCALE,
          locale: locale === "de" ? "de-CH" : "en-GB",
          timezoneId: "Europe/Zurich",
          reducedMotion: "reduce",
        });
        const page = await context.newPage();
        // The server makes its notifications again when it starts, at a moment of its own.
        await page.route("**/api/v1/notifications/unread-count", (route) =>
          route.fulfill({ json: { count: 0 } }),
        );
        await page.goto(`http://${HOST}/login`);
        const status = await page.evaluate(
          async (body) =>
            (
              await fetch("/api/v1/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
              })
            ).status,
          { username: demo.username, password: demo.password },
        );
        if (status !== 200) throw new Error(`Signing in answered ${status}`);
        for (const shot of SHOTS) {
          if (only && !only.includes(shot.name)) continue;
          await capture(
            page,
            demo,
            shot,
            join(out, locale, `${shot.name}-${colorScheme}.webp`),
          );
        }
        await context.close();
      };
      await Promise.all([captureAll("light"), captureAll("dark")]);
    } finally {
      await browser.close();
      await stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (!existsSync(binary)) {
  console.error("build/hauswart is missing: run bun run build first");
  process.exit(1);
}
await Promise.all([shoot("de", 3301), shoot("en", 3302)]);
if (values.ios)
  for (const locale of ["de", "en"])
    for (const [screen, name] of Object.entries(APP_SCREENS))
      await webp(
        await readFile(join(values.ios, locale, `${screen}.png`)),
        join(out, locale, `${name}.webp`),
        APP_WIDTH,
      );
if (!only || only.includes("dashboard")) await linkPicture();
