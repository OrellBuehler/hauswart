// Renders the store images from the raw screenshots of the workflow `Mobile Store Screenshots`
// (mobile/scripts/screenshots): one image per slide of slides.ts with a headline and the screen in
// a phone frame, the feature graphic of Google Play and the header and search results images of the
// App Store. It draws with @napi-rs/canvas, which the
// server already depends on, so there is no browser and no extra dependency.
//
// Usage: bun mobile/store/render.ts --out <dir> [--ios <dir>] [--android <dir>]
//   --ios, --android   folders with <locale>/<screen>.png, as the capture scripts write them
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import {
  createCanvas,
  GlobalFonts,
  loadImage,
  Path2D,
  type Canvas,
  type Image,
  type SKRSContext2D,
} from "@napi-rs/canvas";
import { BRAND_COLOR } from "../../src/lib/pwa/colors.ts";
import {
  appStore,
  feature,
  slides,
  type Locale,
  type Slide,
} from "./slides.ts";

const { values } = parseArgs({
  options: {
    ios: { type: "string" },
    android: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.out || (!values.ios && !values.android)) {
  console.error(
    "Usage: bun mobile/store/render.ts --out <dir> [--ios <dir>] [--android <dir>]",
  );
  process.exit(1);
}
const outDir = values.out;

const repo = new URL("../../", import.meta.url).pathname;
const fonts = join(repo, "node_modules/@fontsource-variable/inter/files");
for (const file of [
  "inter-latin-wght-normal.woff2",
  "inter-latin-ext-wght-normal.woff2",
]) {
  if (!GlobalFonts.registerFromPath(join(fonts, file), "Inter"))
    throw new Error(`Cannot load the font ${file}`);
}

const logoSvg = await readFile(join(repo, "static/logo.svg"), "utf8");
const logoPath = /<path[^>]*\sd="([^"]+)"/.exec(logoSvg)?.[1];
if (!logoPath) throw new Error("static/logo.svg has no <path d=…>");
const logo = new Path2D(logoPath);
const icon = await loadImage(join(repo, "static/icons/icon-512.png"));

/** The canvas as a PNG without an alpha channel: App Store Connect refuses images that have one. */
function opaquePng(canvas: Canvas): Buffer {
  const { width, height } = canvas;
  const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      const to = y * stride + 1 + x * 3;
      raw[to] = rgba[from];
      raw[to + 1] = rgba[from + 1];
      raw[to + 2] = rgba[from + 2];
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

type Device = "iphone" | "android";

interface Target {
  key: string;
  device: Device;
  source: string;
  width: number;
  height: number;
}

const THEMES = {
  light: {
    top: "#f4f8f7",
    bottom: "#d5e8e3",
    ink: "#10201d",
    muted: "#4b615c",
    accent: BRAND_COLOR,
  },
  dark: {
    top: "#12312c",
    bottom: "#0a1a18",
    ink: "#f2f7f6",
    muted: "#a9c2bc",
    accent: "#5fd6bf",
  },
  brand: {
    top: "#14917d",
    bottom: "#0b5f52",
    ink: "#ffffff",
    muted: "#d3ece6",
    accent: "#c9f5ea",
  },
};

interface Word {
  text: string;
  accent: boolean;
}

function words(text: string): Word[] {
  const result: Word[] = [];
  let accent = false;
  for (const part of text.split("*")) {
    for (const word of part.split(" ").filter((w) => w !== ""))
      result.push({ text: word, accent });
    accent = !accent;
  }
  return result;
}

/** Greedy line breaks for the font that is set on `ctx`. */
function wrap(ctx: SKRSContext2D, text: Word[], maxWidth: number): Word[][] {
  const space = ctx.measureText(" ").width;
  const lines: Word[][] = [];
  let line: Word[] = [];
  let width = 0;
  for (const word of text) {
    const w = ctx.measureText(word.text).width;
    if (line.length > 0 && width + space + w > maxWidth) {
      lines.push(line);
      line = [];
      width = 0;
    }
    width += (line.length > 0 ? space : 0) + w;
    line.push(word);
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/** Draws `text` in lines from the baseline `y` on; returns the baseline after the last line. */
function drawText(
  ctx: SKRSContext2D,
  text: Word[],
  options: {
    x: number;
    y: number;
    maxWidth: number;
    lineHeight: number;
    align: "center" | "left";
    color: string;
    accent: string;
  },
): number {
  const space = ctx.measureText(" ").width;
  let y = options.y;
  for (const line of wrap(ctx, text, options.maxWidth)) {
    const width =
      line.reduce((sum, word) => sum + ctx.measureText(word.text).width, 0) +
      space * (line.length - 1);
    let x = options.align === "center" ? options.x - width / 2 : options.x;
    for (const word of line) {
      ctx.fillStyle = word.accent ? options.accent : options.color;
      ctx.fillText(word.text, x, y);
      x += ctx.measureText(word.text).width + space;
    }
    y += options.lineHeight;
  }
  return y;
}

function background(
  ctx: SKRSContext2D,
  width: number,
  height: number,
  theme: (typeof THEMES)[keyof typeof THEMES],
) {
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, theme.top);
  gradient.addColorStop(1, theme.bottom);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
}

function phoneHeight(screen: Image, width: number): number {
  const bezel = width * 0.024;
  return ((width - bezel * 2) * screen.height) / screen.width + bezel * 2;
}

/** A phone with `screen` in it, `width` wide with its top left corner at x, y. Returns its height. */
function drawPhone(
  ctx: SKRSContext2D,
  screen: Image,
  device: Device,
  x: number,
  y: number,
  width: number,
): number {
  const bezel = width * 0.024;
  const inner = width - bezel * 2;
  const innerHeight = (inner * screen.height) / screen.width;
  const height = innerHeight + bezel * 2;
  const radius = width * (device === "iphone" ? 0.14 : 0.075);

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.28)";
  ctx.shadowBlur = width * 0.08;
  ctx.shadowOffsetY = width * 0.03;
  ctx.fillStyle = "#0c0d0f";
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + bezel, y + bezel, inner, innerHeight, radius - bezel);
  ctx.clip();
  ctx.drawImage(screen, x + bezel, y + bezel, inner, innerHeight);
  ctx.restore();

  if (device === "iphone") {
    // The simulator's screenshot has no Dynamic Island.
    const w = inner * 0.29;
    const h = inner * 0.084;
    ctx.fillStyle = "#0c0d0f";
    ctx.beginPath();
    ctx.roundRect(x + width / 2 - w / 2, y + bezel + inner * 0.03, w, h, h / 2);
    ctx.fill();
  }
  return height;
}

