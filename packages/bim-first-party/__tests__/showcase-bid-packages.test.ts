/**
 * @jest-environment node
 *
 * Sheet G-990 (#2284): Building B's work split into five bid packages by CSI
 * code, with the coverage check. A live calculation block that stores only
 * the packages and the phase and splits the takeoff again each time the sheet
 * draws or prints. CRAH-1 is taken out of the HVAC package on purpose, so the
 * check shows one gap. An edit that moves an element out of every package
 * changes the print; its undo prints the same page again. No amounts print.
 */
import { buildSheetSceneFor, planCommit, renderCalcBlock, sceneToSvg, sheetDependsOn, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { bidPackagesSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { BID_PACKAGES_BLOCK, BID_PACKAGES_INPUT, BID_PACKAGES_LEFT_OUT, BID_PACKAGES_SHEET, showcaseBidPackages } from "../src/seed/showcase-bid-packages";

const model = createShowcaseDemoModel();

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, BID_PACKAGES_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ").replace(/&quot;/g, "\"");

function block(m: ModelState): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[BID_PACKAGES_BLOCK];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("G-990 has no bid package block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}
const split = (m: ModelState) => withModelStatePacks(m, () => showcaseBidPackages(m));

const actor = { id: "g990-test", name: "G-990 test", kind: "human" } as const;
function commit(head: ModelState, command: Command, history: readonly Changeset[] = []) {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: "g990-test-" + command.type, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
}

describe("Showcase G-990: bid packages by trade", () => {
  it("splits Building B into five packages with CRAH-1, taken out of HVAC, the only gap", () => {
    const s = split(model);
    expect(s.packages.map((p) => [p.id, p.elementIds.length])).toEqual([["BP-03", 28], ["BP-05", 62], ["BP-23", 27], ["BP-26", 62], ["BP-27", 62]]);
    expect([...new Set(s.unassigned.flatMap((l) => l.elementIds))]).toEqual([BID_PACKAGES_LEFT_OUT]);
    expect(s.doubleAssigned).toEqual([]);
    expect(s.empty).toEqual([]);
    expect(s.namedProblems).toEqual([]);
    expect(s.packages.flatMap((p) => p.unmatchedCodes)).toEqual([]);
    // Lighting, walls and doors carry no CSI code: counted apart, never dropped.
    expect(s.uncoded.length).toBeGreaterThan(0);
    expect(s.spacesLeftOut).toBe(12);
  });

  it("stores only the packages and the phase, and prints the check live, with no amounts", () => {
    expect(model.elements[BID_PACKAGES_SHEET]).toMatchObject({ kind: "sheet", number: "G-990" });
    const item = model.elements[BID_PACKAGES_BLOCK];
    if (item?.kind !== "drawing_item" || !item.block?.calc) throw new Error("missing the G-990 block");
    expect(item.block.calc).toEqual({ template: "kernel.bid_packages", options: bidPackagesSheetOptions(BID_PACKAGES_INPUT) });
    expect(JSON.stringify(item)).not.toContain("ft³");
    const text = block(model);
    expect(text).toContain("BP-23 HVAC | firm:csi_2018 23…; less dc-crah-1 | 2 | 27");
    expect(text).toContain("BP-05 | 05 12 00 — Count | 62 ea | 62");
    expect(text).toContain("Lines in no package | 1 (listed below)");
    expect(text).toContain("Elements in more than one package | None");
    expect(text).toContain("23 64 26 — Count | 1 ea | CRAH-1");
    expect(text).toContain("Phase 2");
    const svg = page(model);
    expect(svg).toContain("BID PACKAGE COVERAGE (LIVE FROM THE MODEL)");
    expect(svg).toContain("CRAH-1");
    expect(svg).not.toMatch(/\$|USD/);
    expect(JSON.stringify(model.elements["note-g990-bid-packages"])).toContain("cost.bidPackages");
  });

  it("redraws on any element: a new or recoded element can enter or leave a package", () => {
    const reads = sheetDependsOn(model, BID_PACKAGES_SHEET, { includeMarkups: false });
    expect(reads("col-dh-1", model.elements["col-dh-1"])).toBe(true);
    expect(reads("anything-new", undefined)).toBe(true);
  });

  it("prints a new gap when a steel member is recoded out of every package, and the same page again after the undo", () => {
    const before = page(model);
    const steel = split(model).packages[1]!.elementIds[0]!;
    const { model: edited, changeset } = commit(model, { type: "set_classification", elementIds: [steel], system: "firm:csi_2018", code: "09 91 23" } as Command);
    const s = split(edited);
    expect(s.packages[1]!.elementIds).not.toContain(steel);
    expect([...new Set(s.unassigned.flatMap((l) => l.elementIds))].sort()).toEqual([BID_PACKAGES_LEFT_OUT, steel].sort());
    const after = page(edited);
    expect(after).not.toBe(before);
    expect(block(edited)).toContain("09 91 23 — ");
    expect(block(edited)).toContain("BP-05 | 05 12 00 — Count | 61 ea | 61");

    const { model: undone } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(page(undone)).toBe(before);
    expect(block(undone)).toBe(block(model));
  });

  it("prints without findings", () => {
    expect(sheetProof(model, BID_PACKAGES_SHEET).findings).toEqual([]);
  });
});
