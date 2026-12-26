/// <reference types="bun" />
/// <reference types="vite-plugin-pwa/vanillajs" />

declare global {
  namespace App {
    interface PageState {
      /** Id of the dialog or sheet that owns the current history entry (see `#lib/overlays`). */
      overlay?: string;
    }
  }
}

export {};
