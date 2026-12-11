/**
 * The add-on's script and host reads. One for now: the commands that add its Showcase doors (`showcase_commands`),
 * which a Showcase host runs when the add-on is opted in. Reads never edit the model; they return data or a refusal.
 */
import type { PackReadDef, PackRefusal } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { PACK_ID } from "./ids";
import { doorDetailerShowcaseCommands } from "./showcase";

const SHOWCASE_INPUT = z.strictObject({
  levelId: z.string().trim().min(1, "a non-blank id"),
  idPrefix: z.string().trim().min(1).optional(),
  origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
});

const refuse = (refused: string): PackRefusal => ({ refused });

export const DOOR_DETAILER_READS: readonly PackReadDef[] = [
  {
    id: `${PACK_ID}.showcase_commands`,
    label: "Door detailer: the commands that add its Showcase doors on a level",
    run(model, input) {
      const r = SHOWCASE_INPUT.safeParse(input);
      if (!r.success) return refuse(`${PACK_ID}.showcase_commands input: ${r.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ")}.`);
      const lvl = model.elements[r.data.levelId];
      // A read sees only what its reads bring, so an absent level may just be outside them.
      if (!lvl) return refuse(`No level ${r.data.levelId} in what this read can see (missing, or outside the script's reads: set reads.levels).`);
      if (lvl.kind !== "level") return refuse(`${r.data.levelId} is a ${lvl.kind}, not a level.`);
      return { commands: doorDetailerShowcaseCommands(r.data) };
    },
  },
];
