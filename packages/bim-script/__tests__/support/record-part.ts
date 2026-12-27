// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { MeshCache } from "@permitzip/bim-geometry";
import { asRevision, DEFAULT_SETTINGS, executeCommand, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import type { RecordedOutline, RecordedPart, RecordedSolid } from "@permitzip/bim-pack-architecture";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { nodeManifoldEngine } from "../../../bim-geometry/testing/node-manifold";
import { runScript, sliceModel } from "../../src";

export function modelOf(definition: PartTypeDefinition): PartModel3 {
  const { model } = definition;
  if (!model || !("schema" in model) || model.schema !== 3) throw new Error(`${definition.typeName} has no moving part model`);
  return model;
}
export function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`no ${what}`);
  return value;
}
const fixed = (value: unknown, what: string): number => {
  if (typeof value !== "number") throw new Error(`${what} isn't a plain number`);
  return value;
};

/** The closed outlines of a symbol's sketch, as point ids: one polyline each, or lines end to end. */
function loops(entities: PartModel3["sketches"][number]["entities"]): string[][] {
  const out: string[][] = [];
  let open: { readonly points: string[]; end: string } | undefined;
  for (const e of entities) {
    if (e.kind === "polyline") out.push(e.points);
    else if (e.kind !== "line") throw new Error(`${e.kind} in a symbol isn't recorded`);
    else if (open?.end === e.a) { open.points.push(e.a); open.end = e.b; } else open = { points: [e.a], end: e.b };
    if (e.kind === "line" && open && open.end === open.points[0]) { out.push(open.points); open = undefined; }
  }
  if (open) throw new Error("a symbol's outline isn't closed");
  return out;
}

/** The short form of a definition, whoever wrote it. Refuses anything the recording can't say. */
export function record(definition: PartTypeDefinition): RecordedPart {
  const { familyName, typeName, instanceParams, behaviors, interactions } = definition;
  const model = modelOf(definition);
  const numbers = new Map(model.features.map((f, i) => [f.id, i]));
  const number = (id: string) => must(numbers.get(id), `feature ${id}`);
  const planes = new Map(model.referencePlanes.map((p) => [p.id, `${p.axis}${fixed(p.offset, p.id)}`]));
  const outline = (profileId: string): RecordedOutline => {
    const profile = must(model.profiles.find((p) => p.id === profileId), profileId);
    if (profile.holes?.length) throw new Error(`${profileId} has holes`);
    const sketch = must(model.sketches.find((s) => s.id === profile.sketch), profile.sketch);
    const at = new Map(sketch.points.map((p) => [p.id, `${p.u},${p.v}`]));
    const plane = planes.get(sketch.plane) ?? sketch.plane;
    const edges = profile.outer.edges.map((id) => must(sketch.entities.find((e) => e.id === id), id));
    const [first] = edges;
    if (first?.kind === "circle") return [plane, `${at.get(first.center)} r${fixed(first.radius, first.id)}`];
    const corners = edges.flatMap((edge) => {
      if (edge.kind === "line") return [edge.a];
      if (edge.kind === "polyline") return edge.points;
      throw new Error(`${edge.kind} isn't recorded`);
    });
    return [plane, corners.map((id) => must(at.get(id), id)).join(" ")];
  };
  const solids = model.features.map((f): RecordedSolid => {
    if (f.kind === "mirror") return ["mirror", f.plane, ...f.features.map(number)];
    if (f.kind === "pattern") {
      const { arrangement: on } = f, count = fixed(on.count, f.id);
      if (on.kind === "linear") return ["row", on.axis, count, fixed(on.spacing, f.id), ...f.features.map(number)];
      if (on.angle !== 360) throw new Error(`${f.id} goes part of the way round, which isn't recorded`);
      return ["ring", on.axis, count, [on.center.x, on.center.y, on.center.z].map((v) => fixed(v, f.id)).join(","), ...f.features.map(number)];
    }
    const material = "material" in f ? must(f.material, `${f.id} colour`) : "";
    if (f.kind === "loft") return ["loft", material, ...f.profiles.map(outline)];
    if (f.kind === "extrude") return ["extrude", material, fixed(f.start, f.id), fixed(f.end, f.id), outline(f.profile)];
    if (f.kind === "revolve") return ["revolve", material, outline(f.profile)];
    throw new Error(`${f.kind} isn't recorded`);
  });
  const planSymbols = model.symbols.map(({ view, sketch: on, detailLevels, texts }) => {
    const sketch = must(model.sketches.find((s) => s.id === on), `${view} symbol`);
    if (view !== "plan" || texts) throw new Error("only the outlines of a plan symbol are recorded");
    const at = new Map(sketch.points.map((p) => [p.id, `${p.u},${p.v}`]));
    return { detail: detailLevels, outlines: loops(sketch.entities).map((points) => points.map((id) => must(at.get(id), id)).join(" ")) };
  });
  const at = model.features.map((f) => ("visibility" in f && f.visibility ? f.visibility.join() : ""));
  const other = at.find((levels) => !["", "fine", "medium,fine"].includes(levels));
  if (other) throw new Error(`a solid that shows at ${other} isn't recorded`);
  const shownAt = (levels: string) => at.flatMap((l, i) => (l === levels ? [i] : []));
  const [near, fine] = [shownAt("medium,fine"), shownAt("fine")];
  return { familyName, typeName, instanceParams, ...(behaviors ? { behaviors } : {}), ...(interactions ? { interactions } : {}), solids, ...(fine.length > 0 ? { fine } : {}), ...(near.length > 0 ? { near } : {}), ...(planSymbols.length > 0 ? { planSymbols } : {}), bodies: model.bodies.map(({ id, name, features }) => ({ id, name, solids: features.map(number) })), joints: model.joints, ...(model.closures.length > 0 ? { closures: model.closures } : {}) };
}

