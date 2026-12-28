// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { plateRouteSchema } from "../wood-design/sole-plate";
import { frostInsulationSchema } from "./frost-insulation";
import { holdDownSchema } from "./hold-down";
import { sillAnchorDesignSchema, sillLoads } from "./sill-anchor";
import { jsonParameters, partKeys, readJson, writeJson, type JsonField } from "../json-parts";

/**
 * What a foundation depth review stores: the frost depth and who says so, the
 * least depth below grade, the ground it is measured from, the footings it
 * looks at, any exception with its source, and the rule for sill bolts. The
 * depths and bolts are worked out on every read and never stored.
 */

export const FOUNDATION_DEPTH_CLASS = "struct.foundation_depth";
export const FOUNDATION_DEPTH_CATEGORY = "foundation_depth";
/** Only in a guest's copy: each sill bolt's x, y, bottom and top over its level, and radius, mm. */
export const FOUNDATION_BOLTS_DRAWN_KEY = "struct.foundation_bolts_drawn";
const drawnBolts = z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]));
/** The bolts a guest's copy says to draw, or null when there are none said. */
export function readDrawnBolts(el: BimElement): readonly (readonly [number, number, number, number, number])[] | null {
  const raw = el.kind === "component" ? el.values?.[FOUNDATION_BOLTS_DRAWN_KEY] : undefined;
  if (typeof raw !== "string") return null;
  try { return drawnBolts.safeParse(JSON.parse(raw)).data ?? []; } catch { return []; }
}

const id = z.string().trim().min(1).max(80);
const source = z.string().trim().min(3).max(200);
const depth = z.number().finite().nonnegative().max(240);
const inches = z.number().finite().positive().max(144);

const grade = z.union([
  /** Ground surfaces by id. Two are the finished and the undisturbed ground: the lower one counts. */
  z.strictObject({ surfaces: z.array(id).min(1).max(2) }),
  /** One level elevation for the ground, on the same zero as the model's levels. */
  z.strictObject({ elevationIn: z.number().finite().min(-1e6).max(1e6), source }),
]);
export type FoundationGrade = z.output<typeof grade>;

