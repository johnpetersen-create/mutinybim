/**
 * @jest-environment node
 *
 * A drain may get smaller at a pump's inlet, and nowhere else on its way down. That holds for one an import brought in
 * flatter than its system asks for, in the check of a model just opened (`openedModelIssues`) as in the model's own.
 */
import { asRevision, DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { openedModelIssues } from "../../bim-kernel/src/import/flat-drains";
import { building, defineScript, equipment, parts, routes, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();
const { ft, in: inch } = units;

/** A 3/4 in. condensate drain into the 1/4 in. inlet of `part`, then set to 1/16 in. per ft and marked as an import marks it. */
async function flatDrainInto(part: string): Promise<{ readonly model: ModelState; readonly landing: ReadonlySet<ElementId> }> {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      const def = parts.part("Condensate pump", { category: "pipe_accessory", type: "1/4 in. inlet" });
      def.box({ length: inch(10), width: inch(6), height: inch(6) });
      def.connector("back", { id: "in", label: "Inlet", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.25), flowDirection: "in" });
      ctx.edit({ type: "save_part_types", label: "Pump", types: [{ typeId: "test.pump", definition: def.build() }] });
      const pump = equipment.place(ctx, { id: "cp-1", level, type: "test.pump", at: { x: ft(6), y: ft(0) }, height: ft(1), mark: "CP-1" });
      routes.along(ctx, {
        id: "cd", level, domain: "pipe", size: routes.pipe(inch(0.75), "pvc"), system: { id: "sys-cd", kind: "condensate", name: "Condensate" },
        slope: { rise: inch(0.25), per: ft(1) }, to: routes.atConnector(pump.id, "in"), points: [{ x: ft(0), y: ft(0) }],
      });
    },
  });
  const empty: ModelState = { modelId: "pump", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, async () => {
    const out = await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:pump" });
    if (out.kind !== "edits") throw new Error(out.kind);
    let model = empty;
    for (const command of out.batches.flatMap((b) => b.commands)) {
      const done = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!done.ok) throw new Error(done.error.message);
      model = done.model;
    }
    const fitting = Object.values(model.elements).find((e) => e.kind === "run_fitting" && e.fittingType === "transition");
    if (fitting?.kind !== "run_fitting") throw new Error("no transition");
    const low = fitting.ports.find((p) => p.link?.elementId === "cp-1")!.position.z;
    const flat = <P extends { readonly z: number }>(p: P): P => ({ ...p, z: low + (p.z - low) / 4 });
    const flatten = (el: BimElement): BimElement => {
      if (el.kind === "run_segment") return { ...el, start: flat(el.start), end: flat(el.end), provenance: { ifcSlopeAtImport: 0.0625 } };
      if (el.kind === "run_fitting") return { ...el, position: flat(el.position), ports: el.ports.map((p) => ({ ...p, position: flat(p.position) })) };
      return el.kind === "part_type" ? { ...el, definition: { ...el.definition, familyName: part } } : el;
    };
    const elements = Object.fromEntries(Object.entries(model.elements).map(([id, el]) => [id, flatten(el)]));
    return { model: { ...model, elements }, landing: new Set(Object.values(elements).filter((e) => e.kind === "run_segment" || e.kind === "run_fitting").map((e) => e.id)) };
  });
}

it("takes a flat drain into a smaller pump inlet, in a model just opened too", async () => {
  const { model, landing } = await flatDrainInto("Condensate pump");
  expect(landing.size).toBeGreaterThan(1);
  expect(openedModelIssues(model.elements, landing, model.settings)).toEqual([]);
  expect(validateModel(model)).toEqual([]);
});

it("still names the fitting where what it reaches is no pump", async () => {
  const { model, landing } = await flatDrainInto("Tank");
  expect(openedModelIssues(model.elements, landing, model.settings).map((i) => i.message)).toEqual([expect.stringMatching(/can't get smaller in the direction of flow/)]);
  expect(validateModel(model).map((i) => i.message)).toEqual([expect.stringMatching(/can't get smaller in the direction of flow/)]);
});