export const EMPTY: ModelState = { modelId: "recording", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** What an example would do to a model, command by command. */
export async function commandsOf(example: Parameters<typeof runScript>[0], model: ModelState = EMPTY): Promise<readonly Command[]> {
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "recording" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return out.batches.flatMap((b) => ("commands" in b ? (b.commands as readonly Command[]) : [b as unknown as Command]));
}

/** A model, empty unless one is given, with an example run in it, with the geometry engine on. */
export async function modelMadeBy(example: Parameters<typeof runScript>[0], start: ModelState = EMPTY): Promise<ModelState> {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  return (await commandsOf(example, start)).reduce((at, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(at, command));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, start);
}

/** The part types an example saves, by id. */
export async function madeBy(example: Parameters<typeof runScript>[0], ids: readonly string[], start?: ModelState): Promise<PartTypeDefinition[]> {
  const model = await modelMadeBy(example, start);
  return ids.map((id) => {
    const type = model.elements[id];
    if (type?.kind !== "part_type") throw new Error(`the example saved no ${id}`);
    return type.definition;
  });
}

/** Write recordings to a source file: `lead` goes above the constant, one line for each solid. */
export function writeRecording(file: string, lead: string, constant: string, made: Readonly<Record<string, PartTypeDefinition>>): void {
  const lines = Object.entries(made).map(([key, definition]) => {
    const { solids, ...rest } = record(definition);
    return `  ${key}: {\n    ...${JSON.stringify(rest)},\n    solids: [\n${solids.map((s) => `      ${JSON.stringify(s)},\n`).join("")}    ],\n  },\n`;
  });
  const keys = Object.keys(made).map((key) => JSON.stringify(key)).join(" | ");
  writeFileSync(file, `// SPDX-License-Identifier: Apache-2.0\n${lead}\n\nexport const ${constant}: Readonly<Record<${keys}, RecordedPart>> = {\n${lines.join("")}};\n`);
}

/** JSON drops the absent fields a definition may hold as undefined. */
export const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
