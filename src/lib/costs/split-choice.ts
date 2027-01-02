import type { CostSplitMode } from "#lib/api/enums.ts";
import {
  switchedTo,
  type CustomSplitInputs,
  type SplitBy,
  type SplitContext,
} from "./custom-split";
import { equalShareItems, sharesToInputs, type CostShareItem } from "./shares";

/**
 * The ways to divide an entry as the picker offers them: one list, with the ways of a custom split next to the others. The
 * API has them on two levels (`splitMode`, and for `custom` percentages or amounts); nobody has to know that.
 */
export type SplitChoice = Exclude<CostSplitMode, "custom"> | SplitBy;

export function splitChoices(options: {
  /** The split by ownership weighs household members; a group book has none. */
  ownership: boolean;
  /** Exact amounts can be stored (cost entries only): amounts and parts are offered. */
  amounts: boolean;
}): SplitChoice[] {
  return [
    ...(options.ownership ? (["ownership"] as const) : []),
    "equal",
    "percent",
    ...(options.amounts ? (["amount", "parts"] as const) : []),
    "none",
  ];
}

export function choiceOf(mode: CostSplitMode, splitBy: SplitBy): SplitChoice {
  return mode === "custom" ? splitBy : mode;
}

/**
 * The split after the person picked `choice`. A custom split starts from what the split on screen came to (the ownership
 * shares, or equal among the people ticked), unless the person typed shares before: those come back.
 */
export function withChoice(
  choice: SplitChoice,
  current: {
    mode: CostSplitMode;
    inputs: CustomSplitInputs;
    participants: readonly string[];
    ownership: readonly CostShareItem[];
  },
  ctx: SplitContext,
): { mode: CostSplitMode; inputs: CustomSplitInputs } {
  const { mode, inputs } = current;
  if (choice === "ownership" || choice === "equal" || choice === "none") {
    return { mode: choice, inputs };
  }
  const base =
    mode === "ownership"
      ? current.ownership
      : mode === "equal"
        ? equalShareItems(
            ctx.userIds.filter((id) => current.participants.includes(id)),
          )
        : [];
  const start: CustomSplitInputs =
    inputs.typedIn === "" && base.length > 0
      ? {
          splitBy: "percent",
          percents: sharesToInputs(base, ctx.userIds),
          amounts: {},
          parts: {},
          typedIn: "",
        }
      : inputs;
  return { mode: "custom", inputs: switchedTo(start, choice, ctx) };
}
