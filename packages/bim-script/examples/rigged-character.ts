// SPDX-License-Identifier: Apache-2.0
/**
 * A character drawn in another program, made to move here: the Showcase's
 * newt, a rigged file with 20 bones, pictures of its hide and two movements
 * of its own. The script says which movement is which, and anyone can wear it
 * or stand it in a model.
 *
 * Run it: `npm run example -- rigged-character --showcase`. For a character
 * of your own, first bring its .glb in on the computer that runs the model:
 *
 *   curl --data-binary @fox.glb "http://localhost:3000/api/local/skin-files?title=Fox&author=You&license=CC0-1.0&stand=Idle"
 *
 * `stand` is the movement it stands in when nothing moves it; without it, it
 * stands as it was drawn, often with its arms held out. It answers with the
 * file's bones, materials and movements. For a file with
 * no movements, or a machine whose joints you want to name yourself, make the
 * bodies with `mechanism` and dress them with `PartBuilder.skinFile`.
 */
import { defineScript, parts, units, type SkinFileRead } from "@permitzip/bim-script";

const mm = units.mm;

function character(file: SkinFileRead) {
  return parts.part("Newt", { type: "River", category: "generic", description: `${file.source.title}, by ${file.source.author} (${file.source.license}).` })
    .skinFigure(file, {
      id: "hide",
      // The names are in `file.moves`.
      motions: { still: "Rest", walk: "Walk" },
      head: "Head",
      eyeHeight: mm(620),
      // Its wearer sees bare hands and arms in its own green. A `sleeve` would cover the arms.
      hands: { hand: "#35543f", finish: "skin" },
    })
    .build();
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Made a newt that walks from a rigged file already in the model." },
  reads: { kinds: ["mesh_file"] },
  parameters: {},
  run(ctx) {
    const files = parts.skinFiles(ctx);
    ctx.report("Characters in files", files.map((f) => ({ title: f.source.title, by: f.source.author, license: f.source.license, bones: f.bones.length, materials: f.materials.map((m) => m.name), moves: f.moves.map((m) => m.name) })));
    const file = files.find((f) => f.source.title === "River newt");
    if (!file) {
      ctx.report("No newt", "This model has no file called River newt. Run with --showcase, or bring in a character of your own.");
      return;
    }
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.avatar-newt", definition: character(file) }] });
    ctx.label("Make a newt from its file: press W in 3D and choose it under Avatar");
  },
});
