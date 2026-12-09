import type { PersonBalance } from "./ledger";
import type { Roster } from "./people";
import type { Transfer } from "./summary";

/** A person of the ledger as the balances and the summary list them: member or outside, with the name to show. */
export interface Party {
  id: string;
  name: string | null;
  outside: boolean;
}

/**
 * The people a view lists: everybody of an ordinary book (the household's members), the people of a group book. A person
 * who is archived in a group book is listed only while they have anything in the ledger (`involved`).
 */
export function partiesOf(
  roster: Roster,
  involved: (id: string) => boolean,
): Party[] {
  return [...roster.all.values()]
    .filter((p) => !p.archived || involved(p.id))
    .map((p) => ({ id: p.id, name: p.name, outside: p.outside }));
}

/** The rows the way the old fields (`people`) show them: members only, without the marker. */
export const legacyPeople = (rows: readonly PersonBalance[]) =>
  rows.filter((r) => !r.outside).map(({ outside: _outside, ...rest }) => rest);

/** The balances as `parties`: a member by `userId`, an outside person by `participantId`. */
export const partyRows = (rows: readonly PersonBalance[]) =>
  rows.map((r) => ({
    userId: r.outside ? null : r.userId,
    participantId: r.outside ? r.userId : null,
    name: r.userName,
    outside: r.outside === true,
    paidMinor: r.paidMinor,
    shareMinor: r.shareMinor,
    sentMinor: r.sentMinor,
    receivedMinor: r.receivedMinor,
    balanceMinor: r.balanceMinor,
  }));

/** The payments that square the balances as `suggestedTransfers`, between any two people. */
export function transferRows(
  transfers: readonly Transfer[],
  rows: readonly PersonBalance[],
) {
  const by = new Map(rows.map((r) => [r.userId, r]));
  const side = (id: string) => {
    const row = by.get(id);
    const outside = row?.outside === true;
    return {
      userId: outside ? null : id,
      participantId: outside ? id : null,
      name: row?.userName ?? null,
      outside,
    };
  };
  return transfers.map((t) => {
    const from = side(t.fromUserId);
    const to = side(t.toUserId);
    return {
      fromUserId: from.userId,
      fromParticipantId: from.participantId,
      fromName: from.name,
      fromOutside: from.outside,
      toUserId: to.userId,
      toParticipantId: to.participantId,
      toName: to.name,
      toOutside: to.outside,
      amountMinor: t.amountMinor,
    };
  });
}
