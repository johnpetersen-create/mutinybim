// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet G-011: Parcel B-1's one-page site summary. The sheet prints
 * the five blocks the reads give on the shipped Showcase: zoning not set
 * (the demo floors extend beyond this parcel), cost withheld, carbon not
 * estimated, and a partial slab comparison. It prints cleanly and its print hash is stable.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, layerTakeoff, sheetPrintHash, sheetProof } from "@permitzip/bim-kernel";
import { siteSummaryBlockLines } from "@permitzip/bim-pack-development";
import { SITE_SUMMARY_SHEET, showcaseSiteSummaryOf } from "../src/seed/showcase-site-summary";

installFirstPartyAddOns();

describe("Showcase G-011: site summary", () => {
  const model = createShowcaseDemoModel();

  it("prints the five blocks the reads give on the finished Showcase", () => {
    const summary = showcaseSiteSummaryOf(model);
    expect(summary.blocks.map((b) => [b.name, b.state])).toEqual([
      ["zoning", "not_set"], ["yield", "computed"], ["cost", "withheld"], ["carbon", "not_estimated"], ["options", "not_set"],
    ]);
    const area = layerTakeoff(model.elements).lines
      .filter((line) => line.space !== "cavity" && line.materialId === "architecture.concrete_slab")
      .reduce((sum, line) => sum + line.areaM2, 0);
    expect(area).toBeGreaterThan(100);
    const slab = (area * 10 / 1000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " tCO2e";
    const options = summary.blocks[4]!;
    expect(options.columns).toEqual(["Baseline", "Triple glazing"]);
    expect(options.rows.find((r) => r.key === "embodied_carbon")).toMatchObject({
      state: "unverified", source: "Illustrative slab area only", values: [slab, slab],
    });
    const zoning = summary.blocks[0]!;
    expect(zoning.rows.filter((r) => r.state === "unverified").map((r) => r.key)).toEqual(["far", "impervious", "setbacks", "easements"]);
    expect(zoning.rows.find((r) => r.key === "impervious")).toMatchObject({ result: null, value: "Check model areas against parcel" });
    expect(zoning.notes.some((note) => note.includes("Impervious areas sum to"))).toBe(true);
    expect(zoning.rows.find((r) => r.key === "far")).toMatchObject({ limit: "max 0.65", result: null, value: "Check model areas against parcel" });
    expect(zoning.rows.find((r) => r.key === "parking")).toMatchObject({ limit: null, result: null, state: "not_set" });
    expect(summary.blocks[1]?.title).toBe("Yield (whole model)");
    expect(summary.blocks[2]!.rows.every((r) => r.value === "Withheld")).toBe(true);
    expect(model.elements[SITE_SUMMARY_SHEET]).toMatchObject({ kind: "sheet", number: "G-011" });
    const text = (buildSheetSceneFor(model, SITE_SUMMARY_SHEET, { projectName: "Showcase" }).textBlocks ?? [])
      .flatMap((b) => b.layout.lines.map((l) => l.pieces.map((p) => p.text).join(""))).join("\n");
    // The sheet was calculated before the final notes and tags. Its option basis must agree with the footer.
    const revision = /Figures read at model revision (\d+)\./.exec(text)?.[1];
    expect(revision).toBeDefined();
    summary.blocks.forEach((b, i) => {
      for (const line of siteSummaryBlockLines(b, i)) {
        expect(text).toContain(line.text.replace(`Same basis: model revision ${summary.basis.revision}.`, `Same basis: model revision ${revision}.`));
      }
    });
    expect(text).toContain("NOT ESTIMATED");
    expect(text).toContain("No verdict.");
    expect(text).not.toMatch(/\$\d/);
  });

  it("prints without collisions or overhangs, with a stable print hash", () => {
    const proof = sheetProof(model, SITE_SUMMARY_SHEET, { projectName: "Showcase" });
    expect(proof.counts.collision).toBe(0);
    expect(proof.counts.note_overhang).toBe(0);
    expect(proof.counts.title_block_overflow).toBe(0);
    const hash = sheetPrintHash(model, SITE_SUMMARY_SHEET, "Showcase");
    expect(hash).toMatch(/^sha384:/);
    expect(sheetPrintHash(createShowcaseDemoModel(), SITE_SUMMARY_SHEET, "Showcase")).toBe(hash);
  });
});
