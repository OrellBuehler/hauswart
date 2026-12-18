import { addDays, weekday } from "#lib/dates.ts";
import type {
  CalendarTrigger,
  CounterDeltaTrigger,
  HaCalendarTrigger,
  IntervalTrigger,
  KeptBillTrigger,
  MinPerPeriodTrigger,
  OneOffTrigger,
  StateConditionTrigger,
  Trigger,
  TriggerType,
  WarrantyTrigger,
} from "#lib/tasks/engine/types.ts";

/** An auto-complete rule while it is being edited: the entity and thresholds may still be missing. */
export type AutoCompleteRuleDraft =
  | {
      type: "counter_reset";
      entityId: string;
      minDrop?: number | undefined;
    }
  | {
      type: "state_change";
      entityId: string;
      to: string;
      from?: string | undefined;
    };

/** A trigger while it is being edited: the discriminant is always set, every other field may still be missing. */
type Draft<T extends { type: string; v: 1 }> = Pick<T, "type" | "v"> &
  Partial<Omit<T, "type" | "v" | "autoComplete">> & {
    autoComplete?: AutoCompleteRuleDraft[] | undefined;
  };

export type IntervalDraft = Draft<IntervalTrigger>;
export type CalendarDraft = Draft<CalendarTrigger>;
export type MinPerPeriodDraft = Draft<MinPerPeriodTrigger>;
export type OneOffDraft = Draft<OneOffTrigger>;
export type CounterDeltaDraft = Draft<CounterDeltaTrigger>;
export type StateConditionDraft = Omit<
  Draft<StateConditionTrigger>,
  "estimateFrom"
> & {
  estimateFrom?:
    | {
        entityId: string;
        target?: number | undefined;
        direction: "down" | "up";
      }
    | undefined;
};
export type HaCalendarDraft = Draft<HaCalendarTrigger>;
export type WarrantyDraft = Draft<WarrantyTrigger>;

export type TriggerDraft =
  | IntervalDraft
  | CalendarDraft
  | MinPerPeriodDraft
  | OneOffDraft
  | CounterDeltaDraft
  | StateConditionDraft
  | HaCalendarDraft
  | WarrantyDraft
  | KeptBillTrigger;

/** Triggers a signal can complete by itself: every recurring one. */
export type AutoCompleteDraft =
  | IntervalDraft
  | CalendarDraft
  | MinPerPeriodDraft
  | CounterDeltaDraft
  | StateConditionDraft
  | HaCalendarDraft;

export function hasAutoComplete(
  trigger: TriggerDraft,
): trigger is AutoCompleteDraft {
  return (
    trigger.type !== "one_off" &&
    trigger.type !== "warranty" &&
    trigger.type !== "kept_bill"
  );
}

/** In the order of the picker: what most tasks need first, the types that need Home Assistant last. */
export const EDITABLE_TYPES: TriggerType[] = [
  "interval",
  "calendar",
  "one_off",
  "min_per_period",
  "warranty",
  "counter_delta",
  "state_condition",
  "ha_calendar",
];

/** Types that need a Home Assistant connection to deliver readings. */
export const ADVANCED_TYPES: TriggerType[] = [
  "counter_delta",
  "state_condition",
  "ha_calendar",
];

export function defaultTrigger(type: TriggerType, today: string): TriggerDraft {
  switch (type) {
    case "interval":
      return {
        v: 1,
        type,
        every: 3,
        unit: "month",
        anchor: "completion",
        startDate: today,
      };
    case "calendar":
      return {
        v: 1,
        type,
        freq: "weekly",
        interval: 1,
        byWeekday: [weekday(today)],
        startDate: today,
      };
    case "min_per_period":
      return { v: 1, type, period: "month", count: 1 };
    case "one_off":
      return { v: 1, type, date: addDays(today, 7) };
    case "warranty":
      return { v: 1, type, until: addDays(today, 365) };
    case "counter_delta":
      return { v: 1, type, entityId: "", threshold: 100 };
    case "state_condition":
      return { v: 1, type, entityId: "", op: "gt" };
    case "ha_calendar":
      return { v: 1, type, entityId: "", offsetDays: 0 };
    case "kept_bill":
      throw new Error("kept_bill triggers are created by their integration");
  }
}

/** Every trigger of this type as the form edits it (a copy, safe to mutate). */
export function draftOf(trigger: Trigger): TriggerDraft {
  return structuredClone(trigger) as TriggerDraft;
}
