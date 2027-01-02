import { describe, expect, it } from "vitest";
import { load } from "./+page";

const target = (address: string) => {
  try {
    void load({
      url: new URL(address, "http://localhost"),
    } as unknown as Parameters<typeof load>[0]);
  } catch (err) {
    return err;
  }
  return undefined;
};

describe("the address of the former quick entry", () => {
  it.each([
    ["/costs/quick", "/costs/new"],
    ["/costs/quick?book=b1", "/costs/new?book=b1"],
    ["/costs/quick?mode=receipt", "/costs/receipts/new"],
    [
      "/costs/quick?mode=receipt&kind=fuel&asset=a%201",
      "/costs/receipts/new?kind=fuel&asset=a+1",
    ],
    ["/costs/quick?mode=expense&asset=a1", "/costs/new"],
  ])("leads from %s to %s", (from, to) => {
    expect(target(from)).toMatchObject({ status: 307, location: to });
  });
});
