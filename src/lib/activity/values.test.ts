import { describe, expect, it } from "vitest";
import {
  AI_TASK_KINDS,
  AI_TASK_STATUSES,
  APPOINTMENT_STATUSES,
  ASSET_CONTACT_ROLES,
  ASSET_KINDS,
  ASSET_NOTE_STATUSES,
  ASSIGN_MODES,
  COMPLETION_KINDS,
  CONTACT_KINDS,
  COST_BUDGET_PERIODS,
  COST_CATEGORIES,
  COST_DEDUCTIBLE,
  COST_RECURRENCE_FREQUENCIES,
  COST_SPLIT_MODES,
  COST_TAG_COLORS,
  DEFECT_DEADLINE_SOURCES,
  DEFECT_SEVERITIES,
  DEFECT_STATUSES,
  DOC_SECTIONS,
  DOCUMENT_LINK_ROLES,
  FEED_SCOPES,
  FUEL_UNITS,
  GUEST_SECTIONS,
  HINT_KINDS,
  INSURANCE_PREMIUM_PERIODS,
  INSURANCE_RENEWALS,
  INSURANCE_TYPES,
  NOTIFY_MODES,
  ODOMETER_UNITS,
  PART_MOVEMENT_REASONS,
  PREPARATION_KINDS,
  ROTATION_STRATEGIES,
  SERVICE_LOG_KINDS,
  TASK_CATEGORIES,
  TASK_PRIORITIES,
  TIRE_SEASONS,
  USER_LOCALES,
  VEHICLE_FUEL_TYPES,
} from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";
import choices from "./choices.json" with { type: "json" };
import { whatHappened, whoDidIt } from "./labels.ts";
import { fieldLabel, isLongText, valueText } from "./values.ts";

const enums: Record<keyof typeof choices, readonly string[]> = {
  "asset.kind": ASSET_KINDS,
  "asset.fuelType": VEHICLE_FUEL_TYPES,
  "asset.odometerUnit": ODOMETER_UNITS,
  "asset.contacts": ASSET_CONTACT_ROLES,
  "asset_note.status": ASSET_NOTE_STATUSES,
  "asset_hint.kind": HINT_KINDS,
  "service_log.kind": SERVICE_LOG_KINDS,
  "tire_set.season": TIRE_SEASONS,
  "fuel_log.unit": FUEL_UNITS,
  "task.category": TASK_CATEGORIES,
  "task.priority": TASK_PRIORITIES,
  "task.assignMode": ASSIGN_MODES,
  "task.rotationStrategy": ROTATION_STRATEGIES,
  "task.notifyMode": NOTIFY_MODES,
  "task_preparation.kind": PREPARATION_KINDS,
  "task_completion.kind": COMPLETION_KINDS,
  "appointment.status": APPOINTMENT_STATUSES,
  "contact.kind": CONTACT_KINDS,
  "defect.status": DEFECT_STATUSES,
  "defect.severity": DEFECT_SEVERITIES,
  "defect.deadlineSource": DEFECT_DEADLINE_SOURCES,
  "part_movement.reason": PART_MOVEMENT_REASONS,
  "doc_page.section": DOC_SECTIONS,
  "document_link.role": DOCUMENT_LINK_ROLES,
  "insurance_policy.type": INSURANCE_TYPES,
  "insurance_policy.premiumPeriod": INSURANCE_PREMIUM_PERIODS,
  "insurance_policy.renewal": INSURANCE_RENEWALS,
  "cost_book.defaultSplitMode": COST_SPLIT_MODES,
  "cost_entry.category": COST_CATEGORIES,
  "cost_entry.splitMode": COST_SPLIT_MODES,
  "cost_entry.deductible": COST_DEDUCTIBLE,
  "cost_tag.color": COST_TAG_COLORS,
  "cost_budget.category": COST_CATEGORIES,
  "cost_budget.period": COST_BUDGET_PERIODS,
  "cost_recurrence.frequency": COST_RECURRENCE_FREQUENCIES,
  "cost_recurrence.category": COST_CATEGORIES,
  "cost_recurrence.splitMode": COST_SPLIT_MODES,
  "cost_recurrence.deductible": COST_DEDUCTIBLE,
  "receipt.kind": AI_TASK_KINDS,
  "receipt.status": AI_TASK_STATUSES,
  "calendar_feed.scope": FEED_SCOPES,
  "calendar_feed.locale": USER_LOCALES,
  "guest_link.sections": GUEST_SECTIONS,
  "guest_link.locale": USER_LOCALES,
};

