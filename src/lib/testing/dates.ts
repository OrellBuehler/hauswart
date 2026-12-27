import { addDays, todayIn } from "#lib/dates.ts";

/** Today in the household zone plus `offset` days, for tests that go through the real clock. */
export const today = (offset = 0): string =>
  addDays(
    todayIn(process.env.HAUSWART_TZ ?? "Europe/Zurich", Date.now()),
    offset,
  );
