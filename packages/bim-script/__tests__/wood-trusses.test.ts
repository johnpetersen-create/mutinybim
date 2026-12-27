/**
 * @jest-environment node
 *
 * building.woodTruss, placeWoodTrusses, woodTrussData and setWoodTrussData: two synthetic shop drawings entered, placed,
 * revised, scheduled, drawn in elevation and written to IFC as an assembly of their members.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, buildViewScene, elementClass, elementViewCategory, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartInstance, type PartTypeElement, type Revision } from "@permitzip/bim-kernel";
import { exportIfc } from "@permitzip/bim-ifc";
import { building, defineScript, documents, runScript, searchReference, sliceModel, units, type ScriptContext, type ScriptDefinition, type ScriptOutput, type WoodTrussSpec } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import trussExample from "../examples/wood-trusses";

installFirstPartyAddOns();

const { ft, in: inch } = units;
const lbf = (n: number) => units.of("force", n, "lbf");
const READS = { levels: true, kinds: ["wall", "part", "part_type"] };

function runCmds(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
const empty = (): ModelState => ({ modelId: "wood-trusses", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function exec(model: ModelState, script: ScriptDefinition): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wood-trusses" }));
  return { output, model: output.kind === "edits" ? runCmds(model, output.batches) : model };
}
const layout = (run: (ctx: ScriptContext, level: string) => void) => defineScript({
  kind: "layout", parameters: {}, reads: READS,
  run(ctx) { run(ctx, building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) })); },
});
async function failure(run: (ctx: ScriptContext, level: string) => void): Promise<string> {
  try {
    await exec(empty(), layout(run));
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return "";
}
const partsOf = (m: ModelState) => Object.values(m.elements).filter((e): e is PartInstance => e.kind === "part");
const typesOf = (m: ModelState) => Object.values(m.elements).filter((e): e is PartTypeElement => e.kind === "part_type");

const T1: WoodTrussSpec = {
  id: "t1", mark: "T1", configuration: "fink", span: ft(28), pitch: 6, heel: inch(9), overhang: inch(16), spacing: inch(24),
  lumber: { topChord: { size: "2x6", grade: "SP No.2" }, bottomChord: "2x4", webs: "2x4" },
  bearings: [{ from: inch(0), width: inch(3.5), down: lbf(1240) }, { from: inch(332.5), width: inch(3.5), down: lbf(1240) }],
  source: "Drawing T1",
};
// A placed king post of three members and two plates: small enough to read its file.
const KP: WoodTrussSpec = {
  id: "kp", mark: "KP1", configuration: "king_post", span: ft(16), pitch: 6, heel: inch(9), plies: 2,
  lumber: { topChord: { size: "2x6", grade: "SP No.2" }, bottomChord: "2x4", webs: "2x4" },
  plates: [{ at: "B1", length: inch(5), width: inch(6), offset: { z: inch(1) }, type: "20 ga" }],
  bearings: [{ from: inch(0), width: inch(3.5) }, { from: inch(188.5), width: inch(3.5) }],
};

describe("the wood-trusses example", () => {
  it("places nine trusses at 24 in. and a two-ply girder, and follows a revised web", async () => {
    const { output, model } = await exec(empty(), trussExample);
    const placed = partsOf(model);
    const [t1, t2] = [typesOf(model).find((t) => t.definition.typeName === "T1"), typesOf(model).find((t) => t.definition.typeName === "T2")];
    const run = placed.filter((p) => p.typeId === t1?.id && p.planned === undefined);
    expect(run).toHaveLength(9);
    expect(placed.filter((p) => p.typeId === t2?.id)).toHaveLength(1);
    const ys = run.map((p) => ("position" in p && p.position ? p.position.y : Number.NaN)).sort((a, b) => a - b);
    expect(ys.slice(1).map((y, i) => y - (ys[i] ?? 0))).toEqual(Array(8).fill(expect.closeTo(609.6, 0)));
    for (const p of placed) {
      expect(elementClass(model.elements, p)).toBe("struct.wood_truss");
      expect(elementViewCategory(model.elements, p)).toBe("structure");
    }
    const report = (label: string) => output.report?.find((r) => r.label === label)?.value;
    expect(report("T1")).toMatchObject({ placed: 9, check: [], members: { TC1: "2x6, 208.5 in.", W1: expect.stringMatching(/^2x4/), W2: expect.stringMatching(/^2x6/) } });
    expect(report("T2")).toMatchObject({ placed: 1, plies: 2, check: [] });
    // The supplier's 10 psf dead load against the engineer's 15.
    expect(report("T1 loads against the engineer's criteria (psf)")).toEqual([
      { load: "topLive", criterion: 20, supplier: 20, short: false }, { load: "topDead", criterion: 15, supplier: 10, short: true }, { load: "bottomDead", criterion: 10, supplier: 10, short: false },
    ]);
  });

  it.each(["roof truss", "enter a truss shop drawing", "metal plate connected truss"])("%s finds it", (query) => {
    expect(searchReference(query, 5).map((h) => h.name).some((n) => n === "building.woodTruss" || n === "wood-trusses")).toBe(true);
  });
});

describe("building.woodTruss", () => {
  it("saving the same truss again is no change; a change follows to every placed truss", async () => {
    const first = await exec(empty(), layout((ctx, level) => { building.placeWoodTrusses(ctx, { truss: building.woodTruss(ctx, T1).type, level, at: { x: ft(0), y: ft(0) }, height: ft(9), count: 3, id: "run" }); }));
    expect(partsOf(first.model).map((p) => p.id).sort()).toEqual(["run-1", "run-2", "run-3"]);
    const again = await exec(first.model, defineScript({ kind: "layout", parameters: {}, reads: READS, run(ctx) { building.woodTruss(ctx, T1); ctx.report("same", true); } }));
    expect(again.model.revision).toBe(first.model.revision);
    const revised = await exec(first.model, defineScript({
      kind: "layout", parameters: {}, reads: READS,
      run(ctx) { const { data } = building.woodTrussData(ctx, "run-2"); building.setWoodTrussData(ctx, "run-2", { ...data, plies: 2 }); },
    }));
    const [type] = typesOf(revised.model);
    expect(type?.definition.typeValues.truss_plies).toBe(2);
    expect(type?.definition.geometry).toHaveLength(14);
    expect(partsOf(revised.model).every((p) => p.typeId === type?.id)).toBe(true);
  });

  it.each<[string, Partial<WoodTrussSpec>, RegExp]>([
    ["reactions with no source", { source: undefined }, /need `source`/],
    ["a size it doesn't know", { lumber: { topChord: "LVL", bottomChord: "2x4", webs: "2x4" } }, /isn't a nominal lumber size such as "2x6"\. Give its `depth` and `thickness` too/],
    ["two thicknesses in one ply", { lumber: { topChord: "2x6", bottomChord: { size: "2x4", flat: true }, webs: "2x4" } }, /every member of a ply has one thickness/],
    ["a bearing off the span", { bearings: [{ from: ft(30), width: inch(3.5) }] }, /Bearing BRG1 .* is outside the truss's span/],
    ["a reaction that isn't a force", { bearings: [{ from: inch(0), width: inch(3.5), down: inch(4) }] }, /is a force such as/],
    ["both a named shape and points", { points: {} }, /not both/],
    ["a member the shape doesn't have", { members: { W9: "2x6" } }, /names "W9", which this truss doesn't have. Its members are TC1, TC2, BC1, W1/],
    ["a misspelled option", { hell: inch(9) } as Partial<WoodTrussSpec>, /heel/],
  ])("refuses %s", async (_name, change, words) => {
    expect(await failure((ctx) => { building.woodTruss(ctx, { ...T1, ...change }); })).toMatch(words);
  });

  it("refuses a run with no spacing, and one whose trusses would overlap", async () => {
    const at = { x: ft(0), y: ft(0) };
    expect(await failure((ctx, level) => { building.placeWoodTrusses(ctx, { truss: building.woodTruss(ctx, KP).type, level, at, height: ft(9), count: 2 }); })).toMatch(/KP1 has no spacing of its own/);
    expect(await failure((ctx, level) => { building.placeWoodTrusses(ctx, { truss: building.woodTruss(ctx, KP).type, level, at, height: ft(9), count: 2, spacing: inch(2) }); })).toMatch(/overlap: each is 3 in\. thick/);
  });
});

describe("a placed wood truss in every output", () => {
  const placedKingPost = () => exec(empty(), layout((ctx, level) => {
    building.placeWoodTrusses(ctx, { truss: building.woodTruss(ctx, KP).type, level, at: { x: ft(0), y: ft(0) }, height: ft(9), id: "kp" });
    documents.schedule(ctx, { template: "struct:schedule_template:wood_truss_schedule", name: "Trusses", id: "sched" });
    documents.elevationView(ctx, { id: "elev", name: "Elevation", from: { x: ft(-2), y: ft(-3) }, to: { x: ft(18), y: ft(-3) }, direction: 1, depth: ft(6), scale: 48 });
  }));

  it("draws the line where the post meets the chord, which flush solids lose", async () => {
    const { model } = await placedKingPost();
    const lines = (m: ModelState) => JSON.stringify(buildViewScene(m, "elev"));
    const drawn = lines(model);
    // The same solids as an ordinary part: no truss data, so not a truss.
    const type = typesOf(model)[0];
    if (!type) throw new Error("No truss type");
    const { truss_data: _data, ...typeValues } = type.definition.typeValues;
    const plain = { ...type, definition: { ...type.definition, typeValues, typeParams: type.definition.typeParams.filter((p) => p.name !== "truss_data") } };
    const generic = { ...model, revision: (model.revision + 1) as Revision, elements: { ...model.elements, [type.id]: plain, "kp-1": { ...model.elements["kp-1"], classId: "struct.framing_part" } as PartInstance } };
    expect(drawn.length).toBeGreaterThan(lines(generic).length);
  });

  it("writes IFC as a TRUSS assembly of its chords, web and plates, each with its own body, and none on the assembly", async () => {
    const { model } = await placedKingPost();
    const { text } = exportIfc({ model, project: { id: "p", name: "Trusses" }, timeStamp: "2026-12-01T00:00:00" });
    const rows = (entity: string) => text.split("\n").filter((l) => new RegExp(`^#\\d+=\\s*${entity}\\(`).test(l));
    const [assembly, ...more] = rows("IFCELEMENTASSEMBLY");
    expect(more).toEqual([]);
    expect(assembly).toContain(".TRUSS.");
    // Two plies of three chords and one post, and a plate on each face.
    expect(rows("IFCMEMBER")).toHaveLength(8);
    expect(rows("IFCMEMBER").filter((l) => l.includes(".CHORD."))).toHaveLength(6);
    expect(rows("IFCPLATE")).toHaveLength(2);
    expect(rows("IFCPLATE").every((l) => l.includes(".GUSSET_PLATE."))).toBe(true);
    expect(rows("IFCPRODUCTDEFINITIONSHAPE")).toHaveLength(10);
    const id = /^#(\d+)/.exec(assembly ?? "")?.[1];
    expect(rows("IFCRELAGGREGATES").some((l) => l.includes(`,#${id},(`) && l.split("(").at(-1)?.split(",").length === 10)).toBe(true);
    // GlobalId, owner history, name, description, object type, placement, representation.
    expect(assembly?.split(",")[6]).toBe("$");
  });
});
