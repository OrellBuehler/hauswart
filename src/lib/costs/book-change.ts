import type { CostDraft } from "./form";
import { equalShares } from "./shares";
import { emptyPayerInputs, type PayerInputs } from "./payers";
import type { CostPerson } from "./people";

/*
 * Picking another book changes who can be named: a group book has its own people, an ordinary one every member. The form
 * keeps what still fits and drops the rest, and says so (`dropped`), instead of sending names the server would refuse.
 */

export type PeopleChange = {
  draft: CostDraft;
  /** People the form named (who pays, who bears) that the new book does not have, in the order they were named. */
  dropped: string[];
  /** The split by ownership does not exist in a group book: the form went over to an equal split. */
  ownershipLost: boolean;
};

const blank = (text: string | undefined) => (text ?? "").trim() === "";
const zeroText = (text: string | undefined) =>
  blank(text) || /^0+(?:[.,]0*)?$/.test((text ?? "").trim());

function keepKeys<T>(record: Record<string, T>, keep: ReadonlySet<string>) {
  return Object.fromEntries(
    Object.entries(record).filter(([id]) => keep.has(id)),
  );
}

/** The payer inputs without the people the new book does not have; the ids that held an amount come back as `lost`. */
function payersIn(inputs: PayerInputs, keep: ReadonlySet<string>) {
  const lost = [
    ...Object.keys(inputs.texts).filter(
      (id) => !keep.has(id) && !zeroText(inputs.texts[id]),
    ),
    ...Object.keys(inputs.seed).filter(
      (id) => !keep.has(id) && (inputs.seed[id] ?? 0) > 0,
    ),
  ];
  return {
    inputs: {
      ...emptyPayerInputs(),
      texts: keepKeys(inputs.texts, keep),
      typed: inputs.typed,
      seed: keepKeys(inputs.seed, keep),
    },
    lost,
  };
}

export type PeopleChangeInput = {
  /** The people the draft was built for. */
  from: readonly CostPerson[];
  /** The people of the new book who can be named (not archived, plus those an entry already names). */
  to: readonly CostPerson[];
  /** The new book is a group book: no split by ownership. */
  group: boolean;
  /** Who pays when the payer is not in the new book: the person adding the entry if they are, else nobody. */
  fallbackPayer: string;
  /** A new entry (not yet saved): an untouched equal split follows the new book's people. */
  isNew: boolean;
};

/** The draft after the book changed from `from` to `to`'s people. Nothing changes when the people are the same. */
export function reconcilePeople(
  draft: CostDraft,
  input: PeopleChangeInput,
): PeopleChange {
  const toIds = input.to.map((p) => p.id);
  const keep = new Set(toIds);
  const fromActive = input.from.filter((p) => !p.archived).map((p) => p.id);
  const toActive = input.to.filter((p) => !p.archived).map((p) => p.id);
  const dropped: string[] = [];
  const drop = (ids: readonly string[]) => {
    for (const id of ids) if (!dropped.includes(id)) dropped.push(id);
  };

  let paidByUserId = draft.paidByUserId;
  if (draft.payerMode === "one" && paidByUserId && !keep.has(paidByUserId)) {
    drop([paidByUserId]);
    paidByUserId = keep.has(input.fallbackPayer) ? input.fallbackPayer : "";
  }
  let payers = draft.payers;
  if (draft.payerMode === "several") {
    const next = payersIn(draft.payers, keep);
    drop(next.lost);
    payers = next.inputs;
  }

  // An equal split that was among everybody of the old book is among everybody of the new one; a narrowed one keeps who is still there.
  const everybody =
    fromActive.length > 0 &&
    fromActive.every((id) => draft.participants.includes(id));
  let participants = everybody
    ? [...toActive]
    : draft.participants.filter((id) => keep.has(id));
  if (draft.splitMode === "equal") {
    drop(draft.participants.filter((id) => !keep.has(id)));
  }

  const named = (texts: Record<string, string>) =>
    Object.keys(texts).filter((id) => !keep.has(id) && !zeroText(texts[id]));
  if (draft.splitMode === "custom") {
    const way =
      draft.customSplitBy === "percent"
        ? draft.shares
        : draft.customSplitBy === "amount"
          ? draft.shareAmounts
          : draft.shareParts;
    drop(named(way));
  }

  const untouched = input.isNew && draft.sharesTypedIn === "";
  const shares = untouched ? equalShares(toIds) : keepKeys(draft.shares, keep);
  const ownershipLost = input.group && draft.splitMode === "ownership";
  if (ownershipLost) participants = [...toActive];

  return {
    draft: {
      ...draft,
      paidByUserId,
      payers,
      participants,
      shares,
      shareAmounts: keepKeys(draft.shareAmounts, keep),
      shareParts: keepKeys(draft.shareParts, keep),
      splitMode: ownershipLost ? "equal" : draft.splitMode,
    },
    dropped,
    ownershipLost,
  };
}
