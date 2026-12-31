/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, elementsOfKind, executeCommand, gatedRecordFeatures, resolveConnectors, validateModel, withUpgradePolicy, worldConnector, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { readFpDevices } from "../../bim-first-party/src/fp-devices";
import example from "../examples/sprinkler-head-inlets";
import { building, defineScript, equipment, parts, runScript, searchReference, sliceModel, units, type ScriptContext } from "../src";

const { mm, ft, in: inch } = units;
const empty: ModelState = { modelId: "script-heads", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

async function run(script: ReturnType<typeof defineScript>, model: ModelState): Promise<ModelState> {
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:heads" });
  if (result.kind !== "edits") throw Error(JSON.stringify(result).slice(0, 900));
  return withUpgradePolicy(() => true, () => result.batches.reduce<ModelState>((m, command) => {
    const applied = executeCommand(m, command);
    if (!applied.ok) throw Error(applied.error.message);
    return { ...applied.model, revision: asRevision(m.revision + 1) };
  }, model));
}
const script = (body: (ctx: ScriptContext) => void) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: body });

/** Two placed heads of an older type: a body, a mark, and nothing a pipe can join. */
const older = (category: "pipe_accessory" | "generic" = "pipe_accessory") => run(script((ctx) => {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  const head = parts.part("Older sprinkler head", { category, type: "Pendent" });
  head.cylinder({ diameter: inch(1.1), height: mm(56) });
  ctx.edit({ type: "save_part_types", types: [{ typeId: "old.head", definition: head.build() }] });
  for (const [i, mark] of ["SP-1", "SP-2"].entries()) equipment.place(ctx, { level, type: "old.head", mark, at: { x: ft(10 * i), y: ft(0) }, height: ft(9), rotationDeg: 45 * i });
}), empty);
const PENDENT = { kind: "sprinkler", at: [mm(0), mm(0), mm(56)], facing: "top", size: inch(0.5) } as const;

test("the example joins four heads, and the wet reads list each one without a rating", async () => {
  const m = await run(example, empty);
  const heads = elementsOfKind(m.elements, "part");
  expect(heads.map((h) => h.mark).sort()).toEqual(["SP-1", "SP-2", "SP-3", "SP-4"]);
  for (const h of heads) expect(h.links?.inlet).toBeDefined();
  const read = readFpDevices(m, "ex-heads-wet");
  expect(read.map((d) => d.id).sort()).toEqual(heads.map((h) => h.id).sort());
  for (const d of read) expect(d).toMatchObject({ kind: "sprinkler", kGpmSqrtPsi: null, minPsi: null });
  expect(validateModel(m)).toEqual([]);
});

test("an older head gets its inlet where it stands", async () => {
  const before = await older();
  const after = await run(script((ctx) => { parts.addFpInlet(ctx, "SP-2", { ...PENDENT, k: units.of("k_factor", 5.6, "gpm/psi^0.5") }); }), before);
  const was = elementsOfKind(before.elements, "part");
  expect(elementsOfKind(after.elements, "part")).toEqual(was);
  const type = after.elements["old.head"];
  if (type?.kind !== "part_type") throw Error("the type is gone");
  expect(type.definition.typeValues).toMatchObject({ fp_device_kind: "sprinkler", fp_k_gpm_sqrt_psi: expect.closeTo(5.6, 6) });
  expect(type.definition.typeValues.fp_min_psi).toBeUndefined();
  const [inlet] = resolveConnectors(type.definition, {});
  if (!inlet) throw Error("no inlet");
  for (const h of was) expect(worldConnector(h, inlet)).toMatchObject({ position: { x: h.position.x, y: h.position.y, z: expect.closeTo(9 * 304.8 + 56, 6) }, direction: { x: 0, y: 0, z: 1 } });
});

test("it never changes a port, and says what to do with a head the reads can't count", async () => {
  const add = (ctx: ScriptContext) => { parts.addFpInlet(ctx, "SP-1", PENDENT); };
  const once = await run(script(add), await older());
  await expect(run(script(add), once)).rejects.toThrow(/already has a port \(inlet\)/);
  await expect(older("generic").then((m) => run(script(add), m))).rejects.toThrow(/stored as generic.*equipment\.changeType/);
  await expect(older().then((m) => run(script((ctx) => { parts.addFpInlet(ctx, "SP-9", PENDENT); }), m))).rejects.toThrow(/was not found/);
});

test("a search for the reported problem finds the heads and the fix", () => {
  expect(searchReference("sprinkler head missing connector").slice(0, 5).map((r) => r.name)).toContain("parts.addFpInlet");
});
