/**
 * @jest-environment node
 *
 * Sheet G-935 (#2274): the quantity change between two issues of the set, the
 * site before the C-101 storm network and after it. A live calculation block
 * that stores only the two issue names and the storm elements Issue 2 added,
 * and measures them again, with the kernel measure `cost.versionDelta` reads
 * between saved versions, each time the sheet draws or prints. An edit to a
 * storm element changes the printed lines and its undo prints the page again
 * exactly. Quantities only: the sheet prints no amount. The pipe lines read
 * "reinforced concrete pipe", not "pipe pipe" (#2656). Beside the lines it
 * counts the same elements per kind from the model diff.
 */
import { buildSheetSceneFor, planCommit, renderCalcBlock, sceneToSvg, sheetDependsOn, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { quantityChangeOf, quantityChangeSheetSpec, quantityChangeSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { VERSION_DELTA_BLOCK, VERSION_DELTA_INPUT, VERSION_DELTA_SHEET, VERSION_DELTA_STORM, showcaseVersionDelta } from "../src/seed/showcase-version-delta";

const model = createShowcaseDemoModel();

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, VERSION_DELTA_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ").replace(/&quot;/g, "\"");

function block(m: ModelState): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[VERSION_DELTA_BLOCK];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("G-935 has no quantity change block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}

const actor = { id: "g935-test", name: "G-935 test", kind: "human" } as const;
function commit(head: ModelState, command: Command, history: readonly Changeset[] = []) {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: "g935-test-" + command.type, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
}

describe("Showcase G-935: quantity change between issues", () => {
  it("measures the storm structures and pipes Issue 2 adds, each line with its elements", () => {
    const lines = showcaseVersionDelta(model);
    // From C-301, CI-1 is 54 ft east of SMH-1, CI-2 is 52 ft away at
    // 7 degrees west of north, and OF-1 is 18 ft west. The model snaps
    // each port to whole mm before measuring the three sloped runs.
    const mm = (feet: number) => Math.round(feet * 304.8);
    const skew = 7 * Math.PI / 180;
    const branch = (direction: number) => mm(-14 + 52 * direction) - mm(-14);
    const east = Math.hypot(mm(40) - mm(-14), mm(-4.40) - mm(-4.85));
    const north = Math.hypot(branch(-Math.sin(skew)), branch(Math.cos(skew)), mm(-4.45) - mm(-4.75));
    const west = Math.hypot(mm(-14) - mm(-32), mm(-4.95) - mm(-5.25));
    expect(lines[3]?.delta).toBeCloseTo((east + north) / 1000, 6);
    expect(lines[4]?.delta).toBeCloseTo(west / 1000, 6);
    expect(lines.map((l) => l.label)).toEqual([
      "+1 manhole",
      "+1 outfall",
      "+2 storm inlet",
      '+106 ft of 15" reinforced concrete pipe',
      '+18 ft of 18" reinforced concrete pipe',
    ]);
    expect(lines.every((l) => !/pipe pipe/i.test(l.label))).toBe(true);
    expect(lines.find((l) => l.label.startsWith("+106"))?.contributors?.map((c) => c.elementId)).toEqual(["st-101-s1", "st-102-s1"]);
    expect(lines.find((l) => l.label === "+2 storm inlet")?.contributors?.map((c) => c.elementId)).toEqual(["ci-1", "ci-2"]);
  });

  it("measures the same named set as the block for padded and repeated IDs", () => {
    const read = (ids: string[]) => withModelStatePacks(model, () => quantityChangeOf(model, ids));
    const expected = read(["ci-1"]);
    expect(expected.lines.map((line) => line.label)).toEqual(["+1 storm inlet"]);
    expect(read([" ci-1 ", "ci-1", "ci-1"])).toEqual(expected);
    expect(read([" ci-1 "])).toEqual(expected);
    expect(read(["gone", " gone ", "constructor"]).missing).toEqual(["gone", "constructor"]);
    expect(expected.elementCounts).toEqual([{ kind: "part", added: 1, modified: 0, removed: 0 }]);
    expect(read(["gone"]).elementCounts).toEqual([]);
  });

  it("stores only what it compares and prints the lines live, with no amounts", () => {
    expect(model.elements[VERSION_DELTA_SHEET]).toMatchObject({ kind: "sheet", number: "G-935" });
    const item = model.elements[VERSION_DELTA_BLOCK];
    if (item?.kind !== "drawing_item" || !item.block?.calc) throw new Error("missing the G-935 block");
    // The two issue names and the elements Issue 2 added: no measured line is stored.
    expect(item.block.calc).toEqual({ template: "kernel.quantity_change", options: quantityChangeSheetOptions(VERSION_DELTA_INPUT) });
    expect(JSON.stringify(item)).not.toContain("reinforced concrete pipe");
    expect(model.elements["note-g935-version-change-table"]).toBeUndefined();
    const text = block(model);
    expect(text).toContain('+106 ft of 15" reinforced concrete pipe | Length | ');
    expect(text).toContain("+2 storm inlet | Count | CI-1, CI-2");
    expect(text).toContain("Issue 1 (site, before storm) is this model without them, not a saved copy");
    // Beside the lines, the same elements counted per kind from the model diff (#2274 step 1).
    expect(text).toContain("Section: Elements changed by kind\nElement kind | Added | Modified | Removed\npart | 4 | 0 | 0\nrun segment | 3 | 0 | 0\nTotal | 7 | 0 | 0");
    const svg = page(model);
    expect(svg).toContain("QUANTITY CHANGE SUMMARY (LIVE FROM THE MODEL)");
    expect(svg).toContain("+2 STORM INLET");
    expect(svg).toMatch(/REINFORCED CONCRETE\s*(<[^>]+>\s*)*PIPE/);
    expect(svg).not.toContain("PIPE PIPE");
    expect(svg).not.toMatch(/\$|USD/);
    expect(JSON.stringify(model.elements["note-g935-version-change"])).toContain("cost.versionDelta");
  });

  it("redraws when a storm element changes: the sheet reads every element the block names", () => {
    const reads = sheetDependsOn(model, VERSION_DELTA_SHEET, { includeMarkups: false });
    for (const id of VERSION_DELTA_STORM) expect(reads(id, model.elements[id])).toBe(true);
    // Gone from the model, it still counts, so the undo that brings it back redraws too.
    expect(reads("st-103-s1", undefined)).toBe(true);
  });

  it("keeps the header, input and counts in step when an unplaced view is deleted and restored", () => {
    const viewId = "g935-unplaced-detail";
    const input = { from: "Issue 1", to: "Issue 2", added: [viewId] };
    const { model: added } = commit(model, {
      type: "create_view", viewId, name: "Unplaced detail", viewType: "detail",
      crop: { min: { x: 0, y: 0 }, max: { x: 1000, y: 1000 } },
    } as Command);
    const { model: deleted, changeset } = commit(added, { type: "delete_view", viewId } as Command);
    const { model: restored } = commit(deleted, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(deleted.elements[viewId]).toMatchObject({ deleted: true });
    for (const [state, count] of [[added, 1], [deleted, 0], [restored, 1]] as const) {
      const sheet = quantityChangeSheetSpec(state, input);
      expect(sheet.inputs[0]).toMatchObject({
        basis: expect.stringContaining(`${count} of the 1 element`), bind: { value: count },
      });
      expect(quantityChangeOf(state, input.added).elementCounts).toEqual(
        count ? [{ kind: "view", added: 1, modified: 0, removed: 0 }] : [],
      );
    }
  });

  it("prints new lines after a storm pipe is deleted, and the same page again after the undo", () => {
    const before = page(model);
    expect(before.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/\s+/g, " ")).toContain('+18 ft OF 18" REINFORCED CONCRETE PIPE');
    const { model: edited, changeset } = commit(model, { type: "delete_elements", ids: ["st-103-s1"], policy: "disconnect" } as Command);
    expect(edited.elements["st-103-s1"]).toBeUndefined();
    expect(showcaseVersionDelta(edited).map((l) => l.label)).toEqual(["+1 manhole", "+1 outfall", "+2 storm inlet", '+106 ft of 15" reinforced concrete pipe']);
    const after = page(edited);
    expect(after).not.toBe(before);
    expect(after).not.toContain('+18 ft OF 18" REINFORCED CONCRETE PIPE');
    expect(block(edited)).toContain("no longer in the model: st-103-s1");
    expect(block(edited)).toContain("run segment | 2 | 0 | 0\nTotal | 6 | 0 | 0");

    const { model: undone } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(page(undone)).toBe(before);
    expect(block(undone)).toBe(block(model));
  });

  it("prints without findings", () => {
    expect(sheetProof(model, VERSION_DELTA_SHEET).findings).toEqual([]);
  });
});
