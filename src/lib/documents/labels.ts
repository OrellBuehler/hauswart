import {
  DOCUMENT_LINK_OWNER_TYPES,
  type AttachmentOwnerType,
  type DocumentLinkOwnerType,
  type DocumentLinkRole,
} from "#lib/api/enums.ts";
import type { ExternalDocument } from "#lib/api/schemas/documents.ts";
import { formatDay } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";

export const documentRoleLabels: Record<DocumentLinkRole, () => string> = {
  manual: () => m.document_role_manual(),
  receipt: () => m.document_role_receipt(),
  warranty: () => m.document_role_warranty(),
  datasheet: () => m.document_role_datasheet(),
  correspondence: () => m.document_role_correspondence(),
  invoice: () => m.document_role_invoice(),
  policy: () => m.document_role_policy(),
  registration: () => m.document_role_registration(),
  other: () => m.document_role_other(),
};

/** What a document is linked to, in a sentence like "also used for: item «Washer»". */
export const documentOwnerLabels: Record<DocumentLinkOwnerType, () => string> =
  {
    asset: () => m.document_owner_asset(),
    room: () => m.document_owner_room(),
    page: () => m.document_owner_page(),
    task: () => m.document_owner_task(),
    defect: () => m.document_owner_defect(),
    service_log: () => m.document_owner_service_log(),
    part: () => m.document_owner_part(),
    contact: () => m.document_owner_contact(),
    cost: () => m.document_owner_cost(),
    insurance_policy: () => m.document_owner_insurance_policy(),
  };

/** Who a document is from, its date and its length, in one line. */
export function documentFacts(
  document: Pick<
    ExternalDocument,
    "correspondentName" | "createdDate" | "pageCount"
  >,
): string {
  return [
    document.correspondentName,
    document.createdDate ? formatDay(document.createdDate) : null,
    document.pageCount ? m.document_pages({ count: document.pageCount }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Where a document is used, as a short list: the first two titles, then "+n". */
export function linkedPlaces(
  links: readonly {
    ownerType: DocumentLinkOwnerType;
    ownerTitle: string | null;
  }[],
): string {
  const names = links.map(
    (link) => link.ownerTitle ?? documentOwnerLabels[link.ownerType](),
  );
  const shown = names.slice(0, 2).join(", ");
  return names.length > 2 ? `${shown} +${names.length - 2}` : shown;
}

const DEFAULT_ROLES: Partial<Record<DocumentLinkOwnerType, DocumentLinkRole>> =
  {
    asset: "manual",
    part: "datasheet",
    defect: "correspondence",
    contact: "correspondence",
    service_log: "invoice",
    cost: "invoice",
    insurance_policy: "policy",
  };

/** The role a person most likely wants on this kind of owner; they can change it. */
export function defaultRoleFor(
  ownerType: DocumentLinkOwnerType,
): DocumentLinkRole {
  return DEFAULT_ROLES[ownerType] ?? "other";
}

/** Whether a document can be linked to the owner of an attachment (a care hint cannot). */
export function isLinkableOwner(
  ownerType: AttachmentOwnerType,
): ownerType is DocumentLinkOwnerType {
  return (DOCUMENT_LINK_OWNER_TYPES as readonly string[]).includes(ownerType);
}
