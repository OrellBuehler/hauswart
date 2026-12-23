import { COST_CATEGORIES, type CostCategory } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";
import { normalizeHeader } from "./headers";

type Locale = { locale: "de" | "en" };

/** The labels the app shows for each category, in both languages. */
const LABELS: Record<CostCategory, (o: Locale) => string> = {
  repair: (o) => m.cost_category_repair({}, o),
  utilities: (o) => m.cost_category_utilities({}, o),
  renewal_fund: (o) => m.cost_category_renewal_fund({}, o),
  purchase: (o) => m.cost_category_purchase({}, o),
  mortgage_interest: (o) => m.cost_category_mortgage_interest({}, o),
  mortgage_principal: (o) => m.cost_category_mortgage_principal({}, o),
  insurance: (o) => m.cost_category_insurance({}, o),
  renovation: (o) => m.cost_category_renovation({}, o),
  maintenance: (o) => m.cost_category_maintenance({}, o),
  fuel: (o) => m.cost_category_fuel({}, o),
  taxes_fees: (o) => m.cost_category_taxes_fees({}, o),
  groceries: (o) => m.cost_category_groceries({}, o),
  household: (o) => m.cost_category_household({}, o),
  dining: (o) => m.cost_category_dining({}, o),
  leisure: (o) => m.cost_category_leisure({}, o),
  travel: (o) => m.cost_category_travel({}, o),
  health: (o) => m.cost_category_health({}, o),
  gifts: (o) => m.cost_category_gifts({}, o),
  transport: (o) => m.cost_category_transport({}, o),
  subscriptions: (o) => m.cost_category_subscriptions({}, o),
  other: (o) => m.cost_category_other({}, o),
};

/** The label the app shows for a category, in one language. */
export const categoryLabel = (
  category: CostCategory,
  locale: Locale["locale"],
): string => LABELS[category]({ locale });

/**
 * Words other sheets use for the categories (German and English, Splitwise's categories among them). A text that is
 * none of these, no label and no category value is left to `categoryMap` and the default category.
 */
const ALIASES: Record<string, CostCategory> = {
  reparatur: "repair",
  reparaturen: "repair",
  repairs: "repair",
  strom: "utilities",
  heizung: "utilities",
  wasser: "utilities",
  internet: "utilities",
  telefon: "utilities",
  electricity: "utilities",
  "heat/gas": "utilities",
  water: "utilities",
  trash: "utilities",
  "tv/phone/internet": "utilities",
  benzin: "fuel",
  diesel: "fuel",
  tanken: "fuel",
  treibstoff: "fuel",
  "gas/fuel": "fuel",
  petrol: "fuel",
  steuern: "taxes_fees",
  gebühren: "taxes_fees",
  taxes: "taxes_fees",
  fees: "taxes_fees",
  einkauf: "groceries",
  einkäufe: "groceries",
  supermarkt: "groceries",
  restaurant: "dining",
  restaurants: "dining",
  "take-away": "dining",
  takeaway: "dining",
  "dining out": "dining",
  haushalt: "household",
  putzmittel: "household",
  "household supplies": "household",
  cleaning: "household",
  freizeit: "leisure",
  kino: "leisure",
  sport: "leisure",
  ausgang: "leisure",
  movies: "leisure",
  music: "leisure",
  sports: "leisure",
  games: "leisure",
  entertainment: "leisure",
  reise: "travel",
  ferien: "travel",
  urlaub: "travel",
  hotel: "travel",
  flug: "travel",
  plane: "travel",
  vacation: "travel",
  arzt: "health",
  apotheke: "health",
  "medical expenses": "health",
  geschenk: "gifts",
  gift: "gifts",
  öv: "transport",
  bahn: "transport",
  zug: "transport",
  bus: "transport",
  taxi: "transport",
  parkieren: "transport",
  parken: "transport",
  velo: "transport",
  "bus/train": "transport",
  parking: "transport",
  bicycle: "transport",
  abo: "subscriptions",
  abos: "subscriptions",
  abonnement: "subscriptions",
  subscription: "subscriptions",
  möbel: "purchase",
  elektronik: "purchase",
  furniture: "purchase",
  electronics: "purchase",
  sonstiges: "other",
  diverses: "other",
};

let known: Map<string, CostCategory> | undefined;

function knownTexts(): Map<string, CostCategory> {
  if (known) return known;
  known = new Map();
  for (const [text, category] of Object.entries(ALIASES)) {
    known.set(normalizeHeader(text), category);
  }
  for (const category of COST_CATEGORIES) {
    for (const locale of ["en", "de"] as const) {
      known.set(normalizeHeader(LABELS[category]({ locale })), category);
    }
    known.set(category, category);
  }
  return known;
}

/** The words of a payment between two people where a category is expected (Splitwise files payments as "Payment"). */
export const PAYMENT_CATEGORY_TEXTS = new Set(["payment", "zahlung"]);

/**
 * The category a text stands for: the request's own map first, then the category values, the app's labels in both
 * languages and the aliases above, compared without regard to case. Undefined when nothing matches.
 */
export function categoryOfText(
  text: string,
  categoryMap: ReadonlyMap<string, CostCategory>,
): CostCategory | undefined {
  const key = normalizeHeader(text);
  return categoryMap.get(key) ?? knownTexts().get(key);
}
