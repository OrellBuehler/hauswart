import { describe, expect, it } from "vitest";
import {
  feedMore,
  feedMoreInvalid,
  guestLinkMore,
  guestLinkMoreInvalid,
  type FeedMoreInput,
  type GuestLinkMoreInput,
} from "./form-more";

const guest = (over: Partial<GuestLinkMoreInput> = {}) =>
  guestLinkMore({
    from: "",
    sections: ["a", "b", "c"],
    allSections: ["a", "b", "c"],
    pageIds: [],
    includeSecrets: false,
    locale: "de",
    defaultLocale: "de",
    ...over,
  });

const feed = (over: Partial<FeedMoreInput> = {}) =>
  feedMore({
    includePreparations: true,
    includeDefects: true,
    includeWarranties: true,
    includeEstimated: false,
    alarmOn: false,
    alarmTime: "08:00",
    locale: "de",
    defaultLocale: "de",
    ...over,
  });

describe("guestLinkMore", () => {
  it("holds nothing in a fresh form and says what the guest sees", () => {
    expect(guest()).toEqual({
      filled: 0,
      summary: "Alle Bereiche, ohne Geheimnisse, Deutsch",
    });
  });

  it("counts what differs from the default", () => {
    expect(
      guest({
        from: "2026-12-01",
        sections: ["a"],
        pageIds: ["p1", "p2"],
        includeSecrets: true,
        locale: "en",
      }),
    ).toEqual({
      filled: 5,
      summary: "1 Bereich, 2 weitere Seiten, mit Geheimnissen, English",
    });
  });

  it("names a link without any section", () => {
    expect(guest({ sections: [] }).summary).toBe(
      "Keine Bereiche, ohne Geheimnisse, Deutsch",
    );
  });
});

describe("feedMore", () => {
  it("holds nothing in a fresh form", () => {
    expect(feed()).toEqual({
      filled: 0,
      summary: "Aufgaben und 3 weitere Inhalte, Deutsch",
    });
  });

  it("counts what differs from the default", () => {
    expect(
      feed({
        includePreparations: false,
        includeDefects: false,
        includeWarranties: false,
        includeEstimated: true,
        alarmOn: true,
        locale: "en",
      }),
    ).toEqual({
      filled: 6,
      summary: "Aufgaben und 1 weiterer Inhalt, Erinnerung um 08:00, English",
    });
  });

  it("says tasks only when nothing else is in", () => {
    expect(
      feed({
        includePreparations: false,
        includeDefects: false,
        includeWarranties: false,
      }).summary,
    ).toBe("Nur Aufgaben, Deutsch");
  });
});

describe("the sections open for an error inside", () => {
  it("guest link", () => {
    expect(guestLinkMoreInvalid({ from: "nach dem Ende" })).toBe(true);
    expect(guestLinkMoreInvalid({ pageIds: "unbekannt" })).toBe(true);
    expect(guestLinkMoreInvalid({ label: "fehlt", until: "x", pin: "y" })).toBe(
      false,
    );
    expect(guestLinkMoreInvalid({ from: undefined })).toBe(false);
  });

  it("feed", () => {
    expect(feedMoreInvalid({ alarmTime: "fehlt" })).toBe(true);
    expect(feedMoreInvalid({ alarmDaysBefore: "zu gross" })).toBe(true);
    expect(feedMoreInvalid({ name: "fehlt", scope: "x" })).toBe(false);
  });
});
