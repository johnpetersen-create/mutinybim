/**
 * @jest-environment node
 *
 * Showcase sheet G-465 (#2316): two round return-air ducts whose 12 sampled
 * corners clear the clearance while their real surface doesn't. The clash
 * check reports each as "may be too close" with the least and the measured
 * gap, and the sheet prints each duct's reading live: an edit changes the
 * print and undo restores it exactly.
 */
import { drawingCaps, buildSheetSceneFor, planCommit, renderFieldBlock, sceneToSvg, sheetFieldBlocks, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, clearanceEvidence, clearanceReadings } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";
import { showcaseInUnits } from "../src/seed/showcase";
import {
  ROUND_CLEARANCE_BEAM, ROUND_CLEARANCE_BESIDE_SUPPLY, ROUND_CLEARANCE_BLOCKS, ROUND_CLEARANCE_DUCTS, ROUND_CLEARANCE_SHEET,
  ROUND_CLEARANCE_SUPPLY, ROUND_CLEARANCE_UNDER_BEAM,
} from "../src/seed/showcase-round-clearance";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-round-clearance");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, ROUND_CLEARANCE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const blockText = (m: ModelState, itemId: string) => {
  const item = sheetFieldBlocks(m, ROUND_CLEARANCE_SHEET as never).find((b) => b.id === itemId);
  if (!item?.block) throw new Error(`Missing block ${itemId}`);
  return renderFieldBlock(m, item.block).text.replace(/\u00a0/g, " ");
};
const actor = { id: "g464-test", name: "Round clearance test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g464-${command.type}-${head.revision}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase G-465: round sections near the clearance", () => {
  it("is one sheet with a live reading for each duct", () => {
    expect(model.elements[ROUND_CLEARANCE_SHEET]).toMatchObject({ kind: "sheet", number: "G-465" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-465")).toHaveLength(1);
    for (const id of Object.values(ROUND_CLEARANCE_DUCTS)) expect(model.elements[id]).toMatchObject({ kind: "run_segment", size: { shape: "round" } });
    expect(sheetFieldBlocks(model, ROUND_CLEARANCE_SHEET as never).map((b) => b.id).sort()).toEqual(Object.values(ROUND_CLEARANCE_BLOCKS).sort());
  });

  it("reads each pair as a range round its real gap: the corners clear, the real surface doesn't", () => {
    const [beam] = clearanceReadings(model.elements, ROUND_CLEARANCE_DUCTS.underBeam).readings;
    expect(beam).toMatchObject({ id: ROUND_CLEARANCE_BEAM, name: "beam B-1", clearanceMm: 50.8 });
    expect(beam!.gapMm).toBeGreaterThan(50.8);
    expect(beam!.leastMm).toBeCloseTo(ROUND_CLEARANCE_UNDER_BEAM.realGapMm, 2);
    const [supply] = clearanceReadings(model.elements, ROUND_CLEARANCE_DUCTS.besideSupply).readings;
    expect(supply).toMatchObject({ id: ROUND_CLEARANCE_SUPPLY, clearanceMm: 25.4 });
    expect(supply!.gapMm).toBeGreaterThan(25.4);
    expect(supply!.leastMm).toBeCloseTo(ROUND_CLEARANCE_BESIDE_SUPPLY.realGapMm, 2);
  });

  it("is what the clash check reports for both ducts", () => {
    const engine = new LintEngine();
    engine.build(model, []);
    const soft = engine.check({ config: DEFAULT_LINT_CONFIG, ids: Object.values(ROUND_CLEARANCE_DUCTS) })
      .filter((f) => f.rule === "clash-soft" && Object.values(ROUND_CLEARANCE_DUCTS).some((id) => f.elementIds.includes(id)));
    expect(soft.map((f) => f.message).sort()).toEqual([
      expect.stringMatching(/may be too close to .*: 0\.86\d?" to 1\.07\d?" \(clearance 0'-1"; round sections measured as 12-si/),
      expect.stringMatching(/may be too close to .*: 1\.77\d?" to 2\.04\d?" \(clearance 0'-2"; round sections measured as 12-si/),
    ]);
  });

  it("prints both readings, with what the corners alone would pass", () => {
    const ra1 = blockText(model, ROUND_CLEARANCE_BLOCKS.underBeam);
    expect(ra1).toMatch(/May be too close to beam B-1: 1\.77\d?" to 2\.04\d?" \(clearance 0'-2"; round sections measured as 12-sided\)/);
    const ra2 = blockText(model, ROUND_CLEARANCE_BLOCKS.besideSupply);
    expect(ra2).toMatch(/May be too close to G-465 supply .*: 0\.86\d?" to 1\.07\d?" \(clearance 0'-1"; round sections measured as 12-sided\)/);
    const svg = print(model);
    for (const words of ["RA-1 UNDER BEAM B-1", "RA-2 BESIDE THE SUPPLY DUCT", "SHOWCASE: ROUND SECTIONS NEAR THE CLEARANCE", "May be too close to beam B-1"]) expect(svg).toContain(drawingCaps(words));
  });

  it("prints metric run sizes and clearance evidence together when the model switches units", () => {
    const metric = showcaseInUnits(model, "metric");
    const ra1 = blockText(metric, ROUND_CLEARANCE_BLOCKS.underBeam);
    const ra2 = blockText(metric, ROUND_CLEARANCE_BLOCKS.besideSupply);
    expect(ra1).toContain("406Ø round return air");
    expect(ra1).toContain("the least gap, 45 mm");
    expect(ra2).toContain("305Ø round return air");
    expect(ra2).toContain("G-465 supply 508x305");
    expect(ra2).toContain("the least gap, 22 mm");
    expect(ra1 + ra2).not.toContain('"');
    const svg = print(metric);
    for (const words of ["406Ø round return air", "305Ø round return air", "G-465 supply 508x305"]) expect(svg).toContain(drawingCaps(words));
  });

  it("prints why each reading is reported: how each body was measured, the least gap and the clearance (#2316 clearanceEvidence)", () => {
    const beam = clearanceEvidence(model.elements, ROUND_CLEARANCE_DUCTS.underBeam, ROUND_CLEARANCE_BEAM);
    expect(beam).toMatchObject({ status: "measured", clearanceMm: 50.8, first: { read: "sampled", role: "service" }, second: { read: "exact", role: "structure", name: "beam B-1" } });
    expect(beam.leastMm).toBeCloseTo(ROUND_CLEARANCE_UNDER_BEAM.realGapMm, 2);
    const supply = clearanceEvidence(model.elements, ROUND_CLEARANCE_DUCTS.besideSupply, ROUND_CLEARANCE_SUPPLY);
    expect(supply).toMatchObject({ status: "measured", clearanceMm: 25.4, first: { read: "sampled" }, second: { read: "exact" } });
    expect(supply.leastMm).toBeCloseTo(ROUND_CLEARANCE_BESIDE_SUPPLY.realGapMm, 2);
    expect(blockText(model, ROUND_CLEARANCE_BLOCKS.underBeam)).toMatch(/Reported: the least gap, 1\.77\d?", is inside the clearance, 0'-2", though the corners measure 2\.04\d?"\. .* on 12 corners \(its curve up to 0\.\d+" outside them\); beam B-1 exact\./);
    expect(blockText(model, ROUND_CLEARANCE_BLOCKS.besideSupply)).toMatch(/Reported: the least gap, 0\.86\d?", is inside the clearance, 0'-1", though the corners measure 1\.07\d?"\./);
    expect(print(model)).toContain("REPORTED: THE LEAST GAP");
  });

  it("draws from the model each time: an edit changes the print and undo restores it exactly", () => {
    const before = print(model);
    // Move RA-1 60 mm further from the beam in plan: its least gap then clears the 2 in. clearance.
    const id = ROUND_CLEARANCE_DUCTS.underBeam;
    const { model: edited, changeset } = commit(model, { type: "move_elements", ids: [id], delta: { x: 0, y: 60 } } as Command);
    expect(clearanceReadings(edited.elements, id).readings).toEqual([]);
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(after).not.toContain("May be too close to beam B-1");
    expect(blockText(edited, ROUND_CLEARANCE_BLOCKS.underBeam)).toContain("Nothing within the clearance");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });
});