export const FROST_EXCEPTIONS = ["heated_space", "insulated_shallow", "solid_rock", "permanently_frozen", "accessory_light_frame", "accessory_other", "other"] as const;
const settings = z.strictObject({
  /** Only a confirmed depth is a criterion. An informational one (a state climate table, say) is shown and checks nothing. */
  frost: z.strictObject({ depthIn: depth, status: z.enum(["confirmed", "informational"]), source }).optional(),
  /** Least depth of an exterior footing below grade. Left out: the recorded IRC 2021 rule, or not checked. */
  minimum: z.strictObject({ depthIn: depth, source }).optional(),
  jurisdiction: z.string().trim().min(2).max(120).optional(),
  geotechnical: source.optional(),
  grade: grade.optional(),
  footings: z.array(z.strictObject({
    id, place: z.enum(["exterior", "interior"]), grade: grade.optional(),
    /** Why frost depth doesn't govern this footing, in the engineer's words. */
    exception: z.strictObject({
      kind: z.enum(FROST_EXCEPTIONS), source,
      /** insulated_shallow: the least depth its insulation design gives. The footing is still held to it. */
      depthIn: depth.optional(),
      /** The accessory ones: the building's area and eave height, held to the code's limits. */
      areaFt2: z.number().finite().positive().max(1e5).optional(), eaveFt: z.number().finite().positive().max(100).optional(),
    }).optional(),
    /** A setback from a slope the building official accepted instead (R403.1.7.4), and where that is written. With its distance, the footing is held to it. */
    slopeAlternate: z.union([source, z.strictObject({ setbackIn: z.number().finite().nonnegative().max(1440), report: source, approval: source })]).optional(),
    /** Spaces against it where frost can come in from the side: a crawl space, a garage, a porch. Heat is stated, never assumed. */
    beside: z.array(z.strictObject({ space: z.string().trim().min(2).max(60), condition: z.enum(["heated", "unheated", "open"]), /** The ground or floor there, on the levels' zero. */ groundIn: z.number().finite().min(-1e6).max(1e6).optional(), source })).min(1).max(4).optional(),
  })).min(1).max(40).refine((l) => new Set(l.map((f) => f.id)).size === l.length, "names a footing twice"),
  /** Footings nearby that this review leaves out on purpose. Any other one nearby is reported as not reviewed. */
  leftOut: z.array(z.strictObject({ id, reason: source })).max(40).optional(),
  /** What a geotechnical report says of a slope's stability. Shown, and checks nothing. */
  slopeStability: z.strictObject({ conclusion: source, source }).optional(),
  /** Where the site drains to, for the least height of the foundation over it on a graded site (IRC 2021 R403.1.7.3). */
  drainage: z.strictObject({
    to: z.enum(["street_gutter", "drainage_inlet"]), at: z.strictObject({ xIn: z.number().finite(), yIn: z.number().finite() }),
    /** Its elevation, typed or read from a ground surface there. */
    elevationIn: z.number().finite().min(-1e6).max(1e6).optional(), surface: id.optional(), source,
    /** Top of the foundation, where no concrete or block wall on the footing shows it. */
    foundationTopIn: z.number().finite().min(-1e6).max(1e6).optional(),
    /** Other elevations the building official accepted, with the drainage shown. */
    alternate: source.optional(),
  }).refine((d) => (d.elevationIn === undefined) !== (d.surface === undefined), "takes elevationIn or surface, one of them").optional(),
  /** The insulation behind an "insulated_shallow" exception. */
  insulation: frostInsulationSchema.optional(),
  holdDowns: z.array(holdDownSchema).min(1).max(24).refine((l) => new Set(l.map((h) => h.id)).size === l.length, "names a hold-down twice").optional(),
  /** Braced wall lines on a foundation that steps (IRC 2021 R602.11.2). */
  stepped: z.array(z.strictObject({
    line: z.string().trim().min(1).max(60),
    /** Underside of the floor above, on the levels' zero. */
    floorIn: z.number().finite().min(-1e6).max(1e6),
    /** The wall whose sill is bolted to the higher foundation, and the cripple wall on the lower one. */
    sill: id, cripple: id,
    lapFt: z.number().finite().nonnegative().max(100).optional(), crippleBracing: source.optional(), source,
  })).min(1).max(8).optional(),
  anchors: z.strictObject({
    rule: z.union([
      z.literal("irc"),
      z.strictObject({ spacingIn: inches, endMinIn: inches, endMaxIn: inches, perPiece: z.number().int().min(1).max(12), source }).refine((r) => r.endMaxIn >= r.endMinIn, "has a farthest end distance under its nearest"),
    ]),
    diameterIn: inches.max(1.5), embedIn: inches.max(36),
    /** Room each side of a bolt for its nut and washer, center to stud. */
    clearIn: inches.max(6).default(1.5),
    walls: z.array(id).min(1).max(30),
    /** Walls that aren't an exterior braced wall. A bearing wall inside, not braced, may be held by approved fasteners outside the seismic rules. */
    uses: z.array(z.strictObject({ walls: z.array(id).min(1).max(30), use: z.enum(["interior_braced", "interior_bearing", "unbraced_line"]), fasteners: source.optional(), source })).max(8).optional(),
    /** How each wall's plate is kept from bending across its grain (SDPWS 2021 4.3.6.4, 4.4.1). */
    plateDetail: z.array(z.strictObject({ walls: z.array(id).min(1).max(30), route: plateRouteSchema })).max(12).optional(),
    /** Longest piece of plate, feet. A longer plate is cut into even pieces, each with its own end bolts. */
    stockFt: z.number().finite().min(4).max(60).optional(),
    /** Walls that only join offset braced panels, which the code lets off with one bolt or none. */
    short: z.array(z.strictObject({ wall: id, source })).max(20).optional(),
    washer: z.strictObject({ widthIn: inches.max(12), lengthIn: inches.max(12), thicknessIn: inches.max(2), holeIn: inches.max(3), slotIn: inches.max(6).optional(), cutWasher: z.boolean().optional() }).optional(),
    seismic: z.strictObject({ category: z.enum(["A", "B", "C", "D0", "D1", "D2", "E"]), townhouse: z.boolean().default(false), stories: z.number().int().min(1).max(4), source }).optional(),
    /** A slab poured in one with the footing or wall under it: bolts may go on through. */
    monolithic: source.optional(),
    /** Strength of the bolts and of the plate on them. Without it only the layout is checked. */
    design: sillAnchorDesignSchema.optional(),
    loads: z.array(z.strictObject({ walls: z.array(id).min(1).max(30), strength: sillLoads, service: sillLoads })).max(20).optional(),
  }).optional(),
});
export type FoundationDepthSettings = z.output<typeof settings>;
export type FoundationDepthInput = z.input<typeof settings>;

