// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The avatars example, and the built-in avatars recorded from it. After
 * changing the example, record them again:
 * RECORD_AVATARS=1 npx jest packages/bim-script/__tests__/avatars-example.test.ts
 */
import { join } from "node:path";
import { avatarOf, GROUND_BODY, partPoser, partTypeDefinitionSchema, partTypeIssues, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { AVATAR_PART_TYPE_ROWS } from "@permitzip/bim-pack-architecture";
import example from "../examples/avatars";
import { madeBy, modelOf, must, plain, record, writeRecording } from "./support/record-part";

const RECORDING = join(__dirname, "../../bim-pack-architecture/src/avatars.recorded.ts");
const EXAMPLE_IDS = ["example.avatar-worker", "example.avatar-robot", "example.avatar-dragon"] as const;

let made: PartTypeDefinition[];
beforeAll(async () => {
  made = await madeBy(example, EXAMPLE_IDS);
  if (process.env.RECORD_AVATARS === "1") {
    const [worker, robot, dragon] = made.map((definition) => must(definition, "avatar"));
    if (!worker || !robot || !dragon) throw new Error("the example makes three avatars");
    writeRecording(RECORDING, '// Recorded from the avatars script example by packages/bim-script/__tests__/avatars-example.test.ts. Don\'t edit it by hand.\nimport type { RecordedPart } from "./recorded-part";', "RECORDED_AVATARS", { worker, robot, dragon });
  }
}, 120_000);

const builtIn = AVATAR_PART_TYPE_ROWS.map((row) => row.entry);

it("builds the built-in avatars: record them again when the example changes", () => {
  expect(builtIn.map(({ definition }) => plain(record(definition)))).toEqual(made.map((definition) => plain(record(definition))));
});

it.each(builtIn.map((entry) => [entry.id, entry] as const))("%s is a sound part that holds every pose it names", (id, { definition }) => {
  expect(partTypeDefinitionSchema.safeParse(definition).error).toBeUndefined();
  expect(partTypeIssues(definition)).toEqual([]);
  const pose = must(partPoser(definition), "poser");
  const motions = avatarOf(definition)?.motions ?? [];
  expect(motions.map((m) => m.when)).toEqual(["still", "walk", "crouch", "air", "climb", ...(id.includes("dragon") ? [] : ["use"])]);
  for (const { poses } of motions) for (const { values } of poses) {
    const bodies = must(pose(values), "pose").filter((b) => b.id !== GROUND_BODY);
    expect(bodies).toHaveLength(modelOf(definition).bodies.length);
  }
});

it("keeps feet on the ground while standing, walking and crouching", () => {
  for (const { id, definition } of builtIn.filter((e) => !e.id.includes("dragon"))) {
    const pose = must(partPoser(definition), "poser");
    for (const { when, poses } of avatarOf(definition)?.motions ?? []) {
      if (when === "air" || when === "climb") continue;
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
