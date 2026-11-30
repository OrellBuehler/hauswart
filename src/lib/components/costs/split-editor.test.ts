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
  it("offers percent or amount only where amounts can be saved", () => {
    expect(html({})).not.toContain(m.cost_shares_by());
    const body = html({ allowAmounts: true });
    expect(body).toContain(m.cost_shares_by());
    expect(body).toContain(m.cost_shares_by_percent());
    expect(body).toContain(m.cost_shares_by_amount());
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