/** `drawPhone` turned by `degrees` around its centre; x, y is the top left corner before turning. */
function drawTiltedPhone(
  ctx: SKRSContext2D,
  screen: Image,
  x: number,
  y: number,
  width: number,
  degrees: number,
) {
  const height = phoneHeight(screen, width);
  ctx.save();
  ctx.translate(x + width / 2, y + height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  drawPhone(ctx, screen, "iphone", -width / 2, -height / 2, width);
  ctx.restore();
}

/** App icon and name in one line, `size` the height of the icon; returns its width. */
function drawName(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
  measureOnly = false,
): number {
  const nameSize = size * 1.08;
  ctx.font = `800 ${nameSize}px Inter`;
  const gap = size * 0.26;
  const width = size + gap + ctx.measureText("hauswart").width;
  if (measureOnly) return width;
  ctx.drawImage(icon, x, y, size, size);
  ctx.fillStyle = color;
  ctx.fillText("hauswart", x + size + gap, y + size / 2 + nameSize * 0.36);
  return width;
}

function drawSlide(
  target: Target,
  slide: Slide,
  locale: Locale,
  screen: Image,
) {
  const { width, height } = target;
  const theme = THEMES[slide.theme];
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  background(ctx, width, height, theme);

  const headSize = width * 0.082;
  ctx.font = `800 ${headSize}px Inter`;
  let y = drawText(ctx, words(slide.headline[locale]), {
    x: width / 2,
    y: height * 0.055 + headSize,
    maxWidth: width * 0.86,
    lineHeight: headSize * 1.1,
    align: "center",
    color: theme.ink,
    accent: theme.accent,
  });

  const subSize = width * 0.037;
  ctx.font = `500 ${subSize}px Inter`;
  y = drawText(ctx, words(slide.subline[locale]), {
    x: width / 2,
    y: y - headSize * 1.1 + headSize * 0.42 + subSize,
    maxWidth: width * 0.84,
    lineHeight: subSize * 1.3,
    align: "center",
    color: theme.muted,
    accent: theme.muted,
  });

  // As wide as fits completely; never narrower than 72 % of the image, which then cuts the phone
  // off at the bottom.
  const top = y - subSize * 1.3 + height * 0.035;
  const fit = ((height - top - height * 0.03) * screen.width) / screen.height;
  const phoneWidth = Math.min(width * 0.84, Math.max(width * 0.72, fit));
  drawPhone(
    ctx,
    screen,
    target.device,
    (width - phoneWidth) / 2,
    top,
    phoneWidth,
  );
  return opaquePng(canvas);
}

/**
 * The App Store's product page header, 3840 x 1646. An iPhone shows only about 1646 x 661 of its
 * middle, so the name and the line sit there and the phones may be cut off anywhere.
 */
function drawHeader(locale: Locale, screens: Image[]) {
  const width = 3840;
  const height = 1646;
  const theme = THEMES.light;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  background(ctx, width, height, theme);

  const [leftOuter, leftInner, rightInner, rightOuter] = screens;
  drawTiltedPhone(ctx, leftOuter, -470, 560, 860, -9);
  drawTiltedPhone(ctx, rightOuter, width + 470 - 860, 560, 860, 9);
  drawTiltedPhone(ctx, leftInner, 230, 250, 940, -4);
  drawTiltedPhone(ctx, rightInner, width - 230 - 940, 250, 940, 4);

  const mark = 200;
  const nameWidth = drawName(ctx, 0, 0, mark, theme.ink, true);
  drawName(ctx, (width - nameWidth) / 2, 590, mark, theme.ink);
  ctx.font = "600 80px Inter";
  drawText(ctx, words(appStore.header[locale]), {
    x: width / 2,
    y: 1000,
    maxWidth: 1640,
    lineHeight: 112,
    align: "center",
    color: theme.muted,
    accent: theme.accent,
  });
  return opaquePng(canvas);
}

/**
 * The App Store's search results image, 3840 x 2560. Its safe area is 2168 x 1030 at (836, 765):
 * the text stays inside it on the left, the phones go past it on the right.
 */
function drawSearch(locale: Locale, screens: Image[]) {
  const width = 3840;
  const height = 2560;
  const theme = THEMES.light;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  background(ctx, width, height, theme);

  const [front, back] = screens;
  drawTiltedPhone(ctx, back, 2780, 680, 860, 6);
  drawTiltedPhone(ctx, front, 2020, 440, 920, 0);

  const left = 836;
  drawName(ctx, left, 770, 170, theme.ink);
  const headSize = 150;
  ctx.font = `800 ${headSize}px Inter`;
  const y = drawText(ctx, words(appStore.headline[locale]), {
    x: left,
    y: 1200,
    maxWidth: 1080,
    lineHeight: headSize * 1.08,
    align: "left",
    color: theme.ink,
    accent: theme.accent,
  });
  ctx.font = "500 76px Inter";
  drawText(ctx, words(appStore.subline[locale]), {
    x: left,
    y: y - 10,
    maxWidth: 1080,
    lineHeight: 96,
    align: "left",
    color: theme.muted,
    accent: theme.muted,
  });
  return opaquePng(canvas);
}

function drawFeature(device: Device, locale: Locale, screens: Image[]) {
  const width = 1024;
  const height = 500;
  const theme = THEMES.brand;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  background(ctx, width, height, theme);

  screens
    .slice(0, 2)
    .reverse()
    .forEach((screen, index) => {
      const front = index === 1;
      drawPhone(ctx, screen, device, front ? 590 : 780, front ? 56 : 104, 210);
    });

  const mark = 64;
  ctx.save();
  ctx.translate(64, 150);
  ctx.scale(mark / 256, mark / 256);
  ctx.fillStyle = "#ffffff";
  ctx.fill(logo, "evenodd");
  ctx.restore();

  ctx.fillStyle = theme.ink;
  ctx.font = "800 68px Inter";
  ctx.fillText("hauswart", 64 + mark + 16, 150 + 54);

  ctx.font = "500 30px Inter";
  drawText(ctx, words(feature.tagline[locale]), {
    x: 64,
    y: 290,
    maxWidth: 470,
    lineHeight: 40,
    align: "left",
    color: theme.muted,
    accent: theme.muted,
  });
  return opaquePng(canvas);
}

const targets: Target[] = [];
if (values.ios)
  targets.push({
    key: "ios-6.9",
    device: "iphone",
    source: values.ios,
    width: 1320,
    height: 2868,
  });
if (values.android)
  targets.push({
    key: "play-phone",
    device: "android",
    source: values.android,
    width: 1080,
    height: 1920,
  });

const locales: Locale[] = ["en", "de"];
let written = 0;
for (const target of targets) {
  for (const locale of locales) {
    const source = join(target.source, locale);
    if (!existsSync(source)) {
      console.warn(
        `skipped ${target.key}/${locale}: no screenshots in ${source}`,
      );
      continue;
    }
    const load = (screen: string) => loadImage(join(source, `${screen}.png`));
    const dir = join(outDir, target.key, locale);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const shown = slides.filter(
      (slide) => target.device === "iphone" || !slide.iosOnly,
    );
    for (const [index, slide] of shown.entries()) {
      const file = `${String(index + 1).padStart(2, "0")}-${slide.id}.png`;
      const image = drawSlide(target, slide, locale, await load(slide.screen));
      await writeFile(join(dir, file), image);
      written++;
    }
    if (target.device === "iphone") {
      const dir = join(outDir, "app-store", locale);
      await mkdir(dir, { recursive: true });
      const header = await Promise.all(appStore.headerScreens.map(load));
      await writeFile(join(dir, "header.png"), drawHeader(locale, header));
      const search = await Promise.all(appStore.searchScreens.map(load));
      await writeFile(join(dir, "search.png"), drawSearch(locale, search));
      written += 2;
    }
    if (target.device === "android") {
      const dir = join(outDir, "play-feature");
      await mkdir(dir, { recursive: true });
      const screens = await Promise.all(feature.screens.map(load));
      await writeFile(
        join(dir, `${locale}.png`),
        drawFeature(target.device, locale, screens),
      );
      written++;
    }
  }
}
if (written === 0) {
  console.error("No screenshots found, nothing rendered.");
  process.exit(1);
}
console.log(`${written} images in ${outDir}`);
