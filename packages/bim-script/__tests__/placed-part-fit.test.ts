/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/check-placed-part-fit";
import { building, checks, defineScript, equipment, kitDeclarations, kitExample, lintScript, parts, runScript, searchReference, sliceModel, units, type PlacedPartFitSpec } from "../src";
import { typeCheck } from "./support/type-check";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "placement-study", revision: 1 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const slice = (complete = true) => sliceModel(empty, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, complete ? { moveLinkInventoryComplete: true } : {});
const mm = units.mm;

it("finds and runs the synthetic native fixture, without staging a placement change", async () => {
  expect(searchReference("checks.placedPartFit", 3).map(x => x.name)).toContain("checks.placedPartFit");
  const source = kitExample("check-placed-part-fit")!.source;
  expect(lintScript(source)).toEqual([]);
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/check-placed-part-fit.ts", source]]))).toEqual([]);
  const out = await runScript(example, { slice: slice(), values: {}, scriptHash: "sha256:placement" });
  expect(out.report?.map(r => [r.label, r.value])).toEqual([
    ["Above low obstruction", { state: "clear", staticOnly: true, contacts: [], unresolved: [], heightMm: 12.7 }],
    ["At high obstruction", { state: "blocked", staticOnly: true, contacts: ["HIGH"], unresolved: [], heightMm: 12.7 }],
    ["Far static destination", { state: "clear", staticOnly: true, contacts: [], unresolved: [], heightMm: 12.7 }],
    ["Different height", { state: "not-proven", reason: "height-change-not-checked" }],
    ["Straight route to far destination", { state: "blocked", meets: ["HIGH"] }],
  ]);
  expect(out.kind).toBe("edits");
  if (out.kind !== "edits") throw Error("fixture should be a layout");
  expect(out.batches.flatMap(b => b.commands).filter(c => c.type === "move_elements" || c.type === "rotate_elements" || c.type === "delete_elements")).toEqual([]);
  const unknown = await runScript(example, { slice: slice(false), values: {}, scriptHash: "sha256:placement-with-unknown-links" });
  expect(unknown.report?.[0]?.value).toMatchObject({ state: "not-proven", unresolved: ["$linked-inventory"] });
  expect(unknown.report?.[1]?.value).toMatchObject({ state: "blocked", contacts: ["HIGH"], unresolved: ["$linked-inventory"] });
});

it("captures typed requests before await and refuses malformed options or a changed working model", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    async run(ctx) {
      const level = building.level(ctx, { name: "Unit study", elevation: mm(1000) });
      const box = parts.part("Test block", { type: "Test", category: "generic" });
      box.box({ length: mm(100), width: mm(100), height: mm(100) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: "example.unit-block", definition: box.build() }] });
      const { id } = equipment.place(ctx, { level, type: "example.unit-block", at: { x: mm(0), y: mm(0) }, height: mm(12.7) });
      const target: PlacedPartFitSpec = { partId: id, at: { x: units.m(0.5), y: mm(0) }, rotation: units.of("angle", 90, "deg"), height: mm(12.7) };
      const equivalent = { ...target, at: { x: mm(500), y: mm(0) } };
      const answer = await checks.placedPartFit(ctx, target);
      expect(answer).toMatchObject({ state: "clear", candidate: { id, offsetMm: 12.7, position: { x: 500, y: 0 } } });
      expect(await checks.placedPartFit(ctx, equivalent)).toEqual(answer);
      const changed = { ...target, at: { ...target.at } };
      const pending = checks.placedPartFit(ctx, changed);
      changed.at.x = mm(1000);
      expect(await pending).toEqual(answer);
      let invoked = false;
      for (const bad of [
        { ...target, height: 0.0127 }, { ...target, rotation: mm(90) },
        { ...target, at: { x: units.of("time", 1, "s"), y: mm(0) } },
        { ...target, get height() { invoked = true; return mm(12.7); } },
      ]) await expect(checks.placedPartFit(ctx, bad as unknown as PlacedPartFitSpec)).rejects.toThrow(/plain part ID/);
      expect(invoked).toBe(false);
      await expect(checks.placedPartFit(ctx, { ...target, optionNobodyReads: true } as PlacedPartFitSpec)).rejects.toThrow(/optionNobodyReads/);
      await expect(checks.placedPartFit(ctx, { ...target, at: { ...target.at, z: mm(1) } } as PlacedPartFitSpec)).rejects.toThrow(/"z"/);
      const old = checks.placedPartFit(ctx, target);
      ctx.edit({ type: "move_elements", ids: [id], delta: { x: 10, y: 0 } });
      expect(await old).toEqual({ state: "not-proven", reason: "working-model-changed" });
      ctx.report("controls", "passed");
    },
  });
  const out = await runScript(script, { slice: slice(), values: {}, scriptHash: "sha256:placement-controls" });
  expect(out.report?.[0]?.value).toBe("passed");
});
