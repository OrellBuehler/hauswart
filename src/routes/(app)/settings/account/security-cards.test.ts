import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { m } from "#lib/paraglide/messages.js";
import PasskeysCard from "./passkeys-card.svelte";
import TwoFactorCard from "./two-factor-card.svelte";

const twoFactor = (props: object) =>
  render(TwoFactorCard as never, {
    props: { username: "demo", twoFactor: props } as never,
  }).body;
const passkeys = (list: object[]) =>
  render(PasskeysCard as never, {
    props: { username: "demo", passkeys: list } as never,
  }).body;

describe("two-factor card", () => {
  it("offers to set it up while it is off", () => {
    const body = twoFactor({
      enabled: false,
      enabledAt: null,
      recoveryCodesLeft: 0,
    });
    expect(body).toContain(m.account_2fa_setup());
    expect(body).not.toContain(m.account_2fa_disable());
  });

  it("says how many recovery codes are left, also when there are none", () => {
    const on = { enabled: true, enabledAt: "2026-06-01T10:00:00.000Z" };
    expect(twoFactor({ ...on, recoveryCodesLeft: 1 })).toContain(
      m.account_recovery_left({ count: 1 }),
    );
    const none = twoFactor({ ...on, recoveryCodesLeft: 0 });
    expect(none).toContain(m.account_recovery_none_left());
    expect(none).toContain(m.account_2fa_disable());
  });
});

describe("passkeys card", () => {
  it("has an empty state, and names each passkey on its button", () => {
    expect(passkeys([])).toContain(m.account_passkeys_empty());
    const body = passkeys([
      {
        id: "p1",
        name: "Phone",
        backedUp: true,
        lastUsedAt: null,
        createdAt: "2026-06-01T10:00:00.000Z",
      },
    ]);
    expect(body).toContain(
      `aria-label="${m.account_passkeys_remove_aria({ name: "Phone" })}"`,
    );
    expect(body).toContain(m.account_passkeys_synced());
  });
});
