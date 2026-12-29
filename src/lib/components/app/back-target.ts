import { parsePart } from "#lib/garage/parts.ts";

/** The first path segment of every page that lives in the app shell and has detail or form pages below it. */
export const SECTIONS = [
  "tasks",
  "appointments",
  "assets",
  "d",
  "inventory",
  "garage",
  "rooms",
  "plants",
  "docs",
  "documents",
  "defects",
  "parts",
  "contacts",
  "costs",
  "warranties",
  "insurance",
  "emergency",
  "activity",
] as const;

/**
 * Parents that are not a page of their own: `/assets/<id>` and `/d/<slug>` belong to the inventory,
 * which is the list of devices.
 */
const PARENT_PAGES: Record<string, string> = {
  "/assets": "/inventory",
  "/d": "/inventory",
};

/**
 * Where the arrow in the header of a phone leads from a nested page: its parent, as a real address.
 * `null` for the pages the navigation reaches directly (sections, the dashboard, settings, the
 * administration). It is a link, never `history.back()`: a page opened from a home screen shortcut or
 * a notification has no history to go back to, and going back would leave the app.
 *
 * - `/tasks/12` -> `/tasks`, `/tasks/12/edit` -> `/tasks/12`, `/tasks/new` -> `/tasks`
 * - `/assets/12` and `/d/<slug>` -> `/inventory`, `/inventory/qr` -> `/inventory`
 * - `/garage/12?part=tires` -> `/garage/12`, whose menu the part was chosen from
 * - `/garage/12` -> `/garage`, `/assets/new?kind=vehicle` -> `/garage` (a vehicle is not in the inventory)
 * - `/rooms/12/qr` -> `/rooms/12`, `/costs/inbox` -> `/costs`
 * - `/rooms/plan` -> `/rooms`, `/rooms/plan?plan=3&room=5` -> the whole plan `/rooms/plan?plan=3`
 * - `/costs/quick?mode=receipt&kind=fuel&asset=12` -> the fuel log of that car, which the form was opened from
 */
export function backTarget(pathname: string, search = ""): string | null {
  if (isNewVehicle(pathname, search)) return "/garage";
  const car = newAccessoryOf(pathname, search);
  if (car) return `/garage/${encodeURIComponent(car)}?part=accessories`;
  const fuelled = fuelReceiptOf(pathname, search);
  if (fuelled) {
    return `/garage/${encodeURIComponent(fuelled)}?part=energy#fuel-log`;
  }
  const whole = wholePlanOf(pathname, search);
  if (whole) return whole;
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  if (
    segments[0] === "garage" &&
    parsePart(new URLSearchParams(search).get("part")) !== "overview"
  ) {
    return pathname;
  }
  if (!(SECTIONS as readonly string[]).includes(segments[0]!)) return null;
  const parent = `/${segments.slice(0, -1).join("/")}`;
  return PARENT_PAGES[parent] ?? parent;
}

/** The form for a new vehicle: `/assets/new?kind=vehicle`, which belongs to the Garage. */
export function isNewVehicle(pathname: string, search: string): boolean {
  return (
    /^\/assets\/new\/?$/.test(pathname) &&
    new URLSearchParams(search).get("kind") === "vehicle"
  );
}

/** The car whose fuel receipt is being uploaded: `/costs/quick?mode=receipt&kind=fuel&asset=<id>`. */
function fuelReceiptOf(pathname: string, search: string): string | null {
  if (!/^\/costs\/quick\/?$/.test(pathname)) return null;
  const params = new URLSearchParams(search);
  if (params.get("mode") !== "receipt" || params.get("kind") !== "fuel") {
    return null;
  }
  return params.get("asset") || null;
}

/** The whole floor plan, from one room of it: `/rooms/plan?room=<id>` or `?asset=<id>`. */
function wholePlanOf(pathname: string, search: string): string | null {
  if (!/^\/rooms\/plan\/?$/.test(pathname)) return null;
  const params = new URLSearchParams(search);
  if (!params.get("room") && !params.get("asset")) return null;
  const plan = params.get("plan");
  return plan ? `/rooms/plan?${new URLSearchParams({ plan })}` : "/rooms/plan";
}

/** The vehicle a new accessory is for: `/assets/new?vehicle=<id>`, opened from that car's accessories. */
function newAccessoryOf(pathname: string, search: string): string | null {
  if (!/^\/assets\/new\/?$/.test(pathname)) return null;
  return new URLSearchParams(search).get("vehicle") || null;
}
