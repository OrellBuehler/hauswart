import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  detailsHidden,
  documentIdFrom,
  originalUrl,
  previewKind,
  saveDetailsHidden,
} from "./preview";

describe("previewKind", () => {
  it("shows PDFs, pictures and plain text", () => {
    expect(previewKind("application/pdf")).toBe("pdf");
    expect(previewKind("image/webp")).toBe("image");
    expect(previewKind("Text/Plain; charset=utf-8")).toBe("text");
  });

  it("shows nothing that the browser would download instead", () => {
    expect(previewKind("application/octet-stream")).toBe("none");
    expect(previewKind("text/html")).toBe("none");
    expect(previewKind(null)).toBe("none");
  });
});

describe("documentIdFrom", () => {
  it("reads the id of a document", () => {
    expect(documentIdFrom("12")).toBe(12);
  });

  it("ignores everything else", () => {
    for (const param of [null, "", "0", "-1", "1.5", "abc", "9".repeat(20)]) {
      expect(documentIdFrom(param)).toBeUndefined();
    }
  });
});

describe("originalUrl", () => {
  it("asks for the file that was handed in", () => {
    expect(originalUrl({ provider: "paperless", externalId: 7 })).toBe(
      "/api/v1/documents/paperless/7/download?original=1",
    );
  });
});

describe("the details column", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is open until the person closes it, and remembers that", () => {
    expect(detailsHidden()).toBe(false);
    saveDetailsHidden(true);
    expect(detailsHidden()).toBe(true);
    saveDetailsHidden(false);
    expect(detailsHidden()).toBe(false);
  });

  it("is open where the browser refuses storage", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("localStorage", undefined);
    saveDetailsHidden(true);
    expect(detailsHidden()).toBe(false);
  });
});
