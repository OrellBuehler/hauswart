import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { DirectoryUser } from "#lib/api/schemas/users.ts";
import { formatMoney } from "#lib/format-money.ts";
import { m } from "#lib/paraglide/messages.js";
import SplitEditor from "./split-editor.svelte";

const people: DirectoryUser[] = [
  { id: "u1", displayName: "Person Eins", ownershipBps: 5000 },
  { id: "u2", displayName: "Person Zwei", ownershipBps: 5000 },
];

const html = (props: Record<string, unknown>) =>
  render(SplitEditor as never, {
    props: {
      id: "s",
      people,
      currency: "CHF",
      mode: "custom",
      shares: { u1: "50", u2: "50" },
      ...props,
    } as never,
  }).body;

describe("SplitEditor", () => {
  it("names the way an entry is divided in one picker", () => {
    expect(html({})).toContain(m.cost_split_percent());
    expect(html({ allowAmounts: true, splitBy: "amount" })).toContain(
      m.cost_split_amount(),
    );
    expect(html({ mode: "equal" })).toContain(m.cost_split_equal());
    expect(html({ mode: "none" })).toContain(m.cost_split_none());
  });

  it("shows what each person bears of a split by ownership", () => {
    const owners = [
      { id: "u1", displayName: "Person Eins", ownershipBps: 7_000 },
      { id: "u2", displayName: "Person Zwei", ownershipBps: 3_000 },
    ];
    const today = html({
      mode: "ownership",
      people: owners,
      amountMinor: 10_000,
    });
    expect(today).toContain(m.cost_percent({ value: "70" }));
    expect(today).toContain(formatMoney(3_000, "CHF"));
    // an entry keeps the shares it was booked with
    const booked = html({
      mode: "ownership",
      people: owners,
      amountMinor: 10_000,
      frozen: [
        { userId: "u1", shareBps: 6_000 },
        { userId: "u2", shareBps: 4_000 },
      ],
    });
    expect(booked).toContain(m.cost_percent({ value: "60" }));
    expect(booked).toContain(formatMoney(4_000, "CHF"));
  });

  it("never shows amounts where they cannot be saved, whatever it is handed", () => {
    const body = html({
      splitBy: "amount",
      amounts: { u1: "333.33", u2: "666.67" },
      typedIn: "amount",
      amountMinor: 100000,
    });
    expect(body).toContain(m.cost_shares_person({ name: "Person Eins" }));
    expect(body).not.toContain(
      m.cost_share_amounts_person({ name: "Person Eins" }),
    );
  });

  it("shows typed amounts with the percent they stand for, never a re-allocation", () => {
    const body = html({
      allowAmounts: true,
      splitBy: "amount",
      amounts: { u1: "333.33", u2: "666.67" },
      typedIn: "amount",
      amountMinor: 100000,
    });
    expect(body).toContain(
      m.cost_share_amounts_person({ name: "Person Zwei" }),
    );
    expect(body).toContain('value="333.33"');
    expect(body).toContain('value="666.67"');
    expect(body).toContain(m.cost_percent({ value: "33.33" }));
    expect(body).not.toContain(formatMoney(33330, "CHF"));
    expect(body).toContain(
      m.cost_share_amounts_total_ok({ amount: formatMoney(100000, "CHF") }),
    );
    expect(body).toContain(m.cost_split_custom_amount_hint());
  });

  it("says what is missing and offers the rest on an empty field", () => {
    const body = html({
      allowAmounts: true,
      splitBy: "amount",
      amounts: { u1: "300", u2: "" },
      typedIn: "amount",
      amountMinor: 100000,
    });
    expect(body).toContain(
      m.cost_share_amounts_missing({ amount: formatMoney(70000, "CHF") }),
    );
    expect(body).toContain(
      m.cost_share_amounts_rest({ amount: formatMoney(70000, "CHF") }),
    );
  });

  it("says when typed amounts cannot be held by percentages", () => {
    const body = html({
      allowAmounts: true,
      splitBy: "percent",
      amounts: { u1: "333.33", u2: "666.67" },
      typedIn: "amount",
      amountMinor: 100000,
    });
    expect(body).toContain(m.cost_share_amounts_not_convertible());
  });
});

describe("SplitEditor in parts", () => {
  it("shows each person's part to the cent for a 2:1 split, and sums that agree", () => {
    const body = html({
      allowAmounts: true,
      splitBy: "parts",
      parts: { u1: "2", u2: "1" },
      typedIn: "parts",
      amountMinor: 10000,
    });
    expect(body).toContain(m.cost_share_parts_person({ name: "Person Eins" }));
    expect(body).toContain('value="2"');
    expect(body).toContain('value="1"');
    expect(body).toContain(formatMoney(6667, "CHF"));
    expect(body).toContain(formatMoney(3333, "CHF"));
    expect(body).toContain(m.cost_split_custom_parts_hint());
    expect(body).toContain('inputmode="numeric"');
  });

  it("does not offer parts where amounts cannot be saved", () => {
    const body = html({ splitBy: "parts", parts: { u1: "2", u2: "1" } });
    expect(body).toContain(m.cost_split_percent());
    expect(body).not.toContain(
      m.cost_share_parts_person({ name: "Person Eins" }),
    );
    expect(body).toContain(m.cost_shares_person({ name: "Person Eins" }));
  });
});

describe("SplitEditor in a group book", () => {
  const group = [
    { id: "u1", displayName: "Anna" },
    { id: "p1", displayName: "Carla", outside: true },
    { id: "p2", displayName: "Dario", outside: true, archived: true },
  ];

  it("marks people from outside and archived ones in the equal list", () => {
    const body = html({
      mode: "equal",
      people: group,
      participants: ["u1", "p1"],
      allowOwnership: false,
      amountMinor: 10000,
    });
    expect(body).toContain("Carla");
    expect(body).toContain(m.cost_person_outside());
    expect(body).toContain(m.cost_person_archived());
  });
});

describe("where amounts are offered", () => {
  function svelteFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return svelteFiles(path);
      return entry.name.endsWith(".svelte") ? [path] : [];
    });
  }

  it("is the cost form only: the server takes exact amounts for cost entries alone", () => {
    const users = [...svelteFiles("src/lib"), ...svelteFiles("src/routes")]
      .filter((path) => !path.endsWith("split-editor.svelte"))
      .filter((path) =>
        [
          ...readFileSync(path, "utf8").matchAll(/<SplitEditor\b[\s\S]*?\/>/g),
        ].some((tag) => /\ballowAmounts\b/.test(tag[0])),
      );
    expect(users).toEqual(["src/lib/components/costs/cost-form.svelte"]);
  });

  it("marks an unreadable field on its own", () => {
    const body = html({ shares: { u1: "abc", u2: "50" } });
    expect(body.match(/aria-invalid="true"/g)).toHaveLength(1);
  });
});
