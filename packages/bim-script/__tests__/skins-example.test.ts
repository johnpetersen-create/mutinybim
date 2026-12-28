// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The examples drawn with skins: a hose on a lifting arm, a fox, and a person.
 * The Showcase (G-449) keeps a recording of the first two. After changing that
 * example, record it again:
 * RECORD_SKINS=1 npx jest packages/bim-script/__tests__/skins-example.test.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { asRevision, avatarOf, AvatarGait, AvatarReach, DEFAULT_SETTINGS, executeCommand, partBodyMeshes, partDrawnSkins, partPoser, partTypeIssues, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { partTypeItemSchema } from "@permitzip/bim-library";
import { SHOWCASE_SKINS } from "../../bim-first-party/src/seed/showcase-skins.recorded";
import person from "../examples/person";
import skins from "../examples/skins";
import riggedCharacter from "../examples/rigged-character";
import { withSkinFiles } from "../../bim-first-party/src/seed/showcase-skins";
import { EMPTY, madeBy } from "./support/record-part";

const made = new Map<string, PartTypeDefinition>();
beforeAll(async () => {
  for (const [example, ids] of [[skins, ["example.lifting-arm", "example.avatar-fox"]], [person, ["example.avatar-person"]]] as const) {
    for (const [i, definition] of (await madeBy(example, ids)).entries()) made.set(ids[i] ?? "", definition);
  }
  const [newt] = await madeBy(riggedCharacter, ["example.avatar-newt"], withSkinFiles(EMPTY));
  if (newt) made.set("example.avatar-newt", newt);
});
afterAll(() => setPartMeshProvider(null));
const type = (id: string): PartTypeDefinition => {
  const found = made.get(id);
  if (!found) throw new Error(`no ${id}: ${[...made.keys()].join(", ")}`);
  return found;
};

it("is what the Showcase keeps", () => {
  const [arm, fox, newt] = ["example.lifting-arm", "example.avatar-fox", "example.avatar-newt"].map((id) => ({ typeId: id.replace("example.", "showcase-"), definition: type(id) }));
  if (process.env.RECORD_SKINS === "1") {
    writeFileSync(join(__dirname, "../../bim-first-party/src/seed/showcase-skins.recorded.ts"), `// SPDX-License-Identifier: Apache-2.0
// Recorded from the skins script example by packages/bim-script/__tests__/skins-example.test.ts. Don't edit it by hand.
import type { PartTypeDefinition } from "@permitzip/bim-kernel";

export const SHOWCASE_SKINS: Record<"arm" | "fox" | "newt", { readonly typeId: string; readonly definition: PartTypeDefinition }> = ${JSON.stringify({ arm, fox, newt })};
`);
    return;
  }
  expect(JSON.parse(JSON.stringify(SHOWCASE_SKINS))).toEqual(JSON.parse(JSON.stringify({ arm, fox, newt })));
});

describe("examples with skins", () => {
  it.each(["example.lifting-arm", "example.avatar-fox", "example.avatar-newt", "example.avatar-person"])("%s has nothing wrong with it", (id) => {
    expect(partTypeIssues(type(id))).toEqual([]);
    expect(partDrawnSkins(type(id)).length).toBeGreaterThan(0);
  });

  it("ties the hose to the post and the arm, whatever the arm does", () => {
    const hoses = (lift: number) => partBodyMeshes(type("example.lifting-arm"), { lift }).find((b) => b.id === "hoses")?.mesh.bounds;
    expect(hoses(65)?.min[2]).toBeCloseTo(hoses(0)?.min[2] ?? NaN, 3);
    expect(hoses(65)?.max[2]).toBeGreaterThan((hoses(0)?.max[2] ?? Infinity) + 300);
  });

  it.each(["example.avatar-fox", "example.avatar-person"])("%s stands on the floor and can always take the next step", (id) => {
    const definition = type(id);
    const worn = avatarOf(definition);
    const pose = partPoser(definition);
    if (!worn || !pose) throw new Error("can't be worn");
    expect(Math.min(...partBodyMeshes(definition).map((b) => b.mesh.bounds.min[2]))).toBeCloseTo(0, 0);
    const gait = new AvatarGait(definition, worn);
    for (let i = 0; i < 240; i++) {
      const step = { seconds: 1 / 30, movedMm: i < 120 ? 45 : 0, crouched: i > 120 && i < 180, airborne: i > 200, reach: 0, lookDeg: i % 60 };
      expect(pose(gait.step(step))).not.toBeNull();
    }
  });

  it("goes through a library into another project, and is worn and drawn the same there", () => {
    for (const id of ["example.lifting-arm", "example.avatar-fox", "example.avatar-person"]) {
      const key = id.replace("example.", "");
      const kept = partTypeItemSchema.parse(JSON.parse(JSON.stringify({ id: key, revision: 1, key, name: key, definition: type(id) })));
      const empty: ModelState = { modelId: "another", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      const saved = withUpgradePolicy(() => true, () => executeCommand(empty, { type: "save_part_types", types: [{ typeId: kept.key, definition: kept.definition }] } as Command));
      if (!saved.ok) throw new Error(saved.error.message);
      const there = Object.values(saved.model.elements).find((e) => e.kind === "part_type");
      if (there?.kind !== "part_type") throw new Error("not saved");
      expect(JSON.stringify(there.definition.behaviors)).toBe(JSON.stringify(type(id).behaviors));
      expect(partDrawnSkins(there.definition).map((s) => s.surface.positions)).toEqual(partDrawnSkins(type(id)).map((s) => s.surface.positions));
    }
  });
});

describe("the person", () => {
  it("keeps its wrists inside its cuffs, however far a hand turns", () => {
    const drawnAt = (values: Record<string, number>) => {
      const drawn = partBodyMeshes(type("example.avatar-person"), values);
      const points = (id: string) => drawn.find((b) => b.id === id)?.mesh.positions ?? new Float32Array();
      return { hands: points("hands"), sleeves: points("sleeves") };
    };
    const rest = drawnAt({});
    const all = (p: Float32Array, want: (z: number, y: number) => boolean) => Array.from({ length: p.length / 3 }, (_, i) => i).filter((i) => want(p[i * 3 + 2]!, p[i * 3 + 1]!));
    // The left glove's upper edge, and the shirt's cuff round it.
    const edge = all(rest.hands, (z, y) => z > 900 && y > 0);
    const cuff = all(rest.sleeves, (z, y) => z < 900 && y > 0);
    expect(edge.length).toBeGreaterThan(8);
    expect(cuff.length).toBeGreaterThan(8);
    const apart = ({ hands, sleeves }: typeof rest) => edge.map((i) => Math.min(...cuff.map((j) => Math.hypot(...[0, 1, 2].map((k) => hands[i * 3 + k]! - sleeves[j * 3 + k]!)))));
    const still = apart(rest);
    // It slides a little under the cuff, never out of it.
    for (const roll_l of [-90, 0, 90]) for (const wrist_l of [-60, 60]) {
      apart(drawnAt({ roll_l, wrist_l, elbow_l: 90, shoulder_l: 40 })).forEach((d, i) => expect(Math.abs(d - still[i]!)).toBeLessThan(5));
    }
  });

  it("sits with both hands on a wheel, and lets go", () => {
    const definition = type("example.avatar-person");
    const worn = avatarOf(definition);
    const pose = partPoser(definition);
    if (!worn?.holds || !pose) throw new Error("can't hold anything");
    const gait = new AvatarGait(definition, worn);
    const poses = jest.fn(pose);
    const reach = new AvatarReach(definition, worn, poses);
    // The rim of the forklift's wheel, from a driver whose eyes are where its seat puts them.
    const rim = (side: 1 | -1) => ({ at: [677, side * 107, 1140], out: [-0.45, 0, 0.89] }) as const;
    const sit = () => gait.step({ seconds: 1 / 60, movedMm: 0, crouched: false, airborne: false, seated: true, far: true, reach: 0, lookDeg: 0 });
    const step = (held: Parameters<AvatarReach["step"]>[1]) => {
      poses.mockClear();
      return reach.step(sit(), held, 1 / 60);
    };
    const wheel = { left: rim(1), right: rim(-1) };
    let bodies = step(wheel);
    for (let i = 0; i < 180; i++) bodies = step(wheel);
    for (const { side, body, at } of worn.holds) {
      const m = bodies?.find((b) => b.id === body)?.transform;
      if (!m) throw new Error(`no ${body}`);
      const [x, y, z] = [0, 1, 2].map((r) => m[r]! * at.x + m[r + 4]! * at.y + m[r + 8]! * at.z + m[r + 12]!) as [number, number, number];
      const to = wheel[side].at;
      expect(Math.hypot(x - to[0], y - to[1], z - to[2])).toBeLessThan(12);
    }
    // Settled, a frame is one pose of the part.
    expect(poses).toHaveBeenCalledTimes(1);
    expect(reach.resting(wheel)).toBe(true);
    for (let i = 0; i < 180; i++) bodies = step({});
    // Back to just what its motions say.
    const hand = (list: typeof bodies) => list?.find((b) => b.id === "hand_l")?.transform;
    expect(hand(bodies)).toEqual(hand(pose(sit())));
  });

  it("climbs with a hand on each of two rungs, hand over hand", () => {
    const definition = type("example.avatar-person");
    const worn = avatarOf(definition);
    const pose = partPoser(definition);
    if (!worn?.holds || !pose) throw new Error("can't hold anything");
    const gait = new AvatarGait(definition, worn);
    const reach = new AvatarReach(definition, worn, pose);
    const rungs = { left: 1800, right: 1500 };
    const knees: number[] = [];
    for (let up = 0; up < 900; up += 5) {
      for (const side of ["left", "right"] as const) if (rungs[side] - up < 1150) rungs[side] += 600;
      const rung = (side: "left" | "right") => ({ at: [420, side === "left" ? 130 : -130, rungs[side] - up], out: [-1, 0, 0] }) as const;
      const held = { left: rung("left"), right: rung("right") };
      const values = gait.step({ seconds: 1 / 60, movedMm: 0, crouched: false, airborne: false, climbedMm: 5, far: true, reach: 0, lookDeg: 0 });
      knees.push(Number(values.knee_l) - Number(values.knee_r));
      const bodies = reach.step(values, held, 1 / 60);
      // Half a second after a hand moves on, it is there.
      if (up < 150) continue;
      for (const { side, body, at } of worn.holds) {
        const m = bodies?.find((b) => b.id === body)?.transform;
        if (!m) throw new Error(`no ${body}`);
        const off = Math.hypot(...[0, 1, 2].map((r) => m[r]! * at.x + m[r + 4]! * at.y + m[r + 8]! * at.z + m[r + 12]! - held[side].at[r]!));
        if (rungs[side] - up < 1600) expect(off).toBeLessThan(25);
      }
    }
    expect(Math.min(...knees)).toBeLessThan(-40);
    expect(Math.max(...knees)).toBeGreaterThan(40);
  });
});
