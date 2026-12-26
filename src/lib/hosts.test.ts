import { describe, expect, it } from "vitest";
import { normalizeHostEntry } from "./hosts";

describe("normalizeHostEntry", () => {
  it.each([
    ["docs.example.org", "docs.example.org"],
    ["  Docs.Example.ORG ", "docs.example.org"],
    ["docs.example.org.", "docs.example.org"],
    ["docs.example.org:8000", "docs.example.org:8000"],
    ["docs.example.org:80", "docs.example.org:80"],
    ["docs.example.org:443", "docs.example.org:443"],
    ["bücher.example.org", "xn--bcher-kva.example.org"],
    ["BÜCHER.example.org:8443", "xn--bcher-kva.example.org:8443"],
    ["192.168.1.20", "192.168.1.20"],
    ["192.168.1.20:8080", "192.168.1.20:8080"],
    ["[::1]", "[::1]"],
    ["[FD00::5]:8000", "[fd00::5]:8000"],
  ])("normalises %s", (input, expected) => {
    expect(normalizeHostEntry(input)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "https://docs.example.org",
    "docs.example.org/path",
    "user@docs.example.org",
    "docs.example.org?x=1",
    "docs.example.org#frag",
    "docs example.org",
    "docs.example.org:",
    "docs.example.org:0",
    "docs.example.org:65536",
    "docs.example.org:abc",
    "*.example.org",
    "a:b:c",
  ])("rejects %j", (input) => {
    expect(normalizeHostEntry(input)).toBeNull();
  });
});
