import { describe, expect, it } from "vitest";
import { m } from "#lib/paraglide/messages.js";
import {
  docMoreFilled,
  docMoreInvalid,
  docMoreSummary,
  type DocMoreInput,
} from "./form-more";
import { sectionLabels } from "./sections";

const plain: DocMoreInput = {
  section: "general",
  assetId: null,
  roomId: null,
  pinned: false,
  guestVisible: false,
};

describe("docMoreFilled", () => {
  it("counts nothing for a new page", () => {
    expect(docMoreFilled(plain)).toBe(0);
  });

  it("counts every setting once", () => {
    expect(
      docMoreFilled({
        section: "howto",
        assetId: "a1",
        roomId: "r1",
        pinned: true,
        guestVisible: true,
      }),
    ).toBe(5);
    expect(docMoreFilled({ ...plain, section: "device" })).toBe(1);
  });
});

describe("docMoreSummary", () => {
  it("names where the page belongs, then what is switched on", () => {
    expect(
      docMoreSummary(
        {
          section: "howto",
          assetId: "a1",
          roomId: "r1",
          pinned: true,
          guestVisible: true,
        },
        { asset: "Waschmaschine", room: "Küche" },
      ),
    ).toBe(
      [
        sectionLabels.howto(),
        "Waschmaschine",
        "Küche",
        m.docs_pinned(),
        m.docs_guest_visible_short(),
      ].join(" · "),
    );
  });

  it("is the section alone for a plain page, and ignores a place that is gone", () => {
    expect(docMoreSummary(plain, {})).toBe(sectionLabels.general());
    expect(docMoreSummary({ ...plain, assetId: "gone" }, {})).toBe(
      sectionLabels.general(),
    );
  });
});

describe("docMoreInvalid", () => {
  it.each(["section", "assetId", "roomId", "pinned", "guestVisible"])(
    "opens the section for %s",
    (key) => {
      expect(docMoreInvalid({ [key]: "x" })).toBe(true);
    },
  );

  it.each(["title", "bodyMd", "rev", "slug"])(
    "leaves it closed for %s",
    (key) => {
      expect(docMoreInvalid({ [key]: "x" })).toBe(false);
    },
  );
});
