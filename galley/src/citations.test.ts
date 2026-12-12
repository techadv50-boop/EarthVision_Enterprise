import { describe, expect, it } from "vitest";
import { auditCitations, markerIds, renderCitations, stitchBlocks, stitchText, updateBibliography } from "./citations";
import { segregateReferences } from "./references";
import type { BodyBlock } from "./types";

const source = `[1] R. Khan, "Wheat yield," Journal of Crops, vol. 2, no. 1, pp. 4-5, 2024.
[2] A. Ali, "Soil water," Journal of Soils, vol. 3, no. 2, pp. 8-9, 2020.
[3] B. Noor, "Unused study," Journal of Seeds, vol. 1, no. 1, pp. 1-2, 2019.`;

describe("in-text citations", () => {
  const references = segregateReferences(source);

  it("stitches a numbered citation and an author-year citation to the selected style", () => {
    const numbered = stitchText("Yield rose [1] after irrigation.", references, "apa");
    expect(numbered.text).toBe(`Yield rose {{c:${references[0].id}}} after irrigation.`);
    expect(renderCitations(numbered.text, references, "apa")).toContain("(Khan, 2024)");
    expect(renderCitations(numbered.text, references, "apa")).not.toContain("[1]");
    const named = stitchText("Khan (2024) reported the yield.", references, "ieee");
    expect(named.text).toContain(`{{c:${references[0].id}}}`);
    expect(renderCitations(named.text, references, "ieee")).toContain("[1]");
    const again = stitchText(numbered.text, references, "ieee");
    expect(again.text).toBe(numbered.text);
  });

  it("reports names or numbers that are not in the references, and references that are not cited", () => {
    const blocks: BodyBlock[] = [
      { id: "s", type: "section", heading: "Introduction:", text: "See [1] and [9]. Zed (1999) disagrees. Ali (2020) agrees." },
    ];
    const stitched = stitchBlocks(blocks, references, "ieee");
    const section = stitched[0];
    if (section.type !== "section") throw new Error("expected a section");
    expect(section.text).toContain(`{{c:${references[0].id}}}`);
    expect(section.text).toContain(`{{c:${references[1].id}}}`);
    expect(renderCitations(section.text, references, "ieee")).toContain("[1]");
    expect(renderCitations(section.text, references, "ieee")).toContain("[2]");
    expect(section.text).toContain("[9]");
    expect(section.text).toContain("Zed (1999)");
    const audit = auditCitations(stitched, references);
    expect(audit.missingInReferences).toEqual(expect.arrayContaining(["9", "Zed, 1999"]));
    expect(audit.unusedReferences.some((line) => line.startsWith("3."))).toBe(true);
    expect(audit.unusedReferences.some((line) => line.startsWith("1."))).toBe(false);
  });

  it("removes a reference when its linked number is deleted and the document is updated", () => {
    const blocks: BodyBlock[] = [
      { id: "s", type: "section", heading: "Introduction:", text: "See [1] and [2] before the close." },
    ];
    const stitched = stitchBlocks(blocks, references, "ieee");
    const section = stitched[0];
    if (section.type !== "section") throw new Error("expected a section");
    const deleted = section.text.replace(`{{c:${references[0].id}}}`, "");
    const next = updateBibliography([{ ...section, text: deleted }], references, "ieee", source, markerIds(stitched));
    expect(next.removed).toBe(1);
    expect(next.references.some((item) => item.authors.includes("Khan"))).toBe(false);
    expect(next.references[0]?.authors).toContain("Ali");
    expect(next.referenceSource).not.toContain("Wheat yield");
    expect(next.referenceSource).toContain("Soil water");
    const text = next.blocks[0].type === "section" ? next.blocks[0].text : "";
    expect(renderCitations(text, next.references, "ieee")).toContain("[1]");
    expect(renderCitations(text, next.references, "ieee")).not.toContain("[2]");
  });
});