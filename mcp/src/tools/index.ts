import type { Tool } from "../tool";
import { aiTaskTools } from "./ai-tasks";
import { appointmentTools } from "./appointments";
import { assetTools } from "./assets";
import { assetCareTools } from "./asset-care";
import { attachmentTools } from "./attachments";
import { listCalendarTargets } from "./calendar-targets";
import { commentTools } from "./comments";
import { contactTools } from "./contacts";
import { costBookTools } from "./cost-books";
import { costBudgetTools } from "./cost-budgets";
import { costRecurrenceTools } from "./cost-recurrences";
import { costTagTools } from "./cost-tags";
import { costTools } from "./costs";
import { defectTools } from "./defects";
import { docTools } from "./docs";
import { documentTools } from "./documents";
import { financeTools } from "./finance";
import { fuelTools } from "./fuel";
import { getStats, listNotifications, markNotificationsRead } from "./insights";
import { insuranceTools } from "./insurance";
import { noteTools } from "./notes";
import { partTools } from "./parts";
import { taskStepTools } from "./task-steps";
import { taskTools } from "./tasks";
import { tireTools } from "./tires";
import { listUpcoming } from "./upcoming";
import { getVehicleStats } from "./vehicle-stats";
import { vehicleTools } from "./vehicles";
import { whoami } from "./whoami";

/**
 * Every tool the server can offer. The server registers those whose scopes the
 * token holds, so a read-only token never sees the write tools.
 *
 * Adding a tool: write `defineTool({ name, title, description, mode, input,
 * handler })` in a file under `tools/` (see `insights.ts` for a small one), call
 * the typed client with an endpoint from `endpoints`, and add it below. Tools for
 * endpoints that do not exist yet go here once the endpoint is in the registry:
 *
 * - guest link       the guest link and what it shows
 * - iCal feed        subscribing to due dates
 *
 * Not offered on purpose: deleting records (links can be taken away, and an odometer
 * reading a person typed in can be removed to correct it), uploading files from the
 * client (a file is read with `get_attachment` and attached from a public address
 * with `attach_from_url`; so no spreadsheet import and no 3D model) and sending
 * files to the document system.
 *
 * Every description and schema here is read by the model in every conversation:
 * `server.test.ts` holds the whole list to a budget (see the README).
 */
export const tools: readonly Tool[] = [
  whoami,
  listUpcoming,
  ...taskTools,
  ...taskStepTools,
  ...attachmentTools,
  ...assetTools,
  getStats,
  listNotifications,
  markNotificationsRead,
  ...docTools,
  ...documentTools,
  ...defectTools,
  ...partTools,
  ...contactTools,
  ...commentTools,
  ...costTools,
  ...costBookTools,
  ...costTagTools,
  ...costBudgetTools,
  ...costRecurrenceTools,
  ...assetCareTools,
  ...insuranceTools,
  ...noteTools,
  ...financeTools,
  ...vehicleTools,
  getVehicleStats,
  ...fuelTools,
  ...tireTools,
  ...appointmentTools,
  listCalendarTargets,
  ...aiTaskTools,
];
