import { z } from "zod";
import {
  INSURANCE_PREMIUM_PERIODS,
  INSURANCE_RENEWALS,
  INSURANCE_TYPES,
} from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { InsurancePolicy } from "../../../src/lib/api/schemas/insurance";
import { changes, idOf, need } from "../changes";
import { moreHint, plural } from "../format";
import { clearable, date, oneOf, text } from "../input";
import { defineTool } from "../tool";
import { attachmentRows } from "./attachments";
import { resolveContact, resolvePolicy } from "./resolve";

const policyRow = (p: InsurancePolicy) => ({
  id: p.id,
  title: p.title,
  type: p.type,
  insurer: p.insurerName,
  policyNumber: p.policyNumber,
  premiumMinor: p.premiumMinor,
  premiumPeriod: p.premiumPeriod,
  annualPremiumMinor: p.annualPremiumMinor,
  currency: p.currency,
  deductibleMinor: p.deductibleMinor,
  start: p.startDate,
  end: p.endDate,
  renewal: p.renewal,
  noticeMonths: p.cancellationNoticeMonths,
  cancellationDeadline: p.cancellationDeadline,
  assets: p.assets.map((a) => a.name),
  archived: p.archivedAt ? true : null,
});

export const listInsurancePolicies = defineTool({
  name: "list_insurance_policies",
  title: "List insurance policies",
  description:
    "The household's insurance policies (car liability and casco, contents, personal liability, building, legal, travel, health, life ...), soonest cancellation deadline first, those without one last. Amounts are minor units of the currency (cents/Rappen; 48000 = 480.00); annualPremiumMinor is the premium of a whole year whatever the payment period. cancellationDeadline is the last day to cancel a policy that renews by itself. Filter by asset (id or name, for what it covers), type, q (title, policy number, insurer) or archived: true. Read one in full with get_insurance_policy.",
  mode: "read",
  input: {
    asset: z.string().optional(),
    type: z.enum(INSURANCE_TYPES).optional(),
    q: z.string().trim().optional(),
    archived: z.boolean().optional(),
    limit: z.number().int().default(50),
    cursor: z.string().optional(),
  },
  async handler(args, ctx) {
    const asset = args.asset ? await ctx.resolveAsset(args.asset) : undefined;
    const page = await ctx.api.call(endpoints.insurancePoliciesList, {
      query: {
        assetId: asset?.id,
        type: args.type,
        q: args.q,
        archived:
          args.archived === undefined
            ? undefined
            : args.archived
              ? "true"
              : "false",
        cursor: args.cursor,
        limit: args.limit,
      },
    });
    return {
      summary: `${plural(page.items.length, "insurance policy", "insurance policies")}${asset ? ` covering ${asset.name}` : ""}.${moreHint(page.nextCursor)}`,
      data: {
        policies: page.items.map(policyRow),
        nextCursor: page.nextCursor,
      },
    };
  },
});

export const getInsurancePolicy = defineTool({
  name: "get_insurance_policy",
  title: "Get an insurance policy",
  description:
    "One insurance policy in full: insurer, policy number, premium and deductible, term, notice period and cancellation deadline, what it covers, the assistance phone number, notes and the names of attached files. policy is the id, the title or the policy number.",
  mode: "read",
  input: {
    policy: z.string().describe("Policy id, title or policy number"),
  },
  async handler({ policy: ref }, ctx) {
    const policy = await resolvePolicy(ctx, ref);
    const attachments = await attachmentRows(
      ctx,
      "insurance_policy",
      policy.id,
    );
    return {
      summary: `${policy.title}${policy.insurerName ? ` (${policy.insurerName})` : ""}: ${policy.cancellationDeadline ? `cancel by ${policy.cancellationDeadline}` : policy.endDate ? `runs until ${policy.endDate}` : "no end date"}.`,
      data: {
        ...policyRow(policy),
        assistancePhone: policy.assistancePhone,
        showOnEmergency: policy.showOnEmergency ? true : null,
        comments: policy.commentCount || null,
        notes: policy.notes,
        attachments,
      },
    };
  },
});

const minorAmount = z.number().int();

export const saveInsurancePolicy = defineTool({
  name: "save_insurance_policy",
  title: "Create or change an insurance policy",
  description:
    "Without policy creates a policy (title, premiumMinor and startDate required); with policy (id, title or policy number) changes only the fields passed, null clears one. type as in list_insurance_policies; insurer is a contact (id or name); amounts are minor units; endDate is the last day of cover. renewal auto with endDate and cancellationNoticeMonths gives a cancellation deadline and a reminder task; after a renewal move endDate to the end of the next term. assets (ids or names) replaces what is covered. archived archives or restores.",
  mode: "create",
  input: {
    policy: text,
    title: text,
    type: oneOf(INSURANCE_TYPES).optional(),
    insurer: clearable,
    policyNumber: clearable,
    premiumMinor: minorAmount.optional(),
    premiumPeriod: z.enum(INSURANCE_PREMIUM_PERIODS).optional(),
    currency: text,
    deductibleMinor: minorAmount.nullable().optional(),
    startDate: date.optional(),
    endDate: date.nullable().optional(),
    renewal: z.enum(INSURANCE_RENEWALS).optional(),
    cancellationNoticeMonths: z.number().int().nullable().optional(),
    assistancePhone: clearable,
    showOnEmergency: z.boolean().optional(),
    notes: clearable,
    assets: z.array(z.string()).optional(),
    archived: z.boolean().optional(),
  },
  async handler({ policy, insurer, assets, archived, ...rest }, ctx) {
    const [insurerContactId, covered] = await Promise.all([
      idOf(insurer, (ref) => resolveContact(ctx, ref)),
      assets ? Promise.all(assets.map((a) => ctx.resolveAsset(a))) : undefined,
    ]);
    const fields = {
      ...rest,
      insurerContactId,
      assetIds: covered?.map((a) => a.id),
    };
    const what = "an insurance policy";
    const saved = policy
      ? await ctx.api.call(endpoints.insurancePoliciesUpdate, {
          params: { id: (await resolvePolicy(ctx, policy)).id },
          body: changes({ ...fields, archived }),
        })
      : await ctx.api.call(endpoints.insurancePoliciesCreate, {
          body: {
            ...fields,
            title: need(rest.title, "title", what),
            premiumMinor: need(rest.premiumMinor, "premiumMinor", what),
            startDate: need(rest.startDate, "startDate", what),
          },
        });
    return {
      summary: `${policy ? "Saved" : "Created"} "${saved.title}"${saved.cancellationDeadline ? `: cancel by ${saved.cancellationDeadline}` : ""}.`,
      data: policyRow(saved),
    };
  },
});

export const insuranceTools = [
  listInsurancePolicies,
  getInsurancePolicy,
  saveInsurancePolicy,
];
