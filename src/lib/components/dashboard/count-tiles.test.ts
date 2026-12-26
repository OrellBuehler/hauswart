import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import CountTiles from "./count-tiles.svelte";

const tiles = (preparations: number) =>
  render(CountTiles as never, {
    props: {
      counts: { overdue: 2, today: 0, thisWeek: 1, preparations },
      preparationsId: "prep",
    } as never,
  }).body;

const hrefs = (body: string) =>
  [...body.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((match) => match[1]);

describe("the counts of the dashboard", () => {
  it("link to the task list with the same tasks, the preparations to their section", () => {
    expect(hrefs(tiles(1))).toEqual([
      expect.stringMatching(/tasks\?due=overdue$/),
      expect.stringMatching(/tasks\?due=today$/),
      expect.stringMatching(/tasks\?due=thisWeek$/),
      "#prep",
    ]);
  });

  it("do not link to a section that is not there", () => {
    expect(hrefs(tiles(0))).toHaveLength(3);
  });
});
