// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet G-011: Parcel B-1's one-page site summary. The sheet prints
 * the four blocks the reads give on the shipped Showcase: zoning not set
 * (the demo floors extend beyond this parcel), cost withheld, carbon not
 * estimated. It prints cleanly and its print hash is stable.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, sheetPrintHash, sheetProof } from "@permitzip/bim-kernel";
import { siteSummaryBlockLines } from "@permitzip/bim-pack-development";
import { SITE_SUMMARY_SHEET, showcaseSiteSummaryOf } from "../src/seed/showcase-site-summary";

installFirstPartyAddOns();

describe("Showcase G-011: site summary", () => {
  const model = createShowcaseDemoModel();

  it("prints the four blocks the reads give on the finished Showcase", () => {
    const summary = showcaseSiteSummaryOf(model);
    expect(summary.blocks.map((b) => [b.name, b.state])).toEqual([
      ["zoning", "not_set"], ["yield", "computed"], ["cost", "withheld"], ["carbon", "not_estimated"],
    ]);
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
    // Every row the reads give, word for word (the footer's revision is the seed's, so it is left out).
    summary.blocks.forEach((b, i) => { for (const line of siteSummaryBlockLines(b, i)) expect(text).toContain(line.text); });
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
