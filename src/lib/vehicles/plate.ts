import { codeKey } from "#lib/code-key.ts";

/** A plate for comparing: no case, spaces, dashes or dots, so "ZH 000 000", "zh-000000" and "ZH000000" are one. */
export function plateKey(plate: string): string {
  return codeKey(plate);
}
