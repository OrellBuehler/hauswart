import { describe, expect, it } from "vitest";
import {
  isTap,
  resolvePick,
  TAP_MAX_MS,
  TAP_SLOP_PX,
  type PointerSample,
} from "./pick";

const at = (
  x: number,
  y: number,
  time: number,
  pointerType = "mouse",
): PointerSample => ({ x, y, time, pointerType });

describe("isTap", () => {
  it.each<[string, PointerSample, PointerSample, boolean]>([
    ["a click in place", at(10, 10, 0), at(10, 10, 90), true],
    ["a small wobble of a mouse", at(10, 10, 0), at(13, 12, 120), true],
    [
      "a drag of a mouse",
      at(10, 10, 0),
      at(10 + TAP_SLOP_PX.mouse + 1, 10, 100),
      false,
    ],
    [
      "a touch may wobble more than a mouse",
      at(10, 10, 0, "touch"),
      at(10 + TAP_SLOP_PX.mouse + 2, 10, 100, "touch"),
      true,
    ],
    [
      "a swipe of a finger",
      at(10, 10, 0, "touch"),
      at(10, 10 + TAP_SLOP_PX.touch + 1, 100, "touch"),
      false,
    ],
    ["a long press in place", at(10, 10, 0), at(10, 10, TAP_MAX_MS + 1), false],
    ["the longest tap", at(10, 10, 0), at(10, 10, TAP_MAX_MS), true],
    [
      "an unknown pointer takes the touch slop",
      at(0, 0, 0, "other"),
      at(8, 0, 50, "other"),
      true,
    ],
  ])("%s", (_name, down, up, expected) => {
    expect(isTap(down, up)).toBe(expected);
  });
});

describe("resolvePick", () => {
  it("takes the nearest node that has a part", () => {
    expect(
      resolvePick(
        [null, "Wheel_FL_Tire", "Wheel_FL", "Car"],
        new Set(["Wheel_FL", "Car"]),
      ),
    ).toBe("Wheel_FL");
  });

  it("takes the mesh itself when it has a part", () => {
    expect(resolvePick(["Body", "Car"], new Set(["Body", "Car"]))).toBe("Body");
  });

  it("takes the nearest named node when none has a part", () => {
    expect(resolvePick([null, "Mirror", "Car"], new Set())).toBe("Mirror");
    expect(resolvePick(["Mirror", "Car"], new Set(["Other"]))).toBe("Mirror");
  });

  it("prefers a node with a part further up over a nearer one without", () => {
    expect(resolvePick(["Tire", "Wheel"], new Set(["Wheel"]))).toBe("Wheel");
  });

  it("is null when nothing has a name", () => {
    expect(resolvePick([], new Set(["A"]))).toBeNull();
    expect(resolvePick([null, null], new Set(["A"]))).toBeNull();
  });
});
