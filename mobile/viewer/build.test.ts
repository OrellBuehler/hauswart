import { describe, expect, it } from "vitest";
import { escapeInlineScript } from "./build.ts";

describe("escapeInlineScript", () => {
  it("escapes an end tag in any case and a comment opener", () => {
    const code =
      'a="</script>";b="</SCRIPT>";c="</ScRiPt >";d="<!--";e="<!-- x"';
    const out = escapeInlineScript(code);
    expect(out.toLowerCase().includes("</script")).toBe(false);
    expect(out.includes("<!--")).toBe(false);
    expect(out).toContain("<\\/script>");
    expect(out).toContain("<\\/SCRIPT>");
    expect(out).toContain("<\\/ScRiPt >");
    expect(out).toContain("<\\!--");
  });

  it("leaves code without those sequences as it is", () => {
    const code = 'x="<div>"+1<2&&3>1;y="</p>"';
    expect(escapeInlineScript(code)).toBe(code);
  });

  it("keeps the meaning of the string it escapes in", () => {
    const code = 'return "</SCRIPT><!--"';
    expect(new Function(escapeInlineScript(code))()).toBe("</SCRIPT><!--");
  });
});
