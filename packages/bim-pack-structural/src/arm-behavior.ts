// SPDX-License-Identifier: Apache-2.0
import { behaviorReader, type PartBehaviorRow, type PartBehaviorSubject } from "@permitzip/bim-kernel";
import { z } from "zod";
import { armProblems, type ArmPoint, type ArmSpec } from "./arm-stress";

/** `struct.arm` on a part type: which bodies are the arm, where its pins and rams are, and what its boxes are made of. */

const mm = z.number().finite().min(-100_000).max(100_000);
const size = z.number().finite().positive().max(100_000);
const mass = z.number().finite().min(0).max(10_000_000);
const mpa = z.number().finite().positive().max(10_000);
const name = z.string().trim().min(1).max(80);
const body = z.string().min(1).max(80);
const point: z.ZodType<ArmPoint> = z.tuple([mm, mm]);

/** Loose, so a newer version's fields survive an older reader. Every field a guest needs is named here. */
export const armSpecSchema: z.ZodType<ArmSpec> = z.looseObject({
  house: body,
  yieldMpa: mpa,
  yieldSource: z.string().trim().min(1).max(200),
  fullColorMpa: mpa,
  links: z.array(z.looseObject({
    name,
    bodies: z.array(body).min(1).max(20),
    pin: point,
    path: z.array(point).min(2).max(20).optional(),
    ram: z.looseObject({ name, base: point, eye: point, count: z.number().int().min(1).max(10).optional(), boreMm: size.optional(), rodMm: size.optional() }),
    box: z.looseObject({ widthMm: size, depthMm: size, webMm: size, flangeMm: size, fromMm: mm.min(0).optional(), toMm: size.optional() }).optional(),
    massKg: mass.optional(),
    centre: point.optional(),
  })).min(1).max(8),
  load: z.looseObject({ body, at: point, massKg: mass }),
});

/** An arm's data, and any body it names that the part doesn't have. */
function armIssues(spec: ArmSpec, { definition, moves }: PartBehaviorSubject) {
  const issues = armProblems(spec);
  const model = definition.model;
  if (!moves || !model || !("bodies" in model)) return [...issues, { field: "", message: "An arm is read from a part with bodies; give it bodies and joints" }];
  const has = new Set(["ground", ...model.bodies.map(({ id }) => id)]);
  const named = [["house", spec.house], ["load.body", spec.load.body], ...spec.links.flatMap(({ bodies }, i) => bodies.map((id) => [`links.${i}.bodies`, id] as const))] as const;
  for (const [field, id] of named) if (!has.has(id)) issues.push({ field, message: `The arm names the body ${id}, which the part doesn't have (it has ${[...has].join(", ")})` });
  return issues;
}

export const ARM_BEHAVIOR: PartBehaviorRow<ArmSpec> = { kind: "struct.arm", label: "How its arm carries load", schema: armSpecSchema, issues: armIssues };
/** The arm a part type says it has, null when it has none. */
export const armOf = behaviorReader(ARM_BEHAVIOR);
