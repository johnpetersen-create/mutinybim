// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The painted trampoline example: built by a script with the public kit
 * alone, kept in a library, and made one's own in another project by a second
 * script that has only the kit. The Showcase draws the one recorded from it.
 * After changing the example, record it again:
 * RECORD_PAINTED=1 npx jest packages/bim-script/__tests__/painted-trampoline-example.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SHOWCASE_PAINTED_TRAMPOLINE } from "../../bim-first-party/src/seed/showcase-painted-trampoline.recorded";
import { MeshCache } from "@permitzip/bim-geometry";
import {
  asRevision, DEFAULT_SETTINGS, executeCommand, MATERIAL_POINT, materialRowProblems, partInteractions, partMaterial, partMaterialMeshes, partMesh, partTypeIssues, setPartMeshProvider, withUpgradePolicy, type Command, type MaterialDef, type ModelState, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { partTypeItemSchema } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../../bim-kernel/src/packs";
import example from "../examples/painted-trampoline";
import { defineScript, parts, runScript, sliceModel, units, type ScriptDefinition } from "../src";

const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-painted-trampoline.recorded.ts");
const emptyModel = (modelId: string): ModelState => ({ modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function run(at: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(at, command));
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
}

async function apply(script: ScriptDefinition, model: ModelState): Promise<ModelState> {
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "painted" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return out.batches.flatMap((b) => ("commands" in b ? (b.commands as readonly Command[]) : [b as unknown as Command])).reduce(run, model);
}

function typeIn(model: ModelState, id: string): PartTypeDefinition {
  const type = model.elements[id];
  if (type?.kind !== "part_type") throw new Error(`there is no ${id}`);
  return type.definition;
}
const colorOf = (definition: PartTypeDefinition, id: string) => definition.materials?.find((m) => m.id === id)?.color;

let made: ModelState;
beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  made = await apply(example, emptyModel("gym"));
  if (process.env.RECORD_PAINTED === "1") {
    writeFileSync(RECORDING, `// SPDX-License-Identifier: Apache-2.0\n// Recorded from the painted-trampoline script example by packages/bim-script/__tests__/painted-trampoline-example.test.ts. Don't edit it by hand.\nimport type { PartTypeDefinition } from "@permitzip/bim-kernel";\n\nexport const SHOWCASE_PAINTED_TRAMPOLINE: PartTypeDefinition = ${JSON.stringify(typeIn(made, "example.gym-trampoline"))};\n`);
  }
}, 120_000);
afterAll(() => setPartMeshProvider(null));

it("is made with the public kit alone", () => {
  const source = readFileSync(join(__dirname, "../examples/painted-trampoline.ts"), "utf8");
  expect([...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1])).toEqual(["@permitzip/bim-script"]);
});

it("is a sound part to step on, and the Showcase draws the same one", () => {
  const definition = typeIn(made, "example.gym-trampoline");
  expect(partTypeIssues(definition)).toEqual([]);
  expect(partInteractions(definition).map((i) => i.id)).toEqual(["bounce", "pad"]);
  expect(JSON.parse(JSON.stringify(SHOWCASE_PAINTED_TRAMPOLINE))).toEqual(JSON.parse(JSON.stringify(definition)));
  // What everyone who opens the model downloads for all its paintings.
  expect(JSON.stringify(definition.materials).length).toBeLessThan(8_000);
});

it("is light enough to print and to walk among, and lighter where its springs' turns aren't wanted", () => {
  const definition = typeIn(made, "example.gym-trampoline");
  const fine = partMesh(definition).triangleCount;
  expect(fine).toBeLessThan(60_000);
  expect(partMesh(definition, {}, "medium").triangleCount).toBeLessThan(fine / 1.5);
});

it("keeps the finish of every piece, along a bent path and in its copies too", () => {
  const definition = typeIn(made, "example.gym-trampoline");
  const drawn = partMaterialMeshes(definition).map((piece) => piece.material);
  expect(new Set(drawn)).toEqual(new Set(definition.materials?.map((m) => m.id)));
});

it("gives a turned shape and a bend sides for their size, as it does a circle", () => {
  const turned = (radius: number) => {
    const b = parts.part("Rod", { type: `R${radius}`, category: "generic" });
    b.revolve(parts.polygon([[0, 0], [radius, 0], [radius, 100], [0, 100]].map(([x, y]) => [units.mm(x ?? 0), units.mm(y ?? 0)] as const)), { on: "front", axis: [[units.mm(0), units.mm(0)], [units.mm(0), units.mm(100)]] });
    const { positions, triangleCount } = partMesh(b.build());
    return { reach: positions.reduce((most, _, i) => (i % 3 ? most : Math.max(most, Math.hypot(positions[i] ?? 0, positions[i + 1] ?? 0))), 0), sides: triangleCount / 4 };
  };
  // Two rings of points: a side is two triangles, and each end is a fan about its centre.
  expect([turned(0.4).sides, turned(3).sides, turned(11).sides]).toEqual([16, 16, 16]);
  expect(turned(60).sides).toBeGreaterThan(16);
  expect(turned(60).sides).toBeLessThan(48);
  expect(turned(3000).sides).toBe(48);
  expect(turned(11).reach).toBeCloseTo(11, 3);
});

