import { describe, expect, it } from "vitest";
import { createVehicle, everyDays, useMcp, type Json } from "./test-harness";

describe("tools that change the household's records", () => {
  const mcp = useMcp();
  const connect = () => mcp.connect();

  describe("save_insurance_policy", () => {
    it("creates a policy with its insurer and assets, then moves the term", async () => {
      const { ok, call } = await connect();
      await ok("save_contact", {
        name: "Muster Versicherung",
        kind: "insurance",
      });
      const car = await ok("create_asset", {
        name: "Familienauto",
        kind: "vehicle",
      });
      const made = await ok("save_insurance_policy", {
        title: "Autoversicherung",
        type: "motor_full_casco",
        insurer: "Muster Versicherung",
        policyNumber: "P-000-111",
        premiumMinor: 96_000,
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        renewal: "auto",
        cancellationNoticeMonths: 3,
        assets: ["Familienauto"],
      });
      expect(made).toMatchObject({
        title: "Autoversicherung",
        insurer: "Muster Versicherung",
        cancellationDeadline: "2026-09-30",
        assets: ["Familienauto"],
      });
      const next = await ok("save_insurance_policy", {
        policy: "P-000-111",
        endDate: "2027-12-31",
        policyNumber: null,
      });
      expect(next).toMatchObject({
        id: made.id,
        end: "2027-12-31",
        cancellationDeadline: "2027-09-30",
      });
      expect(next.policyNumber).toBeUndefined();
      expect(car.id).toBeTruthy();
      const incomplete = await call("save_insurance_policy", {
        title: "Hausrat",
      });
      expect(incomplete.text).toContain("premiumMinor is required");
      const wrong = await call("save_insurance_policy", {
        policy: made.id,
        type: "pets",
      });
      expect(wrong.text).toContain("motor_liability");
    });
  });

  describe("contacts", () => {
    it("creates and changes a contact", async () => {
      const { ok } = await connect();
      const made = await ok("save_contact", {
        name: "Sanitär Beispiel",
        kind: "installer",
        phone: "+41 00 000 00 00",
        email: "service@example.org",
      });
      expect(made).toMatchObject({
        name: "Sanitär Beispiel",
        kind: "installer",
      });
      const saved = await ok("save_contact", {
        contact: "Sanitär Beispiel",
        phone: null,
        emergency: true,
      });
      expect(saved).toMatchObject({ id: made.id, emergency: true });
      expect(saved.phone).toBeUndefined();
    });

    it("links a contact to an asset once per role and takes the link away", async () => {
      const { ok } = await connect();
      await ok("save_contact", { name: "Sanitär Beispiel" });
      await ok("create_asset", { name: "Boiler", kind: "device" });
      const link = { contact: "Sanitär Beispiel", asset: "Boiler" };
      await ok("link_contact", { ...link, role: "installer" });
      await ok("link_contact", { ...link, role: "installer" });
      expect((await ok("get_asset", { asset: "Boiler" })).contacts).toEqual([
        expect.objectContaining({
          name: "Sanitär Beispiel",
          role: "installer",
        }),
      ]);
      await ok("link_contact", { ...link, remove: true });
      expect((await ok("get_asset", { asset: "Boiler" })).contacts).toEqual([]);
    });
  });

  describe("parts", () => {
    it("creates a part with a starting stock, changes it and marks an order", async () => {
      const { ok, call } = await connect();
      const made = await ok("save_part", {
        name: "Filterkartusche",
        partNumber: "FK-100",
        stock: 2,
        minStock: 1,
        reorderQty: 3,
      });
      expect(made).toMatchObject({ name: "Filterkartusche", stock: 2 });
      const ordered = await ok("save_part", {
        part: "FK-100",
        supplier: "Beispiel Shop",
        orderedQty: 3,
      });
      expect(ordered).toMatchObject({ supplier: "Beispiel Shop", onOrder: 3 });
      const cleared = await ok("save_part", { part: "FK-100", orderedQty: 0 });
      expect(cleared.onOrder).toBeUndefined();
      const stock = await call("save_part", { part: "FK-100", stock: 5 });
      expect(stock.text).toContain("adjust_stock");
    });

    it("links a part to an asset and to a task with a quantity", async () => {
      const { ok, call, today } = await connect();
      await ok("save_part", { name: "Filterkartusche", stock: 5 });
      await ok("create_asset", { name: "Wasserfilter", kind: "device" });
      const task = await ok("create_task", {
        title: "Filter wechseln",
        trigger: everyDays(90, today),
        asset: "Wasserfilter",
      });
      await ok("link_part", { part: "Filterkartusche", asset: "Wasserfilter" });
      await ok("link_part", { part: "Filterkartusche", asset: "Wasserfilter" });
      expect((await ok("get_asset", { asset: "Wasserfilter" })).parts).toEqual([
        expect.objectContaining({ name: "Filterkartusche", stock: 5 }),
      ]);
      await ok("link_part", { part: "Filterkartusche", task: task.id });
      await ok("link_part", { part: "Filterkartusche", task: task.id, qty: 2 });
      expect((await ok("get_task", { id: task.id })).parts).toEqual([
        expect.objectContaining({ name: "Filterkartusche", qty: 2 }),
      ]);
      await ok("link_part", {
        part: "Filterkartusche",
        task: "Filter wechseln",
        remove: true,
      });
      expect((await ok("get_task", { id: task.id })).parts).toEqual([]);
      const both = await call("link_part", { part: "Filterkartusche" });
      expect(both.text).toContain("Give one of asset and task");
    });
  });

  describe("save_room", () => {
    it("creates a room and renames it", async () => {
      const { ok } = await connect();
      const made = await ok("save_room", { name: "Reduit" });
      const saved = await ok("save_room", {
        room: "Reduit",
        name: "Abstellraum",
        notes: "Unter der Treppe",
      });
      expect(saved).toMatchObject({
        id: made.id,
        name: "Abstellraum",
        notes: "Unter der Treppe",
      });
      const { rooms } = await ok("list_rooms");
      expect(rooms.map((r: Json) => r.name)).toContain("Abstellraum");
    });
  });

  describe("update_defect", () => {
    it("changes the fields passed and clears with null", async () => {
      const { ok, call } = await connect();
      await ok("save_room", { name: "Bad" });
      const defect = await ok("create_defect", {
        title: "Riss in der Fuge",
        locationDetail: "links",
        deadlineDate: "2027-03-01",
      });
      const saved = await ok("update_defect", {
        id: defect.id,
        severity: "high",
        room: "Bad",
        locationDetail: null,
        deadlineDate: null,
      });
      expect(saved).toMatchObject({ severity: "high", room: "Bad" });
      expect(saved.location).toBeUndefined();
      expect(saved.deadline).toBeUndefined();
      const empty = await call("update_defect", { id: defect.id });
      expect(empty.text).toContain("Nothing to change");
    });
  });

  describe("vehicles", () => {
    it("lists the odometer readings and removes a typed one", async () => {
      const session = await connect();
      const { ok, day } = session;
      await createVehicle(session, "Familienauto", "ZH 000000");
      await ok("record_odometer", {
        vehicle: "Familienauto",
        value: 41_000,
        date: day(-5),
      });
      const typo = await ok("record_odometer", {
        vehicle: "Familienauto",
        value: 49_000,
      });
      const before = await ok("list_odometer_readings", {
        vehicle: "zh000000",
      });
      expect(before.readings.map((r: Json) => r.value)).toEqual([
        49_000, 41_000,
      ]);
      expect(before.readings[0]).toMatchObject({
        id: typo.id,
        source: "manual",
      });
      await ok("remove_odometer_reading", { id: typo.id });
      const after = await ok("list_odometer_readings", {
        vehicle: "Familienauto",
      });
      expect(after.readings.map((r: Json) => r.value)).toEqual([41_000]);
    });

    it("refuses to remove a reading that belongs to another record", async () => {
      const session = await mcp.connect({
        scopes: ["read", "write", "costs:write"],
      });
      const { ok, call } = session;
      await createVehicle(session, "Familienauto");
      await ok("add_fuel_log", {
        vehicle: "Familienauto",
        odometer: 100,
        quantity: 30,
        amount: "50",
      });
      const { readings } = await ok("list_odometer_readings", {
        vehicle: "Familienauto",
      });
      const reply = await call("remove_odometer_reading", {
        id: readings[0].id,
      });
      expect(reply.text).toContain("Error [conflict]");
    });

    it("changes a tire set found by its season and retires it", async () => {
      const session = await connect();
      const { ok } = session;
      await createVehicle(session, "Familienauto");
      await ok("save_contact", { name: "Garage Beispiel" });
      await ok("add_tire_set", {
        vehicle: "Familienauto",
        season: "winter",
        brand: "Musterreifen",
        storageLocation: "Keller",
      });
      const saved = await ok("update_tire_set", {
        vehicle: "Familienauto",
        tireSet: "winter",
        size: "205/55 R16",
        storageLocation: null,
        storageContact: "Garage Beispiel",
      });
      expect(saved).toMatchObject({
        brand: "Musterreifen",
        size: "205/55 R16",
        storageContact: "Garage Beispiel",
      });
      expect(saved.storage).toBeUndefined();
      const retired = await ok("update_tire_set", {
        vehicle: "Familienauto",
        tireSet: saved.id,
        retired: true,
      });
      expect(retired.retired).toBe(true);
    });
  });

  describe("service log", () => {
    it("lists the entries of an asset and corrects one", async () => {
      const { ok } = await connect();
      await ok("create_asset", { name: "Boiler", kind: "device" });
      const entry = await ok("add_service_log", {
        asset: "Boiler",
        title: "Entkalkt",
        costMinor: 12_900,
        performedBy: "Hauswart",
      });
      const { entries } = await ok("list_service_log", { asset: "Boiler" });
      expect(entries).toEqual([
        expect.objectContaining({ id: entry.id, title: "Entkalkt" }),
      ]);
      const saved = await ok("update_service_log", {
        assetId: entries[0].assetId,
        id: entry.id,
        kind: "repair",
        costMinor: 14_900,
        performedBy: null,
      });
      expect(saved).toMatchObject({ kind: "repair", costMinor: 14_900 });
      expect(saved.performedBy).toBeUndefined();
    });
  });

  describe("save_hint", () => {
    it("adds a hint to an asset and changes it", async () => {
      const { ok, call } = await connect();
      await ok("create_asset", { name: "Geschirrspüler", kind: "device" });
      const made = await ok("save_hint", {
        asset: "Geschirrspüler",
        title: "Einmal im Monat heiss laufen lassen",
      });
      expect(made).toMatchObject({ asset: "Geschirrspüler", kind: "tip" });
      const saved = await ok("save_hint", {
        id: made.id,
        kind: "rule",
        text: "65 Grad, leer",
        pinned: true,
      });
      expect(saved).toMatchObject({
        kind: "rule",
        text: "65 Grad, leer",
        pinned: true,
      });
      const nowhere = await call("save_hint", { title: "Ohne Gerät" });
      expect(nowhere.text).toContain("asset is required");
    });
  });

  describe("tasks", () => {
    it("lists the completions of a task and of a person", async () => {
      const { ok, today } = await connect();
      const task = await ok("create_task", {
        title: "Pflanzen giessen",
        trigger: everyDays(7, today),
      });
      await ok("complete_task", { id: task.id });
      const { completions } = await ok("list_completions", {
        task: task.id,
        person: "me",
      });
      expect(completions).toEqual([
        expect.objectContaining({
          task: "Pflanzen giessen",
          kind: "done",
          by: "Anna",
        }),
      ]);
      await ok("undo_completion", { completionId: completions[0].id });
      expect((await ok("list_completions")).completions).toEqual([]);
      const all = await ok("list_completions", { includeRevoked: true });
      expect(all.completions[0]).toMatchObject({ revoked: true });
    });

    it("adds a preparation, makes it an order for a part and ticks it off", async () => {
      const { ok, call, day } = await connect();
      await ok("save_part", { name: "Filterkartusche" });
      const task = await ok("create_task", {
        title: "Filter wechseln",
        trigger: everyDays(90, day(20)),
      });
      const prep = await ok("save_preparation", {
        task: task.id,
        title: "Filter bestellen",
        leadDays: 14,
      });
      expect(prep).toMatchObject({ kind: "generic", leadDays: 14 });
      const order = await ok("save_preparation", {
        task: task.id,
        id: prep.id,
        part: "Filterkartusche",
        qty: 2,
      });
      expect(order).toMatchObject({ kind: "order_part", qty: 2 });
      const done = await ok("save_preparation", {
        task: task.id,
        id: prep.id,
        done: true,
      });
      expect(done.state).toBe("done");
      const shown = await ok("get_task", { id: task.id });
      expect(shown.preparations).toEqual([
        expect.objectContaining({ id: prep.id, state: "done" }),
      ]);
      const empty = await call("save_preparation", {
        task: task.id,
        id: prep.id,
      });
      expect(empty.text).toContain("Nothing to change");
    });
  });

  describe("pages", () => {
    it("lists the revisions of a page, reads one and restores it", async () => {
      const { ok } = await mcp.connect({
        scopes: ["read", "write", "docs:write"],
      });
      const page = await ok("create_page", {
        title: "Heizung",
        bodyMd: "Erste Fassung",
      });
      await ok("update_page", {
        slug: page.slug,
        rev: page.rev,
        bodyMd: "Zweite Fassung",
      });
      const { revisions } = await ok("get_page", {
        slug: page.slug,
        history: true,
      });
      expect(revisions.map((r: Json) => r.rev)).toEqual([2, 1]);
      const first = await ok("get_page", { slug: page.slug, revision: 1 });
      expect(first.bodyMd).toBe("Erste Fassung");
      const restored = await ok("restore_page_revision", {
        slug: page.slug,
        revision: 1,
      });
      expect(restored).toMatchObject({ rev: 3, bodyMd: "Erste Fassung" });
    });

    it("offers the restore with docs:write only", async () => {
      const { client } = await connect();
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).not.toContain("restore_page_revision");
    });
  });
});
