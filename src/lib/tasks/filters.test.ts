import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  DEFAULT_FILTERS,
  parseTaskFilters,
  taskFilterQuery,
  tasksQuery,
} from "./filters";

describe("the due filter of the task list", () => {
  const overdue = { ...DEFAULT_FILTERS, due: "overdue" as const };

  it("travels in the address and to the server", () => {
    expect(taskFilterQuery(overdue)).toBe("?due=overdue");
    expect(parseTaskFilters(new URLSearchParams("due=overdue"))).toEqual(
      overdue,
    );
    expect(tasksQuery(overdue)).toMatchObject({ due: "overdue" });
    expect(activeFilterCount(overdue)).toBe(1);
  });

  it("ignores a value it does not know", () => {
    expect(parseTaskFilters(new URLSearchParams("due=never"))).toEqual(
      DEFAULT_FILTERS,
    );
  });
});
