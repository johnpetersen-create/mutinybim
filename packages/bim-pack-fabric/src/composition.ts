import { z } from "zod";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { vec3Schema } from "./calcs";
import { fourCornerNet } from "./four-corner-net";
import { footingReaction } from "./ground";
import { FABRIC_READ } from "./ids";

const density = z.number().finite().positive();
const square = z.strictObject({
  corners_m: z.strictObject({ A1: vec3Schema, A2: vec3Schema, A3: vec3Schema, A4: vec3Schema }),
  divisions: z.number().int().min(2).max(24),
  q_inside_kN_per_m: density,
  q_edge_kN_per_m: density,
});
const text = z.string().min(1);
const reaction = z.strictObject({
  ground: z.strictObject({
    id: text, label: text, load_case: text, case_mark: text,
    kind: z.enum(["mast_foot", "stay", "held"]),
    at_m: vec3Schema, force_kN: vec3Schema,
  }),
  level: z.enum(["service", "strength"]),
});

// These operations are pure. They need no model slice or host imports.
export const FABRIC_COMPOSITION_READS: readonly PackReadDef[] = [
  {
    id: FABRIC_READ.fourCornerNet,
    label: "Build a four-corner sail net for fabric.force_density from corners_m (A1–A4), divisions (2–24), q_inside_kN_per_m and q_edge_kN_per_m",
    run(_model, input) {
      const spec = square.safeParse(input);
      return spec.success ? fourCornerNet(spec.data) : { refused: spec.error.message };
    },
  },
  {
    id: FABRIC_READ.footingReaction,
    label: "Convert one ground force from fabric.sail_to_ground to a footing reaction in kN. Supply ground and level (service or strength). No load factor is applied.",
    run(_model, input) {
      const spec = reaction.safeParse(input);
      return spec.success ? footingReaction(spec.data.ground, spec.data.level) : { refused: spec.error.message };
    },
  },
];
