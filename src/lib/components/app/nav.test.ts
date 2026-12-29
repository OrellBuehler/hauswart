import { describe, expect, it } from "vitest";
import { m } from "#lib/paraglide/messages.js";
import {
  findNavItem,
  headerTitleFor,
  isMoreActive,
  isNavActive,
  mobileTabs,
  navGroups,
  showsBottomNav,
  usesFullWidth,
  visibleNavGroups,
} from "./nav";

const hrefs = (groups: ReturnType<typeof visibleNavGroups>) =>
  groups.flatMap((group) => group.items.map((item) => item.href));

describe("navigation", () => {
  it("offers the documents of a document system only to people who have one", () => {
    expect(
      hrefs(visibleNavGroups(navGroups, { documentSystem: true })),
    ).toContain("/documents");
    expect(
      hrefs(visibleNavGroups(navGroups, { documentSystem: false })),
    ).not.toContain("/documents");
  });

  it("keeps every other entry and never leaves an empty group", () => {
    const without = visibleNavGroups(navGroups, { documentSystem: false });
    const withSystem = visibleNavGroups(navGroups, { documentSystem: true });
    expect(without).toHaveLength(navGroups.length);
    expect(hrefs(withSystem).filter((href) => href !== "/documents")).toEqual(
      hrefs(without),
    );
    for (const group of without) expect(group.items.length).toBeGreaterThan(0);
  });

  it("knows the page of an entry that is hidden, so its title still shows", () => {
    expect(findNavItem("/documents")?.href).toBe("/documents");
  });
});

describe("the width of a page", () => {
  it("is the whole window for the documents, which show a preview beside the list", () => {
    expect(usesFullWidth("/documents")).toBe(true);
    expect(usesFullWidth("/documents/")).toBe(true);
  });

  it("is limited everywhere else", () => {
    for (const path of ["/", "/docs", "/docs/documents", "/inventory"]) {
      expect(usesFullWidth(path)).toBe(false);
    }
  });
});

describe("insurance", () => {
  it("sits with the finances, reachable from the sidebar and the More sheet", () => {
    const finance = navGroups.find((group) =>
      group.items.some((item) => item.href === "/costs"),
    );
    expect(finance?.items.map((item) => item.href)).toContain("/insurance");
    expect(mobileTabs.map((item) => item.href)).not.toContain("/insurance");
  });

  it("owns its detail and form pages and names them in the header", () => {
    expect(findNavItem("/insurance/4/edit")?.href).toBe("/insurance");
    expect(headerTitleFor("/insurance/new")).toBe(m.nav_insurance());
  });
});

describe("floor plan", () => {
  it("belongs to the rooms entry", () => {
    expect(findNavItem("/rooms/plan")?.href).toBe("/rooms");
  });
});

describe("garage", () => {
  it("sits in the home group right after the inventory, behind More on phones", () => {
    const home = navGroups.find((group) =>
      group.items.some((item) => item.href === "/inventory"),
    );
    const hrefs = home?.items.map((item) => item.href) ?? [];
    expect(hrefs.indexOf("/garage")).toBe(hrefs.indexOf("/inventory") + 1);
    expect(mobileTabs.map((item) => item.href)).not.toContain("/garage");
    expect(isMoreActive("/garage")).toBe(true);
    expect(isMoreActive("/garage/4")).toBe(true);
  });

  it("is named for the Garage in the sidebar and the header", () => {
    expect(findNavItem("/garage")?.label()).toBe(m.nav_garage());
    expect(m.nav_garage()).toBe("Garage");
  });

  it("owns the page of a car and names it in the header, and the inventory does not claim it", () => {
    expect(findNavItem("/garage/4")?.href).toBe("/garage");
    expect(headerTitleFor("/garage")).toBe(m.nav_garage());
    expect(headerTitleFor("/garage/4")).toBe(m.nav_garage());
    const inventory = findNavItem("/inventory");
    expect(inventory && isNavActive(inventory, "/garage/4")).toBe(false);
  });

  it("keeps the bottom bar on its pages", () => {
    expect(showsBottomNav("/garage")).toBe(true);
    expect(showsBottomNav("/garage/4")).toBe(true);
  });
});

