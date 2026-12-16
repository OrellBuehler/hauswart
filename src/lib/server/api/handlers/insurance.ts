import type { z } from "zod";
import { toIso } from "#lib/api/schemas/common.ts";
import type { insurancePolicySchema } from "#lib/api/schemas/insurance.ts";
import type { endpoints } from "#lib/api/registry.ts";
import { withNoteHtml } from "#lib/server/docs/note-html.ts";
import {
  createPolicy,
  deletePolicy,
  getPolicy,
  listAssetPolicies,
  listPolicies,
  updatePolicy,
  type PolicyRecord,
} from "#lib/server/insurance/policies.ts";
import type { Handler } from "../bind";

export function wireInsurancePolicy(
  p: PolicyRecord,
): z.input<typeof insurancePolicySchema> {
  return {
    id: p.id,
    title: p.title,
    type: p.type,
    insurerContactId: p.insurerContactId,
    insurerName: p.insurerName,
    policyNumber: p.policyNumber,
    premiumMinor: p.premiumMinor,
    currency: p.currency,
    premiumPeriod: p.premiumPeriod,
    annualPremiumMinor: p.annualPremiumMinor,
    deductibleMinor: p.deductibleMinor,
    startDate: p.startDate,
    endDate: p.endDate,
    renewal: p.renewal,
    cancellationNoticeMonths: p.cancellationNoticeMonths,
    cancellationDeadline: p.cancellationDeadline,
    assistancePhone: p.assistancePhone,
    showOnEmergency: p.showOnEmergency,
    notes: p.notes,
    assets: p.assets,
    reminderTaskId: p.reminderTaskId,
    commentCount: p.commentCount,
    archivedAt: p.archivedAt ? toIso(p.archivedAt) : null,
    createdAt: toIso(p.createdAt),
    updatedAt: toIso(p.updatedAt),
  };
}

const detailOf = (p: PolicyRecord) =>
  withNoteHtml(wireInsurancePolicy(p), { notesHtml: p.notes });

export const list: Handler<typeof endpoints.insurancePoliciesList> = ({
  ctx,
  query,
}) => {
  const { cursor, limit, ...filter } = query;
  const page = listPolicies(ctx, filter, { cursor, limit });
  return {
    items: page.items.map(wireInsurancePolicy),
    nextCursor: page.nextCursor,
  };
};

export const create: Handler<
  typeof endpoints.insurancePoliciesCreate
> = async ({ ctx, body }) => detailOf(await createPolicy(ctx, body));

export const get: Handler<typeof endpoints.insurancePoliciesGet> = ({
  ctx,
  params,
}) => detailOf(getPolicy(ctx, params.id));

export const update: Handler<
  typeof endpoints.insurancePoliciesUpdate
> = async ({ ctx, params, body }) =>
  detailOf(await updatePolicy(ctx, params.id, body));

export const remove: Handler<typeof endpoints.insurancePoliciesDelete> = ({
  ctx,
  params,
}) => {
  deletePolicy(ctx, params.id);
  return null;
};

export const listForAsset: Handler<
  typeof endpoints.assetInsurancePoliciesList
> = ({ ctx, params, query }) => {
  const { cursor, limit, ...filter } = query;
  const page = listAssetPolicies(ctx, params.id, filter, { cursor, limit });
  return {
    items: page.items.map(wireInsurancePolicy),
    nextCursor: page.nextCursor,
  };
};
