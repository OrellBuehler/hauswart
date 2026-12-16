import type { endpoints } from "#lib/api/registry.ts";
import { inTurn, withNoteHtml } from "#lib/server/docs/note-html.ts";
import { getEmergency } from "#lib/server/emergency/emergency.ts";
import { exportEmergencyPdf } from "#lib/server/emergency/pdf.ts";
import type { Handler } from "../bind";
import { wireEmergency } from "../wire-share";

export const get: Handler<typeof endpoints.emergencyGet> = async ({ ctx }) => {
  const emergency = wireEmergency(getEmergency(ctx));
  return {
    ...emergency,
    contacts: await inTurn(emergency.contacts, (contact) =>
      withNoteHtml(contact, { notesHtml: contact.notes }),
    ),
  };
};

export const exportPdf: Handler<typeof endpoints.emergencyExport> = async ({
  ctx,
  query,
}) => {
  const includeSecrets = query.includeSecrets ?? false;
  const bytes = await exportEmergencyPdf(ctx, {
    locale: ctx.user.locale,
    includeSecrets,
  });
  return new Response(bytes, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="emergency-${ctx.today}.pdf"`,
      "cache-control": "no-store",
    },
  });
};
