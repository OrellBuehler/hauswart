import { describe, expect, it } from "vitest";
import { appSignInLink, isAppSignInHash } from "./app-sign-in";

describe("app sign-in link", () => {
  it("is the address the apps read (ConnectStoreTest has the same one)", () => {
    expect(
      appSignInLink("https://home.example.org", "Ab3_-Ab3_-Ab3_-Ab3_-Ab"),
    ).toBe("https://home.example.org/login#app=Ab3_-Ab3_-Ab3_-Ab3_-Ab");
  });

  it("is recognised by the login page", () => {
    const link = new URL(appSignInLink("http://192.0.2.5:3000", "x"));
    expect(isAppSignInHash(link.hash)).toBe(true);
    expect(isAppSignInHash("")).toBe(false);
    expect(isAppSignInHash("#other")).toBe(false);
  });
});
