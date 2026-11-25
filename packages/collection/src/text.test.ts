import { describe, expect, it } from "vitest";
import { htmlToText } from "./text.ts";

describe("htmlToText", () => {
  it("strips tags and keeps paragraph breaks", () => {
    expect(htmlToText("<p>First <em>idea</em>.</p><p>Second.</p>")).toBe("First idea.\n\nSecond.");
  });

  it("decodes named and numeric entities", () => {
    expect(htmlToText("Seurat&rsquo;s &ldquo;dots&rdquo; &amp; Signac &#8212; &#x2014;")).toBe(
      "Seurat’s “dots” & Signac — —",
    );
  });

  it("turns line breaks into newlines and collapses spaces", () => {
    expect(htmlToText("one<br/>  two&nbsp;&nbsp;three")).toBe("one\ntwo three");
  });

  it("leaves unknown entities untouched", () => {
    expect(htmlToText("a &madeup; b")).toBe("a &madeup; b");
  });

  it.each([null, undefined, "", "<p> </p>"])("returns null for empty input %j", (input) => {
    expect(htmlToText(input)).toBeNull();
  });
});
