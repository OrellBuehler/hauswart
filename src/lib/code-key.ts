/** A number for comparing (serial number, barcode, plate): no case, spaces or punctuation, so "SN 12-34" and "sn1234" are one. */
export function codeKey(code: string): string {
  return code.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
