// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, type UnitSystem } from "@permitzip/bim-kernel";
import { z } from "zod";

/**
 * How the gypsum board under a stair is put up. IRC 2021 R302.7 names a
 * thickness and the surfaces, and says nothing of fasteners or joints. The
 * code's own rule for gypsum board is R702.3.5: supports and fasteners by
 * Table R702.3.5, edges and ends on framing, and R702.3.5.1: a screw goes at
 * least 5/8 in. into the wood. The table isn't copied here: what it, or an
 * approved specification, allows is stated with its source, and what is built
 * is compared with that. What nobody stated stays "not stated".
 */
const source = z.string().trim().min(3).max(160);
const inches = z.number().positive().max(48);
export const FASTENERS = ["nail", "screw"] as const;
export const JOINTS = ["taped", "untaped"] as const;
export const liningAttachment = z.strictObject({
  fastener: z.enum(FASTENERS), spacingIn: inches, framingIn: inches.optional(),
  /** How far a screw goes into the wood framing. */
  penetrationIn: z.number().positive().max(6).optional(),
  joints: z.enum(JOINTS).optional(),
  /** Every edge and end on framing, but those that cross it (R702.3.5). */
  edgesOnFraming: z.boolean().optional(), source,
});
export const liningSpecification = z.strictObject({
  text: z.string().trim().min(3).max(160), fastener: z.enum(FASTENERS), maxSpacingIn: inches, maxFramingIn: inches.optional(),
  /** Only where the specification asks for it. R302.7 doesn't. */
  joints: z.literal("taped").optional(), source,
});
export type LiningAttachment = z.infer<typeof liningAttachment>;
export type LiningSpecification = z.infer<typeof liningSpecification>;
/** R702.3.5.1. */
export const SCREW_INTO_WOOD_IN = 0.625;

export interface AttachmentRead { readonly text: string; readonly problems: readonly string[] }
/** What is stated of how a board is put up, against what is stated it must meet. */
export function readAttachment(built: LiningAttachment | undefined, spec: LiningSpecification | undefined, units?: UnitSystem): AttachmentRead {
  // A reading knows no sheet: both units then.
  const len = (v: number): string => (units ? fineLengthText(v * 25.4, units) : `${fineLengthText(v * 25.4)} (${fineLengthText(v * 25.4, "metric")})`);
  const over = (v: number, most: number) => v > most + 1e-6;
  const problems: string[] = [];
  if (spec && !built) problems.push(`${spec.text} asks for ${spec.fastener}s at ${len(spec.maxSpacingIn)} and its fastening is not stated`);
  if (built) {
    if (built.edgesOnFraming === false) problems.push("its board has edges off the framing (R702.3.5)");
    if (built.fastener === "screw" && built.penetrationIn !== undefined && built.penetrationIn < SCREW_INTO_WOOD_IN - 1e-6) problems.push(`its screws go ${len(built.penetrationIn)} into the wood, under ${len(SCREW_INTO_WOOD_IN)} (R702.3.5.1)`);
  }
  if (built && spec) {
    if (built.fastener !== spec.fastener) problems.push(`it is put up with ${built.fastener}s and ${spec.text} asks for ${spec.fastener}s`);
    if (over(built.spacingIn, spec.maxSpacingIn)) problems.push(`its fasteners are ${len(built.spacingIn)} apart, over the ${len(spec.maxSpacingIn)} of ${spec.text}`);
    if (spec.maxFramingIn !== undefined && built.framingIn === undefined) problems.push(`${spec.text} limits its framing to ${len(spec.maxFramingIn)} and the framing is not stated`);
    else if (spec.maxFramingIn !== undefined && built.framingIn !== undefined && over(built.framingIn, spec.maxFramingIn)) problems.push(`its framing is ${len(built.framingIn)} apart, over the ${len(spec.maxFramingIn)} of ${spec.text}`);
    if (spec.joints && built.joints !== spec.joints) problems.push(`${spec.text} asks for taped joints and they are ${built.joints ?? "not stated"}`);
  }
  const text = !built ? "fastening not stated (R702.3.5)" : `${built.fastener}s at ${len(built.spacingIn)}${built.framingIn === undefined ? "" : `, framing at ${len(built.framingIn)}`}, joints ${built.joints ?? "not stated"} (${built.source})${spec ? `, against ${spec.text} (${spec.source})` : ", with no specification stated to compare it with"}`;
  return { text, problems };
}
