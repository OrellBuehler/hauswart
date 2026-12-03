import type { VehicleModelPart } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";

/** What a part of the model is called where nodes are assigned to it. */
export function modelPartLabel(part: VehicleModelPart): string {
  switch (part) {
    case "wheels":
      return m.garage_model_part_wheels();
    case "engine":
      return m.garage_model_part_engine();
    case "energy":
      return m.garage_model_part_energy();
    case "body":
      return m.garage_model_part_body();
    case "accessories":
      return m.garage_model_part_accessories();
  }
}
