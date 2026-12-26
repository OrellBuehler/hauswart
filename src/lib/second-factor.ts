import { isApiError } from "#lib/api/errors.ts";
import {
  SECOND_FACTOR_PROBLEMS,
  type SecondFactorProblem,
} from "#lib/api/schemas/auth.ts";

/** What a refused sign-in says about the second step; undefined for every other error. */
export function secondFactorProblem(
  err: unknown,
): SecondFactorProblem | undefined {
  if (!isApiError(err) || err.code !== "invalid_request") return undefined;
  const code = (err.details as { code?: unknown } | null | undefined)?.code;
  return SECOND_FACTOR_PROBLEMS.find((problem) => problem === code);
}