const text = (
  entity: string,
  field: string,
  type: string,
  value: string,
  more: { label?: string; currency?: string } = {},
) =>
  valueText(
    entity,
    { field, type: type as "text" },
    { value, label: more.label ?? null, currency: more.currency ?? null },
    "Europe/Zurich",
  );

describe("the values of the activity log", () => {
  it("has a word for every choice", () => {
    for (const [name, values] of Object.entries(enums)) {
      const prefix = choices[name as keyof typeof choices];
      for (const value of values)
        expect(m, `${name} ${value}`).toHaveProperty(
          `${prefix}_${value.toLowerCase()}`,
        );
    }
  });

  it("says a value as the rest of the app does", () => {
    expect(text("asset", "name", "text", "Ofen")).toBe("Ofen");
    expect(text("asset", "kind", "choice", "plant")).toBe("Pflanze");
    expect(text("fuel_log", "unit", "choice", "kWh")).toBe(
      "Kilowattstunden (kWh)",
    );
    expect(text("asset", "roomId", "reference", "x", { label: "Küche" })).toBe(
      "Küche",
    );
    expect(text("asset", "roomId", "reference", "x")).toBe(
      "gelöschter Eintrag",
    );
    expect(
      text("cost_entry", "amountMinor", "money", "1250", { currency: "CHF" }),
    ).toMatch(/^CHF\s12\.50$/);
    expect(
      text("cost_entry", "shares", "share", "3333", { label: "Anna" }),
    ).toBe("Anna: 33.33 %");
    expect(text("part", "stockCount", "number", "2.5")).toBe("2.5");
    expect(text("contact", "emergency", "boolean", "true")).toBe("Ja");
    expect(text("defect", "fixedOn", "date", "2026-01-02")).toBe("02.01.2026");
    expect(
      text("part", "orderedAt", "instant", "2026-01-02T23:30:00.000Z"),
    ).toBe("03.01.2026, 00:30");
    expect(
      text(
        "task",
        "trigger",
        "json",
        '{"anchor":"completion","every":3,"startDate":"2026-01-01","type":"interval","unit":"month","v":1}',
      ),
    ).toMatch(/3 Monate/);
    // From a version with another format of schedules.
    expect(text("task", "trigger", "json", '{"type":"moon"}')).toBe("geändert");
  });

  it("knows a word for what a newer server adds", () => {
    expect(fieldLabel("amountMinor")).toBe("Betrag");
    expect(fieldLabel("somethingNew")).toBe("Weitere Angabe");
    expect(text("asset", "somethingNew", "choice", "x")).toBe("x");
  });

  it("puts long texts below each other", () => {
    const change = (value: string, type: "text" | "json" = "text") => ({
      type,
      before: [],
      after: [{ value, label: null, currency: null }],
    });
    expect(isLongText(change("kurz"))).toBe(false);
    expect(isLongText(change("zwei\nZeilen"))).toBe(true);
    expect(isLongText(change("x".repeat(81)))).toBe(true);
    expect(isLongText(change("x".repeat(81), "json"))).toBe(false);
  });
});

describe("the words of an entry", () => {
  const kind = (value: string) => [
    {
      field: "kind",
      type: "choice" as const,
      before: [],
      after: [{ value, label: null, currency: null }],
      cut: false,
    },
  ];

  it("says what happened", () => {
    expect(
      whatHappened({ action: "deleted", entityType: "asset", changes: [] }),
    ).toBe("Gerät gelöscht");
    for (const [value, words] of [
      ["done", "Aufgabe erledigt"],
      ["skipped", "Aufgabe übersprungen"],
    ])
      expect(
        whatHappened({
          action: "created",
          entityType: "task_completion",
          changes: kind(value),
        }),
      ).toBe(words);
    expect(
      whatHappened({
        action: "undone",
        entityType: "task_completion",
        changes: [],
      }),
    ).toBe("Erledigung zurückgenommen");
  });

  it("says who did it and how", () => {
    const actor = { id: "a", displayName: "Anna" };
    expect(whoDidIt({ actor, source: "web", tokenName: null })).toBe("Anna");
    expect(whoDidIt({ actor, source: "assistant", tokenName: null })).toBe(
      "Anna · Assistent",
    );
    expect(whoDidIt({ actor, source: "app", tokenName: "Telefon" })).toBe(
      "Anna · App «Telefon»",
    );
    expect(
      whoDidIt({ actor: null, source: "automation", tokenName: null }),
    ).toBe("hauswart · Automatisch");
    expect(whoDidIt({ actor: null, source: "web", tokenName: null })).toBe(
      "Unbekannt",
    );
  });
});
