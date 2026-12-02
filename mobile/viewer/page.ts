import { createCarViewer } from "../../src/lib/garage/viewer/index.ts";
import { createBridge, MAX_MODEL_BYTES } from "./bridge.ts";
import { lockDown } from "./lockdown.ts";

/*
 * The page of the native apps' web view (bundled into one HTML file by `build.ts`). It only wires the browser to
 * `bridge.ts`: a canvas, `fetch` of the model from the app's own address, and the two doors to the app.
 */

interface Host {
  postMessage(message: string): void;
}

declare global {
  interface Window {
    hauswartHost?: Host;
    webkit?: { messageHandlers?: { hauswartHost?: Host } };
    hauswartReceive?: (raw: unknown) => void;
  }
}

lockDown(window as unknown as Parameters<typeof lockDown>[0]);

const stage = document.getElementById("stage");
let canvas: HTMLCanvasElement | null = null;

const bridge = createBridge({
  post(message) {
    const host =
      window.hauswartHost ?? window.webkit?.messageHandlers?.hauswartHost;
    if (!host) throw new Error("no host to post to");
    host.postMessage(message);
  },
  createViewer(options) {
    canvas?.remove();
    canvas = document.createElement("canvas");
    stage?.append(canvas);
    return createCarViewer(canvas, options);
  },
  async fetchModel(url) {
    const response = await fetch(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) throw new Error(`the app answered ${response.status}`);
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > MAX_MODEL_BYTES)
      throw new Error("the model is too large");
    return bytes;
  },
});

window.hauswartReceive = (raw) => bridge.receive(raw);
bridge.start();
