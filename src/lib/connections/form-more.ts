import { m } from "#lib/paraglide/messages.js";
import type { KeptSettings } from "./kept.ts";

/** The settings of the Paperless card that sit in the closed section; the three tag lists of what hauswart knows stay outside. */
export const PAPERLESS_MORE_FIELDS: ReadonlySet<string> = new Set([
  "warrantyField",
  "warrantyExtended",
  "uploadTags",
  "uploadCorrespondent",
  "uploadStoragePath",
  "shareGroups",
  "writeBackNotes",
  "appUrl",
]);

/** A field inside the section has an error: the section opens. */
export function paperlessMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && PAPERLESS_MORE_FIELDS.has(field),
  );
}

/** The header of the closed section: how many of its settings are set, and the one that writes into Paperless. */
export function paperlessMore(input: {
  warrantyField: readonly unknown[];
  warrantyExtendedField: readonly unknown[];
  uploadTags: readonly unknown[];
  uploadCorrespondent: readonly unknown[];
  uploadStoragePath: readonly unknown[];
  shareGroups: readonly unknown[];
  writeBackNotes: boolean;
  appUrl: string;
}): { filled: number; summary: string } {
  const filled = [
    input.warrantyField.length > 0,
    input.warrantyExtendedField.length > 0,
    input.uploadTags.length > 0,
    input.uploadCorrespondent.length > 0,
    input.uploadStoragePath.length > 0,
    input.shareGroups.length > 0,
    input.writeBackNotes,
    input.appUrl.trim() !== "",
  ].filter(Boolean).length;
  return {
    filled,
    summary: input.writeBackNotes ? m.integration_paperless_write_back() : "",
  };
}

/**
 * The header of the closed section of the Kept card (invoices and the first day read): how many of its settings are set, and the
 * switch that makes tasks out of open invoices.
 */
export function keptMore(settings: KeptSettings): {
  filled: number;
  summary: string;
} {
  const filled = [
    settings.billTasks,
    settings.billCostCategory !== null,
    settings.billCreditorFilter.length > 0,
    settings.syncFrom !== "",
  ].filter(Boolean).length;
  return {
    filled,
    summary: settings.billTasks ? m.integration_kept_bill_tasks() : "",
  };
}
