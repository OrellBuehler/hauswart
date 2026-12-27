import { updateHouseholdRequestSchema } from "#lib/api/schemas/household.ts";
import { updateHousehold } from "./core.ts";

/** Puts hosts on the household's integration allow-list, so members may connect to them. */
export async function allowIntegrationHosts(...hosts: string[]): Promise<void> {
  await updateHousehold(
    {},
    updateHouseholdRequestSchema.parse({
      settings: { integrationHostAllowlist: hosts },
    }),
  );
}
