import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { setParticipants } from "#lib/server/api/handlers/cost-books.ts";

export const PUT = bind(endpoints.costBooksParticipantsPut, setParticipants);
