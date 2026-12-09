import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { emptyExchange, exchangeView } from "#lib/costs/exchange-form.ts";
import { m } from "#lib/paraglide/messages.js";
import ExchangeFields from "./exchange-fields.svelte";

const html = (payment: boolean) => {
  const draft = emptyExchange();
  const view = exchangeView(draft, {
    amountMinor: 5_000,
    currency: "EUR",
    household: "CHF",
  });
  return render(ExchangeFields as never, {
    props: {
      id: "x",
      draft,
      view,
      from: "EUR",
      to: "CHF",
      amountMinor: 5_000,
      payment,
    } as never,
  }).body;
};

describe("ExchangeFields", () => {
  it("speaks of the entry for an entry", () => {
    const body = html(false);
    expect(body).toContain(m.cost_exchange_title({ currency: "CHF" }));
    expect(body).toContain(m.cost_exchange_description());
    expect(body).toContain(m.cost_exchange_empty_hint());
    expect(body).not.toContain(m.cost_exchange_description_payment());
  });

  it("speaks of the payment for a payment between people", () => {
    const body = html(true);
    expect(body).toContain(m.cost_exchange_description_payment());
    expect(body).toContain(m.cost_exchange_empty_hint_payment());
    expect(body).not.toContain(m.cost_exchange_description());
  });
});
