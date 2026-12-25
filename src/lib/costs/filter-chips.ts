import type { CostCategory } from "#lib/api/enums.ts";
import { monthName } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import type { CostFilters } from "./filters";
import { categoryLabels } from "./labels";

/** One filter that is set, as the row above the list shows it while the panel is closed. */
export type FilterChip = {
  key: string;
  /** "Kategorie: Lebensmittel". */
  text: string;
  /** What takes this filter off and leaves the others. */
  clear: Partial<CostFilters>;
};

/** The names of what the filters point to; `undefined` for one that is not known (any more). */
export type FilterNames = {
  person: (id: string) => string | undefined;
  asset: (id: string) => string | undefined;
  room: (id: string) => string | undefined;
  defect: (id: string) => string | undefined;
  tag: (id: string) => string | undefined;
};

/** The filters of the panel that are set, in the panel's order. */
export function filterChips(
  filters: CostFilters,
  names: FilterNames,
): FilterChip[] {
  const chips: FilterChip[] = [];
  const add = (
    key: string,
    label: string,
    value: string | undefined,
    clear: Partial<CostFilters>,
  ) => chips.push({ key, text: value ? `${label}: ${value}` : label, clear });

  if (filters.reviewNeeded) {
    add("review", m.costs_filter_review(), undefined, { reviewNeeded: false });
  }
  if (filters.category) {
    add(
      "category",
      m.costs_filter_category(),
      categoryLabels[filters.category as CostCategory](),
      { category: "" },
    );
  }
  if (filters.month && !filters.allYears) {
    add("month", m.costs_filter_month(), monthName(Number(filters.month)), {
      month: "",
    });
  }
  if (filters.paidBy) {
    add("paidBy", m.costs_filter_paid_by(), names.person(filters.paidBy), {
      paidBy: "",
    });
  }
  if (filters.assetId) {
    add("asset", m.costs_filter_asset(), names.asset(filters.assetId), {
      assetId: "",
    });
  }
  if (filters.roomId) {
    add("room", m.costs_filter_room(), names.room(filters.roomId), {
      roomId: "",
    });
  }
  if (filters.defectId) {
    add("defect", m.costs_filter_defect(), names.defect(filters.defectId), {
      defectId: "",
    });
  }
  if (filters.tagId) {
    add("tag", m.costs_filter_tag(), names.tag(filters.tagId), { tagId: "" });
  }
  return chips;
}
