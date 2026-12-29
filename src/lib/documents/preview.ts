import { endpointUrl } from "#lib/api/client.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { ExternalDocument } from "#lib/api/schemas/documents.ts";

/** How the file behind a preview address can be shown next to the list; `none`: only by opening or downloading it. */
export type PreviewKind = "pdf" | "image" | "text" | "none";

/** The server names a type only when it is safe to display; anything else arrives as a download. */
export function previewKind(contentType: string | null): PreviewKind {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "application/pdf") return "pdf";
  if (type.startsWith("image/")) return "image";
  return type === "text/plain" ? "text" : "none";
}

/** The document an address names (`/documents?document=12`), undefined for anything that is no document id. */
export function documentIdFrom(param: string | null): number | undefined {
  if (param === null || !/^[1-9]\d*$/.test(param)) return undefined;
  const id = Number(param);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** Where the file as it was handed in is downloaded, instead of the archived PDF. */
export function originalUrl(
  document: Pick<ExternalDocument, "provider" | "externalId">,
): string {
  return endpointUrl(endpoints.documentsDownload, {
    params: { provider: document.provider, externalId: document.externalId },
    query: { original: 1 },
  });
}

const DETAILS_HIDDEN_KEY = "hauswart:document-details-hidden";

/** Whether the person closed the column with the details next to the preview. Kept in this browser only. */
export function detailsHidden(): boolean {
  try {
    return localStorage.getItem(DETAILS_HIDDEN_KEY) === "1";
  } catch (err) {
    console.warn("document details state unreadable", err);
    return false;
  }
}

export function saveDetailsHidden(hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(DETAILS_HIDDEN_KEY, "1");
    else localStorage.removeItem(DETAILS_HIDDEN_KEY);
  } catch (err) {
    console.warn("document details state not stored", err);
  }
}