describe("appointments", () => {
  it("sit in the overview next to the tasks, behind More on phones", () => {
    const overview = navGroups.find((group) =>
      group.items.some((item) => item.href === "/tasks"),
    );
    expect(overview?.items.map((item) => item.href)).toEqual([
      "/",
      "/tasks",
      "/appointments",
      "/activity",
    ]);
    expect(mobileTabs.map((item) => item.href)).not.toContain("/appointments");
    expect(isMoreActive("/appointments")).toBe(true);
  });

  it("own their detail pages and name them in the header", () => {
    expect(findNavItem("/appointments/4")?.href).toBe("/appointments");
    expect(headerTitleFor("/appointments/4")).toBe(m.nav_appointments());
  });
});

describe("bottom bar on phones", () => {
  it("has the four tabs of the native apps: dashboard, tasks, costs and inventory", () => {
    expect(mobileTabs.map((item) => item.href)).toEqual([
      "/",
      "/tasks",
      "/costs",
      "/inventory",
    ]);
  });

  it("names the tabs short enough for a fifth of a 360 pixel screen", () => {
    for (const item of mobileTabs) {
      expect(item.label().length, item.href).toBeLessThan(11);
    }
  });

  it("marks a tab for its pages too, and exactly one tab at a time", () => {
    const active = (pathname: string) =>
      mobileTabs.filter((item) => isNavActive(item, pathname)).length;
    for (const pathname of [
      "/",
      "/tasks",
      "/tasks/12",
      "/inventory",
      "/inventory/qr",
      "/assets/abc",
      "/d/boiler",
      "/costs",
      "/costs/balances",
    ]) {
      expect(active(pathname), pathname).toBe(1);
      expect(isMoreActive(pathname), pathname).toBe(false);
    }
  });

  it("highlights More on every page that has no tab", () => {
    for (const pathname of [
      "/docs",
      "/docs/wifi",
      "/insurance",
      "/insurance/4",
      "/garage",
      "/garage/4",
      "/rooms/5",
      "/rooms/plan",
      "/documents",
      "/defects/3",
      "/settings/account",
      "/admin/users",
      "/notifications",
      "/search",
      "/emergency",
    ]) {
      expect(isMoreActive(pathname), pathname).toBe(true);
    }
  });

  it("gives way to the save bar of a form", () => {
    for (const pathname of [
      "/tasks/new",
      "/tasks/12/edit",
      "/docs/wifi/edit",
      "/assets/new",
      "/costs/new/",
    ]) {
      expect(showsBottomNav(pathname), pathname).toBe(false);
    }
    for (const pathname of ["/", "/tasks", "/tasks/12", "/newsletter"]) {
      expect(showsBottomNav(pathname), pathname).toBe(true);
    }
  });

  it("gives way to the save bar of the quick entry of costs, and to nothing else under /costs", () => {
    for (const pathname of ["/costs/quick", "/costs/quick/"]) {
      expect(showsBottomNav(pathname), pathname).toBe(false);
    }
    for (const pathname of [
      "/costs",
      "/costs/receipts",
      "/costs/balances",
      "/costs/9",
      "/quick",
    ]) {
      expect(showsBottomNav(pathname), pathname).toBe(true);
    }
  });
});

describe("header title", () => {
  it("is the navigation entry of the page", () => {
    expect(headerTitleFor("/tasks/12")).toBe(m.nav_tasks());
    expect(headerTitleFor("/assets/abc")).toBe(m.nav_inventory());
    expect(headerTitleFor("/settings/tokens")).toBe(m.nav_settings());
    expect(headerTitleFor("/emergency")).toBe(m.nav_emergency());
  });

  it("names the pages that are reached from the header, not the app", () => {
    expect(headerTitleFor("/notifications")).toBe(m.notifications_title());
    expect(headerTitleFor("/search")).toBe(m.search_page_title());
    expect(headerTitleFor("/notifications")).not.toBe(m.app_name());
  });

  it("falls back to the name of the app", () => {
    expect(headerTitleFor("/nowhere")).toBe(m.app_name());
  });
});
