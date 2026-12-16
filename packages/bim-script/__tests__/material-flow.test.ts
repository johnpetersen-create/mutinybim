import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, equipment, parts, runScript, sliceModel, units, type MaterialFlowReport, type MaterialFlowSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const rectangle = (x: number, y: number, w: number, d: number) =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d }].map((p) => ({ x: p.x * 1000, y: p.y * 1000 }));

const plan: MaterialFlowSpec = {
  zones: [{ id: "receive", role: "receiving", spaceId: "receive-room", label: "Receiving" },
    { id: "storage", role: "storage", spaceId: "storage-room", label: "Storage" },
    { id: "process", role: "processing", spaceId: "process-room", label: "Processing" },
    { id: "dispatch", role: "dispatch", spaceId: "dispatch-room", label: "Dispatch" }],
  routes: [{ id: "r1", from: "receive", to: "storage", requiresSharedBoundary: true, path: [at(1, 2), at(4, 2)] },
    { id: "r2", from: "storage", to: "process", requiresSharedBoundary: true, path: [at(4, 2), at(7.5, 2)] },
    { id: "r3", from: "process", to: "dispatch", requiresSharedBoundary: true, path: [at(7.5, 2), at(10.5, 2)] }],
  equipment: [{ partId: "equipment-1", zoneId: "process" }],
};

function apply(head: ModelState, cmd: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(head, cmd));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: (head.revision + 1) as Revision };
}

async function fixture() {
  let head: ModelState = { modelId: "material-flow-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Production floor", elevation: units.m(0) });
      ctx.edit({ type: "create_space", spaces: ["receive", "storage", "process", "dispatch"].map((name, i) => ({
        spaceId: `${name}-room`, number: String(i + 1), name, levelId: level,
        outline: rectangle(i * 3, 0, 3, 4), origin: { kind: "drawn" as const },
      })) });
      const b = parts.part("Synthetic packaging machine", { category: "mechanical_equipment", type: "Machine" });
      b.box({ length: units.m(2), width: units.m(1), height: units.m(1) });
      ctx.edit({ type: "save_part_types", label: "Synthetic packaging machine", types: [{ typeId: "test.machine", definition: b.build() }] });
      equipment.place(ctx, { id: "equipment-1", type: "test.machine", level, at: at(7.5, 2), rotationDeg: 90 });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), scriptHash: "create-layout-flow", values: {} });
  if (out.kind !== "edits") throw new Error("Expected layout fixture.");
  for (const batch of out.batches) head = apply(head, batch);
  return head;
}

async function review(head: ModelState, spec: MaterialFlowSpec, serviceIds: string[] = []) {
  const ids = [...new Set([...spec.zones.map((zone) => zone.spaceId), ...spec.equipment.map((item) => item.partId), ...serviceIds])];
  const partTypes = [...new Set(spec.equipment.flatMap((item) => {
    const part = head.elements[item.partId];
    return part?.kind === "part" ? [part.typeId] : [];
  }))];
  const script = defineScript({ kind: "layout", reads: { ids, levels: true, partTypes }, parameters: {},
    run(ctx) { ctx.report("Flow review", building.materialFlow(ctx, spec)); } });
  const result = await runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), scriptHash: "material-flow", values: {} });
  if (result.kind !== "edits" || result.steps !== 0 || !result.report?.length) throw new Error("Expected a read-only report.");
  return result.report[0]!.value as unknown as MaterialFlowReport;
}

it("marks only the adjacent handling routes and assigned equipment when a saved processing space moves", async () => {
  const before = await fixture();
  const first = await review(before, { ...plan, expected: { modelId: before.modelId, revision: before.revision } });
  expect(first).toMatchObject({ purpose: "layout_coordination_only", comparison: { state: "not_requested" },
    routes: [
      { state: "endpoints_in_named_zones", sharedBoundary: true, declaredPlanLength: { kind: "length", unit: "mm", value: 3000 } },
      { state: "endpoints_in_named_zones", sharedBoundary: true },
      { state: "endpoints_in_named_zones", sharedBoundary: true },
    ], equipment: [{ location: "within_named_zone", footprint: expect.arrayContaining([{
      x: { kind: "length", unit: "mm", value: expect.closeTo(7000) }, y: { kind: "length", unit: "mm", value: expect.closeTo(1000) },
    }]) }] });
  const after = apply(before, { type: "edit_space", spaceId: "process-room", outline: rectangle(6, 6, 3, 4) });
  const saved = JSON.stringify(after);
  const next = await review(after, { ...plan, previous: first.footprints });
  expect(next).toMatchObject({ comparison: { state: "compared_supplied_receipt", previous: first.snapshot },
    zones: [{ changed: "unchanged" }, { changed: "unchanged" }, { changed: "changed" }, { changed: "unchanged" }],
    routes: [{ state: "endpoints_in_named_zones", reviewBecauseZonesChanged: [] },
      { state: "endpoint_outside_zone", sharedBoundary: false, reviewBecauseZonesChanged: ["process"] },
      { state: "endpoint_outside_zone", sharedBoundary: false, reviewBecauseZonesChanged: ["process"] }],
    equipment: [{ location: "not_within_named_zone", changed: "unchanged", reviewBecauseZoneChanged: true }],
  });
  expect(JSON.stringify(after)).toEqual(saved);
  const wrong = await review(after, { ...plan, previous: { ...first.footprints, snapshot: { ...first.snapshot, modelId: "other" } } });
  expect(wrong.comparison.state).toBe("receipt_mismatch");
  expect(wrong.zones.every((z) => z.changed === null)).toBe(true);
  await expect(review(after, { ...plan, expected: first.snapshot })).rejects.toThrow(/revision changed/);
});

it("does not infer adjacency from a corner touch, an unread record or a copied service assertion", async () => {
  const before = await fixture();
  const moved = apply(before, { type: "edit_space", spaceId: "storage-room", outline: rectangle(3, 4, 3, 3) });
  const result = await review(moved, { ...plan, routes: [{ ...plan.routes[0]!, path: [at(1, 2), at(4, 5)] }],
    equipment: [...plan.equipment, { partId: "missing-machine", zoneId: "process" }] });
  expect(result.routes[0]).toMatchObject({ state: "required_boundary_missing", sharedBoundary: false });
  expect(result.equipment[1]).toMatchObject({ location: "unresolved", footprint: [] });
  const showroom = createShowcaseDemoModel("material-flow-showcase");
  const pump = showroom.elements["rp-1"];
  if (pump?.kind !== "part") throw new Error("Expected the fixture pump.");
  const conn = Object.entries(pump.served ?? {}).find(([, id]) => id === "ckt-lp-rp1");
  if (!conn) throw new Error("Expected the fixture pump connection.");
  const pinned: MaterialFlowSpec = { zones: [{ id: "equipment", role: "processing", spaceId: "sp-101", label: "Example processing" }], routes: [],
    equipment: [{ partId: pump.id, zoneId: "equipment", expectedConnections: [{ connector: conn[0], kind: "service", elementId: conn[1] }] }] };
  expect((await review(showroom, pinned, [conn[1]])).equipment[0]?.services).toEqual([{ connector: conn[0], kind: "service", elementId: conn[1], state: "matched" }]);
  // The reader includes native part dependencies automatically. Simulate a missing reciprocal row, not a narrow manifest alone.
  const missingReciprocal = { ...showroom, elements: Object.fromEntries(Object.entries(showroom.elements).filter(([id]) => id !== conn[1])) };
  expect((await review(missingReciprocal, pinned)).equipment[0]?.services[0]?.state).toBe("unresolved");
});
