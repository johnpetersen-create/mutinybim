// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The avatars example, and the built-in avatars recorded from it. After
 * changing the example, record them again:
 * RECORD_AVATARS=1 npx jest packages/bim-script/__tests__/avatars-example.test.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MeshCache } from "@permitzip/bim-geometry";
import { asRevision, avatarOf, DEFAULT_SETTINGS, executeCommand, GROUND_BODY, partPoser, partTypeDefinitionSchema, partTypeIssues, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { AVATAR_PART_TYPE_ROWS, type RecordedAvatar, type RecordedOutline, type RecordedSolid } from "@permitzip/bim-pack-architecture";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import example from "../examples/avatars";
import { runScript, sliceModel } from "../src";

const RECORDING = join(__dirname, "../../bim-pack-architecture/src/avatars.recorded.ts");
const EXAMPLE_IDS = ["example.avatar-worker", "example.avatar-robot", "example.avatar-dragon"] as const;

function modelOf(definition: PartTypeDefinition): PartModel3 {
  const { model } = definition;
  if (!model || !("schema" in model) || model.schema !== 3) throw new Error(`${definition.typeName} has no moving part model`);
  return model;
}
function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`no ${what}`);
  return value;
}
const fixed = (value: unknown, what: string): number => {
  if (typeof value !== "number") throw new Error(`${what} isn't a plain number`);
  return value;
};

/** The short form of a definition, whoever wrote it. Refuses anything the recording can't say. */
function record(definition: PartTypeDefinition): RecordedAvatar {
  const { familyName, typeName, instanceParams, behaviors } = definition;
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
    const material = "material" in f ? must(f.material, `${f.id} colour`) : "";
    if (f.kind === "loft") return ["loft", material, ...f.profiles.map(outline)];
    if (f.kind === "extrude") return ["extrude", material, fixed(f.start, f.id), fixed(f.end, f.id), outline(f.profile)];
    if (f.kind === "revolve") return ["revolve", material, outline(f.profile)];
    throw new Error(`${f.kind} isn't recorded`);
  });
  return { familyName, typeName, instanceParams, behaviors, solids, bodies: model.bodies.map(({ id, name, features }) => ({ id, name, solids: features.map(number) })), joints: model.joints };
}

let made: PartTypeDefinition[];
beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  const empty: ModelState = { modelId: "avatars", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "avatars-example" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  const model = out.batches.flatMap((b) => ("commands" in b ? (b.commands as readonly Command[]) : [b as unknown as Command])).reduce((at, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(at, command));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, empty);
  made = EXAMPLE_IDS.map((id) => {
    const type = model.elements[id];
    if (type?.kind !== "part_type") throw new Error(`the example saved no ${id}`);
    return type.definition;
  });
  if (process.env.RECORD_AVATARS === "1") {
    const lines = (["worker", "robot", "dragon"] as const).map((key, i) => {
      const { solids, ...rest } = record(must(made[i], key));
      return `  ${key}: {\n    ...${JSON.stringify(rest)},\n    solids: [\n${solids.map((s) => `      ${JSON.stringify(s)},\n`).join("")}    ],\n  },\n`;
    });
    writeFileSync(RECORDING, `// SPDX-License-Identifier: Apache-2.0\n// Recorded from the avatars script example by packages/bim-script/__tests__/avatars-example.test.ts. Don't edit it by hand.\nimport type { RecordedAvatar } from "./avatars";\n\nexport const RECORDED_AVATARS: Readonly<Record<"worker" | "robot" | "dragon", RecordedAvatar>> = {\n${lines.join("")}};\n`);
  }
}, 120_000);

const builtIn = AVATAR_PART_TYPE_ROWS.map((row) => row.entry);

it("builds the built-in avatars: record them again when the example changes", () => {
  // JSON drops the absent fields a definition may hold as undefined.
  const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
  expect(builtIn.map(({ definition }) => plain(record(definition)))).toEqual(made.map((definition) => plain(record(definition))));
});

it.each(builtIn.map((entry) => [entry.id, entry] as const))("%s is a sound part that holds every pose it names", (id, { definition }) => {
  expect(partTypeDefinitionSchema.safeParse(definition).error).toBeUndefined();
  expect(partTypeIssues(definition)).toEqual([]);
  const pose = must(partPoser(definition), "poser");
  const motions = avatarOf(definition)?.motions ?? [];
  expect(motions.map((m) => m.when)).toEqual(["still", "walk", "crouch", "air", ...(id.includes("dragon") ? [] : ["use"])]);
  for (const { poses } of motions) for (const { values } of poses) {
    const bodies = must(pose(values), "pose").filter((b) => b.id !== GROUND_BODY);
    expect(bodies).toHaveLength(modelOf(definition).bodies.length);
  }
});

it("keeps feet on the ground while standing, walking and crouching", () => {
  for (const { id, definition } of builtIn.filter((e) => !e.id.includes("dragon"))) {
    const pose = must(partPoser(definition), "poser");
    for (const { when, poses } of avatarOf(definition)?.motions ?? []) {
      if (when === "air") continue;
      for (const { name, values } of poses) {
        // The lowest ankle, which stands 88 to 110 mm up.
        const ankles = must(pose(values), "pose").filter((b) => b.id.startsWith("foot_")).map(({ id: body, transform }) => {
          const joint = must(modelOf(definition).joints.find((j) => j.child === body), body);
          if (!("axis" in joint)) throw new Error(`${body} has no axis`);
          const { x, y, z } = joint.axis.at as { x: number; y: number; z: number };
          return (transform[2] ?? 0) * x + (transform[6] ?? 0) * y + (transform[10] ?? 0) * z + (transform[14] ?? 0);
        });
        const lowest = Math.min(...ankles);
        expect([id, when, name, lowest > 55 && lowest < 135 ? "on the ground" : Math.round(lowest)]).toEqual([id, when, name, "on the ground"]);
      }
    }
  }
});
