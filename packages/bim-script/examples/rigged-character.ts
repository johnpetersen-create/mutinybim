// SPDX-License-Identifier: Apache-2.0
/**
 * A character drawn in another program, made to move here: the Showcase's
 * newt, a rigged file with 20 bones and a picture of its markings. The script
 * says which body each bone goes with, hangs the bodies from joints where the
 * bones turn, and gives it a walk, so anyone can wear it or stand it in a
 * model.
 *
 * Run it: `npm run example -- rigged-character --showcase`. For a character
 * of your own, first bring its .glb in on the computer that runs the model:
 *
 *   curl --data-binary @fox.glb "http://localhost:3000/api/local/skin-files?title=Fox&author=You&license=CC0-1.0"
 *
 * It answers with the file's bones. Put their names in `BODIES`.
 */
import { defineScript, parts, units, type SkinFileRead } from "@permitzip/bim-script";

const mm = units.mm;

/**
 * This part's bodies: the one each hangs from, the file's bone it takes and turns
 * about, which way, and by what. Bones not named here go with the one they hang from.
 */
const BODIES: readonly (readonly [body: string, from: string, bone: string, along: "y" | "z", by: string])[] = [
  ["hips", "ground", "Hips", "z", "0 - sway"],
  ["chest", "hips", "Spine_1", "z", "sway * 1.6"],
  ["shoulders", "chest", "Spine_2", "z", "sway * 0.4"],
  ["neck", "shoulders", "Head", "z", "aside - sway"],
  ["head", "neck", "Head", "y", "0 - gaze"],
  ["tail_1", "hips", "Tail_1", "z", "tail * 0.8"],
  ["tail_2", "tail_1", "Tail_2", "z", "tail"],
  ["tail_3", "tail_2", "Tail_3", "z", "tail * 1.2"],
  ["tail_4", "tail_3", "Tail_4", "z", "tail * 1.4"],
  ...([["Front", "shoulders"], ["Hind", "hips"]] as const).flatMap(([leg, from]) => (["l", "r"] as const).flatMap((side) => {
    const [name, bone, out] = [`${leg.toLowerCase()}_${side}`, (part: string) => `${leg}_${part}_${side.toUpperCase()}`, side === "l" ? 1 : -1];
    return [
      [`${name}_swing`, from, bone("Upper"), "z", `${name} * ${-out}`],
      [`${name}_shin`, `${name}_swing`, bone("Lower"), "z", `${name} * ${0.5 * out}`],
      [`${name}_foot`, `${name}_shin`, bone("Foot"), "z", `${name} * ${0.5 * out}`],
    ] as const;
  })),
];

function character(file: SkinFileRead) {
  const b = parts.part("Newt", { type: "River", category: "generic", description: `${file.source.title}, by ${file.source.author} (${file.source.license}).` });
  const angle = (name: string, label: string, most: number) => b.instanceParam(name, { label, kind: "angle", default: 0, min: -most, max: most });
  angle("sway", "Sway", 25);
  angle("tail", "Tail", 30);
  angle("gaze", "Look up", 20);
  angle("aside", "Look aside", 30);
  for (const leg of ["front_l", "front_r", "hind_l", "hind_r"]) angle(leg, `${leg.replace("_l", " left").replace("_r", " right")} leg`, 40);

  b.mechanism({
    bodies: BODIES.map(([id]) => ({ id, name: id.replaceAll("_", " "), features: [] })),
    joints: BODIES.map(([id, from, bone, along, by]) => {
      const turns = file.bones.find((x) => x.name === bone);
      if (!turns) throw new Error(`The file has no bone ${bone}. Its bones: ${file.bones.map((x) => x.name).join(", ")}.`);
      const [x, y, z] = turns.at;
      return { kind: "revolute", id: `${id}_joint`, name: id, parent: from, child: id, axis: { at: { x, y, z }, along }, value: { formula: by } };
    }),
    closures: [],
  });
  // The last body named for a bone has it: the head nods on the neck.
  b.skinFile(file, { id: "hide", bodies: Object.fromEntries(BODIES.map(([id, , bone]) => [bone, id])) });

  // Opposite feet step together, and the body bends towards the pair that is back.
  const step = (i: number) => {
    const [swing, bend] = [[26, 0, -26, 0][i] ?? 0, [9, 0, -9, 0][i] ?? 0];
    return { front_l: swing, hind_r: swing, front_r: -swing, hind_l: -swing, sway: bend, tail: [6, 12, -6, -12][i] ?? 0 };
  };
  b.avatar({
    eyeHeight: mm(620), look: "gaze", turn: "aside", hands: { hand: "#35543f", sleeve: "#2f4d3c" },
    motions: [
      { when: "still", seconds: 5, poses: [{ values: { tail: 9, sway: 1 } }, { values: { tail: -9, sway: -1 } }] },
      { when: "walk", stride: mm(620), poses: [0, 1, 2, 3].map((i) => ({ values: step(i) })) },
    ],
  });
  return b.build();
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Made a newt that walks from a rigged file already in the model." },
  reads: { kinds: ["mesh_file"] },
  parameters: {},
  run(ctx) {
    const files = parts.skinFiles(ctx);
    ctx.report("Characters in files", files.map((f) => ({ title: f.source.title, by: f.source.author, license: f.source.license, bones: f.bones.length, materials: f.materials.map((m) => m.name) })));
    const file = files.find((f) => f.source.title === "River newt");
    if (!file) {
      ctx.report("No newt", "This model has no file called River newt. Run with --showcase, or bring in a character of your own.");
      return;
    }
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.avatar-newt", definition: character(file) }] });
    ctx.label("Make a newt from its file: press W in 3D and choose it under Avatar");
  },
});
