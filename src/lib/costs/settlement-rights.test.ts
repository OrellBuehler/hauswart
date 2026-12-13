import { describe, expect, it } from "vitest";
import { mayRecordPayment, type PaymentCaller } from "./settlement-rights";

const anna: PaymentCaller = { id: "u1", role: "member" };
const boss: PaymentCaller = { id: "u9", role: "admin" };

describe("mayRecordPayment", () => {
  it.each([
    ["the receiver", anna, { id: "u1", outside: false }, true],
    ["the one who pays", anna, { id: "u2", outside: false }, false],
    ["a bystander", anna, { id: "u3", outside: false }, false],
    [
      "any member for a receiver outside the household",
      anna,
      { id: "x1", outside: true },
      true,
    ],
    ["an administrator for a member", boss, { id: "u2", outside: false }, true],
    [
      "an administrator for somebody outside",
      boss,
      { id: "x1", outside: true },
      true,
    ],
  ] as const)("%s", (_who, caller, receiver, expected) => {
    expect(mayRecordPayment(caller, receiver)).toBe(expected);
  });
});
