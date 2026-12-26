import { z } from "zod";
import { dateSchema } from "./common";

export const syncStateSchema = z
  .object({
    today: dateSchema.describe(
      "Today in the household's time zone, the day the date-dependent topics were worked out for.",
    ),
    topics: z
      .record(z.string(), z.string())
      .describe(
        "One opaque token per topic (`SYNC_TOPICS`: household, tasks, appointments, assets, rooms, contacts, defects, parts, costs, docs, documents, insurance, vehicles, notifications, floorPlans). A token is equal to an earlier one exactly when nothing a screen of that topic shows changed in between (a client compares, never parses). A newer server may add topics; read the record, not a fixed list.",
      ),
  })
  .meta({ id: "SyncState" });
