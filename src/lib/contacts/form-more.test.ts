import { describe, expect, it } from "vitest";
import { m } from "#lib/paraglide/messages.js";
import {
  contactMoreFilled,
  contactMoreInvalid,
  contactMoreSummary,
  type ContactMoreInput,
} from "./form-more";

function fresh(over: Partial<ContactMoreInput> = {}): ContactMoreInput {
  return {
    company: "",
    url: "",
    address: "",
    notes: "",
    emergency: false,
    guestVisible: false,
    ...over,
  };
}

describe("contactMoreFilled", () => {
  it("counts nothing for a new contact", () => {
    expect(contactMoreFilled(fresh())).toBe(0);
    expect(contactMoreFilled(fresh({ company: "  ", notes: " " }))).toBe(0);
  });

  it("counts every field that holds something once", () => {
    expect(
      contactMoreFilled(
        fresh({
          company: "Muster AG",
          url: "https://example.org",
          address: "Beispielweg 1",
          notes: "Erreichbar ab 8 Uhr",
          emergency: true,
          guestVisible: true,
        }),
      ),
    ).toBe(6);
  });
});

describe("contactMoreSummary", () => {
  it("is empty while both switches are off", () => {
    expect(contactMoreSummary(fresh({ company: "Muster AG" }))).toBe("");
  });

  it("names what the switches decide", () => {
    expect(contactMoreSummary(fresh({ emergency: true }))).toBe(
      m.contact_more_summary_emergency(),
    );
    expect(contactMoreSummary(fresh({ guestVisible: true }))).toBe(
      m.contact_more_summary_guest(),
    );
    expect(
      contactMoreSummary(fresh({ emergency: true, guestVisible: true })),
    ).toBe(
      `${m.contact_more_summary_emergency()} · ${m.contact_more_summary_guest()}`,
    );
  });
});

describe("contactMoreInvalid", () => {
  it.each(["company", "url", "address", "notes", "emergency", "guestVisible"])(
    "opens the section for %s",
    (key) => {
      expect(contactMoreInvalid({ [key]: "x" })).toBe(true);
    },
  );

  it.each(["name", "kind", "phone", "email"])(
    "leaves it closed for %s",
    (key) => {
      expect(contactMoreInvalid({ [key]: "x" })).toBe(false);
    },
  );
});