it("repaints one finish of a type and leaves the rest, and the type it came from, alone", () => {
  const blue = typeIn(made, "example.gym-trampoline");
  const red = typeIn(made, "example.gym-trampoline-red");
  expect([colorOf(blue, "part.pad"), colorOf(red, "part.pad")]).toEqual(["#0b5cab", "#b71c1c"]);
  expect(red.materials?.filter((m) => m.id !== "part.pad")).toEqual(blue.materials?.filter((m) => m.id !== "part.pad"));
  expect(red.model && "features" in red.model && red.model.features).toEqual(blue.model && "features" in blue.model && blue.model.features);
});

it("goes through a library into another project, where a script that knows only its name makes it its own", async () => {
  const item = partTypeItemSchema.parse(JSON.parse(JSON.stringify({ id: "gym-trampoline", revision: 1, key: "gym-trampoline", name: "Gym trampoline", definition: typeIn(made, "example.gym-trampoline") })));
  const other = run(emptyModel("another-project"), { type: "save_part_types", types: [{ typeId: item.key, definition: item.definition }] } as Command);
  // The same finishes, by content, so what draws them draws the same thing.
  const names = typeIn(made, "example.gym-trampoline").materials?.map((m) => m.id) ?? [];
  const drawn = (model: ModelState, id: string) => names.map((name) => partMaterial(typeIn(model, id), name)?.id);
  expect(names).toHaveLength(7);
  expect(drawn(other, "gym-trampoline")).toEqual(drawn(made, "example.gym-trampoline"));

  const mine = await apply(defineScript({
    kind: "layout", reads: { partTypes: ["gym-trampoline"], levels: true }, parameters: {},
    run(ctx) {
      parts.paint(ctx, "gym-trampoline", {
        id: "cat", name: "Cat face", color: "#ffb74d", fit: "once", faces: ["top"],
        paint: { color: { width: 256, height: 256, marks: [
          { kind: "ring", x: 128, y: 140, count: 2, marks: [{ kind: "ellipse", x: 90, y: 110, rx: 14, ry: 20, fill: "#222222" }] },
          { kind: "path", points: [96, 170, 128, 190, 160, 170], smooth: true, stroke: "#222222", strokeWidth: 8 },
        ] } },
      }, { bodies: ["bed"], replaces: "part.mat" });
    },
  }), other);
  const changed = typeIn(mine, "gym-trampoline");
  expect(changed.materials?.map((m) => m.id)).toEqual([...names.filter((n) => n !== "part.mat"), "part.cat"]);
  expect(partTypeIssues(changed)).toEqual([]);
  expect(colorOf(typeIn(made, "example.gym-trampoline"), "part.mat")).toBe("#1b1e23");
});

it("wears a painted finish an add-on brings, with nothing in the kernel naming it", async () => {
  const checks: MaterialDef = { id: "zzplay.checks", name: "Checks", color: "#ffffff", textures: { tileWidthMm: 400, paint: { color: { width: 64, height: 64, marks: [{ kind: "repeat", dx: 32, dy: 32, columns: 2, rows: 2, marks: [{ kind: "rect", x: 0, y: 0, width: 16, height: 16, fill: "#d62828" }] }] } } } };
  expect(materialRowProblems([checks])).toEqual([]);
  expect(materialRowProblems([{ ...checks, textures: { paint: { color: { width: 64, height: 64, marks: [] } } } }])).not.toEqual([]);
  const set = PackSet.create([definePack({ id: "zzplay", name: "Play finishes (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(MATERIAL_POINT, [checks])])]);
  const block = parts.part("Block", { type: "Checked", category: "generic" });
  block.box({ length: units.mm(400), width: units.mm(400), height: units.mm(400) }, { material: "zzplay.checks" });
  const definition = block.build();
  withPackSet(set, () => expect(partMaterial(definition, "zzplay.checks")?.textures?.paint).toEqual(checks.textures?.paint));
  // Without the add-on the part is still there, in its plain colour.
  expect(partMaterial(definition, "zzplay.checks")).toBeNull();
});

it("says what a part does have when asked for a solid it hasn't", async () => {
  const wrong = defineScript({ kind: "layout", reads: { partTypes: ["example.gym-trampoline"] }, parameters: {}, run(ctx) { parts.paint(ctx, "example.gym-trampoline", { id: "x", color: "#ffffff" }, { bodies: ["lid"] }); } });
  await expect(apply(wrong, made)).rejects.toThrow(/Its bodies: bed, cover\. Its materials: part\.steel/);
});
