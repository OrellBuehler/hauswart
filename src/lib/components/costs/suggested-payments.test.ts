import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { SuggestedPayment } from "#lib/costs/balances.ts";
import SuggestedPayments from "./suggested-payments.svelte";

function payment(over: Partial<SuggestedPayment> = {}): SuggestedPayment {
  return {
    fromId: "u2",
    fromName: "Ben",
    fromOutside: false,
    toId: "u1",
    toName: "Anna",
    toOutside: false,
    amountMinor: 8000,
    canRecord: true,
    ...over,
  };
}

function html(payments: SuggestedPayment[], recording = true): string {
  return render(SuggestedPayments as never, {
    props: {
      payments,
      currency: "CHF",
      ...(recording ? { onrecord: () => {} } : {}),
    } as never,
  }).body.replace(/[\u00a0\u202f]/g, " ");
}

describe("SuggestedPayments", () => {
  it("offers to record a payment the viewer receives", () => {
    const out = html([payment()]);
    expect(out).toContain("<button");
    expect(out).not.toContain("bestätigt den Eingang");
  });

  it("says who confirms the receipt of a payment somebody else receives", () => {
    const out = html([payment({ canRecord: false })]);
    expect(out).not.toContain("<button");
    expect(out).toContain("Anna bestätigt den Eingang");
  });

  it("decides each payment on its own", () => {
    const out = html([
      payment({ toId: "u1", toName: "Anna", canRecord: true }),
      payment({ toId: "u3", toName: "Carl", canRecord: false }),
    ]);
    expect(out.match(/<button/g)).toHaveLength(1);
    expect(out).toContain("Carl bestätigt den Eingang");
    expect(out).not.toContain("Anna bestätigt den Eingang");
  });

  it("only lists the payments where nothing can be recorded", () => {
    const out = html([payment({ canRecord: false })], false);
    expect(out).not.toContain("<button");
    expect(out).not.toContain("bestätigt den Eingang");
    expect(out).toContain("CHF 80.00");
  });
});
