/** @jest-environment node */
import { resolve } from "node:path";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES, searchReference } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

const repoRoot = resolve(__dirname, "../../..");
const example = KIT_EXAMPLE_SOURCES["level-area-coverage"]!;
const run = (saved: ModelState, source = example) => runScriptThroughCoreTools(saved, source, { repoRoot, apply: true, acceptReports: true });
const rect = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
function fixture(): ModelState {
  let model: ModelState = { modelId: "synthetic-tiered-office", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const land = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = { ...result.model, revision: asRevision(model.revision + 1) };
  };
  for (const [levelId, elevationMm] of [["below", -3000], ["ground", 0], ["mezz", 1700], ["setback", 3200]] as const) {
    land({ type: "create_level", levelId, name: levelId, elevationMm });
  }
  land({ type: "create_element", kind: "slab", elementId: "below-slab", levelId: "below", placement: { kind: "area", outline: rect(-2000, 0, 6000, 6000) }, size: { thicknessMm: 200 } });
  land({ type: "create_element", kind: "slab", elementId: "ground-west", levelId: "ground", placement: { kind: "area", outline: rect(0, 0, 7000, 6000),
    holes: [rect(5500, 1000, 1000, 2000)] }, size: { thicknessMm: 200 } });
  land({ type: "create_element", kind: "slab", elementId: "ground-east", levelId: "ground", placement: { kind: "area", outline: rect(6000, 0, 5000, 6000) }, size: { thicknessMm: 200 } });
  land({ type: "create_element", kind: "slab", elementId: "mezz-slab", levelId: "mezz", placement: { kind: "area", outline: rect(2000, 1000, 4000, 3000),
    holes: [rect(4000, 1700, 1000, 1000)] }, size: { thicknessMm: 180 } });
  land({ type: "create_element", kind: "slab", elementId: "setback-slab", levelId: "setback", placement: { kind: "area", outline: rect(2000, 0, 5000, 4500) }, size: { thicknessMm: 200 } });
  land({ type: "create_space", spaces: [{ spaceId: "ground-occupied", levelId: "ground", number: "01", name: "Reviewed Office Area", outline: rect(0, 0, 8000, 4000) }] });
  return model;
}
const area = (value: number) => ({ kind: "area", value });

test("saved basement, ground, mezzanine and setback report area without duplicate slabs, holes or projections", async () => {
  const saved = fixture(), result = await run(saved);
  expect(result.preview?.status).toBe("reported");
  expect(result.preview?.report).toMatchObject([{ value: { state: "checked", snapshot: { modelId: saved.modelId, revision: saved.revision },
    levels: [
      { levelId: "below", elevation: { kind: "length", value: -3 }, role: "basement", netSlabArea: area(36) },
      { levelId: "ground", role: "ordinary", grossFloorFootprint: area(66), netSlabArea: area(65), sharedSlabArea: area(5),
        coveredRoomArea: area(31), unclaimedSlabArea: area(34) },
      { levelId: "mezz", role: "mezzanine", grossFloorFootprint: area(12), netSlabArea: area(11) },
      { levelId: "setback", role: "setback", netSlabArea: area(22.5) },
    ],
    totalsAcrossLevels: { grossFloorFootprint: area(136.5), netSlabArea: area(134.5), coveredRoomArea: area(31),
      sharedSlabArea: area(5), unclaimedSlabArea: area(103.5) },
    netPlanProjection: area(78),
  } }]);
  expect(result.applied).toBeNull();
  expect(result.model).toEqual(saved);
}, 120_000);

test("unread, ambiguous or stale native level evidence does not produce a zero or partial total", async () => {
  const saved = fixture();
  const missing = await run(saved, example.replace('"ground-east", "ground-occupied"', '"ground-occupied"'));
  expect(missing.preview?.report).toMatchObject([{ value: { state: "not_checked", ids: ["ground-east"] } }]);
  const noLevels = await run(saved, example.replace('levels: true, ', ''));
  expect(noLevels.preview?.report).toMatchObject([{ value: { state: "not_checked", reason: expect.stringMatching(/Add reads.levels/) } }]);
  const stale = await run(saved, example.replace('datumLevelId: "ground",', 'expected: { modelId: "wrong-saved-model", revision: 1 }, datumLevelId: "ground",'));
  expect(stale.preview?.report).toMatchObject([{ value: { state: "not_checked", reason: expect.stringMatching(/saved revision changed/) } }]);
  const mezz = saved.elements["mezz"];
  if (mezz?.kind !== "level") throw new Error("Missing mezzanine fixture");
  const duplicate = { ...saved, elements: { ...saved.elements, [mezz.id]: { ...mezz, elevationMm: 0 } } };
  expect((await run(duplicate)).preview?.report).toMatchObject([{ value: { state: "not_checked", reason: expect.stringMatching(/distinct readable native elevations/) } }]);
  const wrongRole = await run(saved, example.replace('datumLevelId: "ground"', 'datumLevelId: "below"'));
  expect(wrongRole.preview?.report).toMatchObject([{ value: { state: "not_checked", reason: expect.stringMatching(/lie below/) } }]);
  const slab = saved.elements["mezz-slab"];
  if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Missing slab geometry fixture");
  const unsupported = { ...saved, elements: { ...saved.elements, [slab.id]: { ...slab, placement: { ...slab.placement, offsetMm: 10 } } } };
  expect((await run(unsupported)).preview?.report).toMatchObject([{ value: { state: "not_checked", ids: [slab.id] } }]);
}, 120_000);

test("whole-model and level-kind reads cover levels, but selecting every ID does not declare that scope", async () => {
  const saved = fixture();
  for (const source of [
    example.replace(/reads: \{ levels: true, ids: \[.*?\] \}/, "reads: { all: true }"),
    example.replace("levels: true,", 'kinds: ["level"],'),
  ]) {
    expect(source).not.toBe(example);
    expect((await run(saved, source)).preview?.report).toMatchObject([{ value: { state: "checked", netPlanProjection: area(78) } }]);
  }
  const byId = example.replace('levels: true, ids: [', 'ids: ["below", "ground", "mezz", "setback", ');
  expect((await run(saved, byId)).preview?.report).toMatchObject([{ value: { state: "not_checked", reason: expect.stringMatching(/Add reads.levels/) } }]);
}, 120_000);

test("a unit change invalidates saved evidence while a no-op leaves it readable", async () => {
  const saved: ModelState = { ...fixture(), settings: { ...DEFAULT_SETTINGS, unitSystem: "imperial" } };
  const withUnits = (unit: string) => runScriptThroughCoreTools(saved,
    example.replace("ctx.report(", `building.setUnitSystem(ctx, "${unit}"); ctx.report(`), { repoRoot, apply: false, acceptReports: true });
  const same = await withUnits("imperial");
  expect(same.preview?.report).toMatchObject([{ value: { state: "checked", netPlanProjection: area(78) } }]);
  const changed = await withUnits("metric");
  expect(changed.preview?.status).toBe("previewed");
  expect(changed.preview?.report).toMatchObject([{ value: { state: "not_checked", reason: expect.stringMatching(/without proposing edits/) } }]);
  expect(changed.model).toBe(saved);
}, 120_000);

test.each(["plan projection", "overlapping slabs"])("finds the saved level read for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("building.levelAreaCoverage");
});
