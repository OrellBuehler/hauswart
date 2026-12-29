import { beforeEach, describe, expect, it } from "vitest";
import type {
  CostForecast,
  CostForecastItem,
} from "#lib/api/schemas/cost-forecast.ts";
import { addDays, addMonths } from "#lib/dates.ts";
import { createCaller } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { saveConnection, upsertFinanceBillTask } from "#lib/testing/core.ts";
import { useTestDB } from "#lib/testing/db.ts";

describe("cost forecast API", () => {
  useTestDB();

  let call: ReturnType<typeof createCaller>;
  let userId: string;
  let today: string;

  beforeEach(async () => {
    const user = await createTestUser({ displayName: "Anna" });
    userId = user.id;
    call = createCaller({ session: loginTestUser(user).token });
    today = (await forecast()).from;
  });

  const forecast = async () =>
    (await call("GET", "/api/v1/costs/forecast")).body as CostForecast;
  const post = async (path: string, json: object) => {
    const r = await call("POST", `/api/v1/${path}`, { json });
    expect(r.res.status, JSON.stringify(r.body)).toBeLessThan(300);
    return r.body as { id: string };
  };
  const cost = (daysAgo: number, json: object) =>
    post("costs", {
      date: addDays(today, -daysAgo),
      splitMode: "none",
      ...json,
    });
  const monthly = (json: object = {}) =>
    post("cost-recurrences", {
      title: "Internet",
      payee: "Muster Telekom",
      amountMinor: 5000,
      category: "subscriptions",
      frequency: "monthly",
      startDate: addDays(today, 1),
      ...json,
    });
  const policy = (json: object = {}) =>
    post("insurance-policies", {
      title: "Hausrat",
      type: "household",
      premiumMinor: 48000,
      premiumPeriod: "annual",
      startDate: addMonths(addDays(today, 40), -36),
      ...json,
    });
  const task = (json: object = {}) =>
    post("tasks", {
      title: "Boiler entkalken",
      category: "maintenance",
      trigger: {
        v: 1,
        type: "one_off",
        date: addDays(today, 60),
      },
      ...json,
    });
  const asset = (json: object = {}) =>
    post("assets", { name: "Kühlschrank", kind: "device", ...json });
  const one = (f: CostForecast, source: string): CostForecastItem => {
    const found = f.items.filter((i) => i.source === source);
    expect(found, source).toHaveLength(1);
    return found[0]!;
  };
  const choose = (source: string, ref: string, choice: string | null) =>
    call("PUT", "/api/v1/costs/forecast/choices", {
      json: { source, ref, choice },
    });

  it("covers a year from today and is empty without anything to pay", async () => {
    const f = await forecast();
    expect(f.to).toBe(addDays(addMonths(f.from, 12), -1));
    expect(f).toMatchObject({
      certainMinor: 0,
      estimatedMinor: 0,
      possibleMinor: 0,
      areas: [],
      items: [],
      assetsWithoutDate: [],
      currency: "CHF",
    });
    expect(f.months[0]!.from).toBe(f.from);
    expect(f.months.at(-1)!.to).toBe(f.to);
    expect(f.months.length).toBeGreaterThanOrEqual(12);
  });

  it("counts a recurring cost on each of its days, and not a paused one", async () => {
    await monthly();
    await monthly({ title: "Alt", active: false });
    const f = await forecast();
    const item = one(f, "recurring");
    expect(item).toMatchObject({
      state: "counted",
      area: "regular",
      basis: "fixed",
      amountMinor: 5000,
      totalMinor: 60000,
    });
    expect(item.payments).toHaveLength(12);
    expect(item.payments.every((p) => p.certain)).toBe(true);
    expect(f.certainMinor).toBe(60000);
    expect(f.estimatedMinor).toBe(0);
    expect(f.areas).toEqual([
      { area: "regular", certainMinor: 60000, estimatedMinor: 0 },
    ]);
    expect(f.months.reduce((sum, m) => sum + m.certainMinor, 0)).toBe(60000);
  });

  it("shows what is no expense and what is in another currency without counting it", async () => {
    await monthly({ title: "Amortisation", category: "mortgage_principal" });
    await monthly({ title: "Hosting", currency: "EUR" });
    const f = await forecast();
    expect(f.items.map((i) => i.state).sort()).toEqual([
      "not_expense",
      "other_currency",
    ]);
    expect(f.certainMinor + f.estimatedMinor).toBe(0);
  });

  it("counts only what the household bears in a book with people from outside", async () => {
    const book = await post("cost-books", {
      name: "Ferienhaus",
      participants: [{ userId }, { name: "Clara" }],
    });
    await monthly({ bookId: book.id, splitMode: "equal" });
    expect(one(await forecast(), "recurring")).toMatchObject({
      amountMinor: 2500,
      totalMinor: 30000,
    });
  });

  it("takes a premium as known within its term and as a guess after it", async () => {
    await policy({
      premiumPeriod: "quarterly",
      premiumMinor: 12000,
      endDate: addDays(today, 150),
      renewal: "auto",
    });
    const item = one(await forecast(), "insurance");
    expect(item.payments.map((p) => p.certain)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(item).toMatchObject({ area: "insurance", totalMinor: 48000 });
  });

  it("stops with a policy that does not renew", async () => {
    await policy({
      premiumPeriod: "quarterly",
      premiumMinor: 12000,
      endDate: addDays(today, 60),
      renewal: "fixed",
    });
    expect(one(await forecast(), "insurance").payments).toHaveLength(1);
  });

  it("does not expect a premium that was paid some days early", async () => {
    await policy();
    expect(one(await forecast(), "insurance").payments).toHaveLength(1);
    await cost(2, {
      title: "Hausratversicherung",
      amountMinor: 48000,
      category: "insurance",
    });
    expect((await forecast()).items).toEqual([]);
  });

  it("finds a payment that repeats in the booked entries", async () => {
    for (const [ago, title] of [
      [280, "Akonto Q1"],
      [189, "Akonto Q2"],
      [98, "Akonto Q3"],
      [7, "Akonto Q4"],
    ] as const) {
      await cost(ago, {
        title,
        payee: "Stockwerk Muster",
        amountMinor: 120000,
        category: "utilities",
      });
    }
    // Everyday spending and what happened once are no payment that repeats.
    for (const ago of [70, 40, 10])
      await cost(ago, {
        title: "Einkauf",
        amountMinor: 9000,
        category: "groceries",
      });
    await cost(20, { title: "Zoll", amountMinor: 4000, category: "other" });
    const f = await forecast();
    const item = one(f, "history");
    expect(item).toMatchObject({
      title: "Akonto Q4",
      payee: "Stockwerk Muster",
      area: "regular",
      state: "counted",
      basis: "past_payments",
      basedOn: 4,
      amountMinor: 120000,
    });
    expect(item.payments).toHaveLength(4);
    expect(item.payments.every((p) => !p.certain)).toBe(true);
    expect(item.entryId).not.toBeNull();
    expect(f.estimatedMinor).toBe(480000);
  });

  it("expects nothing more for a policy that is over", async () => {
    for (const ago of [325, 690])
      await cost(ago, {
        title: "Prämie Hausrat",
        amountMinor: 48000,
        category: "insurance",
      });
    expect((await forecast()).items).toHaveLength(1);
    const { id } = await policy();
    await call("PATCH", `/api/v1/insurance-policies/${id}`, {
      json: { archived: true },
    });
    expect((await forecast()).items).toEqual([]);
  });

  it("counts one payment once when a policy, a recurring cost and past entries know it", async () => {
    const recurring = await monthly({
      title: "Hausratversicherung",
      payee: "Muster Versicherung",
      amountMinor: 48000,
      category: "insurance",
      frequency: "yearly",
      startDate: addDays(today, 40),
    });
    const insured = await policy();
    for (const ago of [325, 690])
      await cost(ago, {
        title: "Prämie Hausrat",
        payee: "Muster Versicherung",
        amountMinor: 47000,
        category: "insurance",
      });
    let f = await forecast();
    expect(f.certainMinor + f.estimatedMinor).toBe(48000);
    expect(one(f, "insurance")).toMatchObject({
      state: "duplicate",
      duplicateOf: {
        source: "recurring",
        ref: recurring.id,
        title: "Hausratversicherung",
      },
    });
    expect(one(f, "history").state).toBe("duplicate");

    // The household knows better.
    expect((await choose("insurance", insured.id, "include")).body).toEqual({
      source: "insurance",
      ref: insured.id,
      choice: "include",
    });
    f = await forecast();
    expect(one(f, "insurance")).toMatchObject({
      state: "counted",
      choice: "include",
      duplicateOf: null,
    });
    expect(f.certainMinor + f.estimatedMinor).toBe(96000);
    await choose("insurance", insured.id, null);
    expect(one(await forecast(), "insurance").state).toBe("duplicate");
  });

  it("leaves out what the household left out, also what is the same payment", async () => {
    const recurring = await monthly({
      title: "Hausratversicherung",
      amountMinor: 48000,
      category: "insurance",
      frequency: "yearly",
    });
    await policy();
    await choose("recurring", recurring.id, "exclude");
    await choose("recurring", recurring.id, "exclude");
    const f = await forecast();
    expect(one(f, "recurring")).toMatchObject({
      state: "excluded",
      choice: "exclude",
    });
    expect(one(f, "insurance").state).toBe("duplicate");
    expect(f.certainMinor).toBe(0);
  });

  it("puts the amount of a bill in the place of the payment it is for", async () => {
    const connection = await saveConnection({}, "kept", userId, {
      baseUrl: "https://finance.example.org",
      token: "kept_example-token",
      allowInsecureTls: false,
    });
    const bill = (json: object) =>
      upsertFinanceBillTask(
        {},
        {
          connectionId: connection.id,
          kind: "kept",
          ownerId: userId,
          billId: "b1",
          title: "Stockwerk Muster: Akonto",
          dueDate: addDays(today, 90),
          status: "open",
          amountMinor: 125000,
          currency: "CHF",
          url: null,
          ...json,
        },
      );
    for (const ago of [280, 189, 98, 7])
      await cost(ago, {
        title: "Akonto",
        payee: "Stockwerk Muster",
        amountMinor: 120000,
        category: "utilities",
      });
    const { taskId } = await bill({});
    expect((await call("GET", `/api/v1/tasks/${taskId}`)).body).toMatchObject({
      expectedCostMinor: 125000,
      expectedCostCurrency: "CHF",
    });
    let f = await forecast();
    expect(one(f, "bill")).toMatchObject({
      state: "duplicate",
      duplicateOf: { source: "history" },
    });
    expect(one(f, "history").payments[0]).toEqual({
      date: addDays(today, 90),
      amountMinor: 125000,
      certain: true,
    });
    expect(f).toMatchObject({ certainMinor: 125000, estimatedMinor: 360000 });

    // A bill for something else counts by itself, a paid one is over.
    await bill({
      billId: "b2",
      title: "Muster Sanitär",
      amountMinor: 30000,
      dueDate: addDays(today, -3),
    });
    f = await forecast();
    expect(
      f.items.find((i) => i.source === "bill" && i.state === "counted"),
    ).toMatchObject({
      area: "bills",
      basis: "fixed",
      payments: [{ date: today, amountMinor: 30000, certain: true }],
    });
    await bill({ status: "paid" });
    expect(one(await forecast(), "history").payments[0]!.certain).toBe(false);
  });

  it("takes what a task is expected to cost, in the household's currency unless said", async () => {
    const id = (await task({ expectedCostMinor: 25000 })).id;
    await task({ title: "Lüftung reinigen" });
    await task({ title: "Fenster putzen", expectedCostMinor: 0 });
    const f = await forecast();
    expect(one(f, "task")).toMatchObject({
      ref: id,
      area: "maintenance",
      basis: "expected",
      amountMinor: 25000,
      currency: "CHF",
      payments: [
        { date: addDays(today, 60), amountMinor: 25000, certain: false },
      ],
    });
    expect((await call("GET", `/api/v1/tasks/${id}`)).body).toMatchObject({
      expectedCostMinor: 25000,
      expectedCostCurrency: "CHF",
    });
    const cleared = await call("PATCH", `/api/v1/tasks/${id}`, {
      json: { expectedCostMinor: null },
    });
    expect(cleared.body).toMatchObject({
      expectedCostMinor: null,
      expectedCostCurrency: null,
    });
    expect((await forecast()).items).toEqual([]);
  });

  it("goes by what a task cost before, else by the parts to buy", async () => {
    const boiler = await asset({ name: "Boiler" });
    const yearly = {
      v: 1,
      type: "interval",
      every: 6,
      unit: "month",
      anchor: "completion",
      startDate: addDays(today, 10),
    };
    const serviced = await task({ assetId: boiler.id, trigger: yearly });
    const done = await call("POST", `/api/v1/tasks/${serviced.id}/complete`, {
      json: { serviceLog: { kind: "maintenance", costMinor: 18000 } },
    });
    expect(done.res.status, JSON.stringify(done.body)).toBe(201);
    let item = one(await forecast(), "task");
    expect(item).toMatchObject({
      basis: "past_costs",
      basedOn: 1,
      amountMinor: 18000,
      assetName: "Boiler",
    });
    expect(item.payments).toHaveLength(1);

    const filters = await task({ title: "Filter wechseln", trigger: yearly });
    const part = await post("parts", {
      name: "Filter",
      unitPriceMinor: 3000,
      stockCount: 1,
    });
    await post(`tasks/${filters.id}/parts`, { partId: part.id });
    item = (await forecast()).items.find((i) => i.ref === filters.id)!;
    // The one in stock is enough for the first time.
    expect(item).toMatchObject({ basis: "parts", totalMinor: 3000 });
    expect(item.payments).toEqual([
      {
        date: addMonths(addDays(today, 10), 6),
        amountMinor: 3000,
        certain: false,
      },
    ]);
  });

  it("expects devices at the end of their life to be replaced", async () => {
    const soon = await asset({
      installedDate: addDays(addMonths(today, -120), 30),
      replacementCostMinor: 150000,
    });
    const old = await asset({
      name: "Geschirrspüler",
      purchaseDate: addMonths(today, -200),
    });
    await cost(700, {
      title: "Geschirrspüler",
      amountMinor: 90000,
      category: "purchase",
      assetId: old.id,
    });
    const undated = await asset({ name: "Waschmaschine" });
    await asset({ name: "Sofa", purchaseDate: addMonths(today, -300) });
    await asset({ name: "Backofen", purchaseDate: addMonths(today, -12) });
    const unknown = await asset({
      name: "Teppich",
      expectedLifeYears: 5,
      purchaseDate: addDays(addMonths(today, -60), 5),
    });

    const f = await forecast();
    const line = (id: string) => f.items.find((i) => i.ref === id);
    expect(f.items).toHaveLength(3);
    expect(line(soon.id)).toMatchObject({
      source: "replacement",
      area: "replacement",
      state: "counted",
      basis: "expected",
      amountMinor: 150000,
      life: { years: 10, entered: false },
    });
    expect(line(soon.id)!.payments[0]!.certain).toBe(false);
    expect(line(old.id)).toMatchObject({
      state: "possible",
      basis: "purchase_price",
      amountMinor: 90000,
      payments: [],
      totalMinor: 0,
    });
    expect(line(unknown.id)).toMatchObject({
      state: "no_amount",
      life: { years: 5, entered: true },
    });
    expect(f).toMatchObject({ estimatedMinor: 150000, possibleMinor: 90000 });
    expect(f.assetsWithoutDate).toEqual([
      { id: undated.id, name: "Waschmaschine" },
    ]);
    expect(
      (await call("GET", `/api/v1/assets/${undated.id}`)).body,
    ).toMatchObject({
      usualLifeYears: 15,
      expectedLifeYears: null,
      replacementCostMinor: null,
    });

    // While it is under warranty nobody buys a new one.
    await call("PATCH", `/api/v1/assets/${soon.id}`, {
      json: { warrantyUntil: addMonths(today, 13) },
    });
    expect((await forecast()).estimatedMinor).toBe(0);
  });

  it("replaces the estimate by the task to buy a new one", async () => {
    const old = await asset({
      installedDate: addDays(addMonths(today, -120), 30),
      replacementCostMinor: 150000,
    });
    await task({
      title: "Neuen Kühlschrank kaufen",
      assetId: old.id,
      expectedCostMinor: 180000,
    });
    const f = await forecast();
    expect(one(f, "replacement").state).toBe("duplicate");
    expect(f.estimatedMinor).toBe(180000);
  });

  it("asks for costs:write to decide and for read to look", async () => {
    const { token } = createTestToken({ id: userId }, { scopes: ["read"] });
    const reader = createCaller({ bearer: token });
    expect((await reader("GET", "/api/v1/costs/forecast")).res.status).toBe(
      200,
    );
    const refused = await reader("PUT", "/api/v1/costs/forecast/choices", {
      json: { source: "task", ref: "x", choice: "exclude" },
    });
    expect(refused.res.status).toBe(403);
  });
});