/** What a long review keeps in a second value, so neither outgrows its fields. A review written before them has none. */
const MORE = ["slopeStability", "drainage", "insulation", "holdDowns", "stepped"] as const;
const first = settings.omit({ slopeStability: true, drainage: true, insulation: true, holdDowns: true, stepped: true }).strict();
const more = settings.pick({ slopeStability: true, drainage: true, insulation: true, holdDowns: true, stepped: true }).strict();
const FIELD: JsonField<z.output<typeof first>> = {
  key: "struct.foundation_depth", max: 8000, label: "Foundation depth", property: "FoundationDepth", schema: first,
  description: "JSON: { frost?: { depthIn, status (confirmed | informational), source }, minimum?, jurisdiction?, geotechnical?, grade?, footings: [{ id, place, grade?, exception?, slopeAlternate?, beside? }], leftOut?, anchors? }. Every depth is typed by the engineer with its source.",
};
const MORE_FIELD: JsonField<z.output<typeof more>> = {
  key: "struct.foundation_depth_more", max: 8000, label: "Foundation depth, more", property: "FoundationDepthMore", schema: more,
  description: "JSON: { slopeStability?, drainage?, insulation?, holdDowns?, stepped? }. The rest of the review above: every value is typed by the engineer with its source.",
};
export const foundationDepthParameters = (): PackParameterSet["parameters"] => jsonParameters([FIELD, MORE_FIELD], { classId: FOUNDATION_DEPTH_CLASS, group: "Foundation depth", pset: "MutinyBIM_FoundationDepth" });

export const isFoundationDepth = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === FOUNDATION_DEPTH_CLASS;

const memo = new WeakMap<BimElement, { settings: FoundationDepthSettings | null; problems: readonly string[] }>();
export function readFoundationDepthSettings(el: BimElement): { readonly settings: FoundationDepthSettings | null; readonly problems: readonly string[] } {
  const hit = memo.get(el);
  if (hit) return hit;
  const problems: string[] = [];
  const main = readJson(el, FIELD, problems), rest = readJson(el, MORE_FIELD, problems);
  const out = { settings: main ? { ...main, ...rest } : null, problems };
  memo.set(el, out);
  return out;
}

export function foundationDepthValues(input: FoundationDepthInput): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const r = settings.safeParse(input);
  if (!r.success) return { refused: r.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ") };
  const values: Record<string, string | null> = {};
  const { slopeStability, drainage, insulation, holdDowns, stepped, ...main } = r.data;
  const rest = { slopeStability, drainage, insulation, holdDowns, stepped };
  let refused = writeJson(FIELD, main, values);
  if (!refused && MORE.some((k) => rest[k] !== undefined)) refused = writeJson(MORE_FIELD, rest, values);
  else for (const k of partKeys(MORE_FIELD)) values[k] = null;
  return refused ? { refused } : { values };
}

export const foundationDepthSets = (elements: Readonly<Record<string, BimElement>>): BimElement[] => elementsOfKind(elements, "component").filter(isFoundationDepth);
