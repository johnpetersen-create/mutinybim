// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, partKeys, readJson, writeJson, type JsonField } from "../json-parts";
import { masonryMaterialSchema } from "./masonry-strength";
import { SEISMIC_CATEGORIES } from "./masonry-interfaces";
import { barSizeSchema, masonryUnitSchema } from "./masonry-units";
import { FLASHING_PLACES } from "./masonry-veneer-edges";

/**
 * What a masonry wall set stores: the wall it builds, the units, bond beams,
 * lintels and bars the engineer states, what the wall stands on and carries,
 * and the loads it is checked for. Blocks, bars, quantities and
 * results are worked out on every read and never stored.
 */

export const MASONRY_WALL_CLASS = "struct.masonry_wall";
export const MASONRY_WALL_CATEGORY = "masonry_wall";
export const MASONRY_WALL_ID_KEY = "struct.masonry_wall_id";

const inches = z.number().finite().positive().max(480);
const non = z.number().finite().nonnegative();
const words = z.string().trim().min(3).max(200);
const bars = (most: number) => z.strictObject({ size: barSizeSchema, count: z.number().int().min(1).max(most) });
const lintel = z.union([
  z.strictObject({ type: z.literal("masonry").optional(), courses: z.number().int().min(1).max(12), bearingIn: inches.max(48), bars: bars(3), barDepthIn: inches.optional(), /** A 180 degree hook on each end of every bar. */ hooked: z.boolean().optional(),
    /** One leg each, hooked 180 degrees round the lintel's bars and round bars laid at its top for them. The first is half a spacing from the support. */
    stirrups: z.strictObject({ size: barSizeSchema.max(5), spacingIn: inches.max(48), topBars: bars(2) }).optional() }),
  /** One precast piece. Its strength is its maker's: the factored load allowed on this span. */
  z.strictObject({ type: z.literal("precast"), courses: z.number().int().min(1).max(12), bearingIn: inches.max(48), product: words, source: words, capacityPlf: z.number().finite().positive().optional(), weightPlf: z.number().finite().positive().optional() }),
]);

/** A description alone lays nothing. Bent bars or an open joint are laid by the wall that ends at the other. */
const junction = z.strictObject({
  how: z.enum(["tied", "isolated"]), detail: words,
  /** Tied: a bent bar for each bar of a bond beam both walls have, and its leg each way from the bend. */
  bars: z.strictObject({ legIn: inches.min(8).max(120) }).optional(),
  /** Isolated: the open joint left between the two. */
  jointIn: z.number().finite().min(0.25).max(4).optional(),
}).refine((j) => j.how === "tied" || !j.bars, "bars go with tied").refine((j) => j.how === "isolated" || j.jointIn === undefined, "jointIn goes with isolated");

/** Movement joints by position or by a rule, never both. */
const movementJoints = z.strictObject({
  widthIn: z.number().finite().min(0.25).max(1),
  /** Middles of the joints from the wall's first face. */
  at: z.array(z.number().finite().positive().max(12_000)).min(1).max(40).optional(),
  /** The longest panel: a length, a number of times the wall's height, or the shorter of both. */
  rule: z.strictObject({ mostIn: z.number().finite().min(32).max(1200).optional(), heightRatio: z.number().finite().min(0.5).max(5).optional() }).optional(),
  source: words, beamBars: z.enum(["cut", "through"]), /** Through: the sleeve that breaks the bars' bond on one side of the joint. */ sleeveIn: inches.min(1).max(60).optional(),
  /** Grouted cells with a bar each side of a joint. */
  cells: z.number().int().min(0).max(2).optional(),
}).refine((m) => (m.at === undefined) !== (m.rule === undefined), "state at, or a rule, not both").refine((m) => !m.rule || m.rule.mostIn !== undefined || m.rule.heightRatio !== undefined, "a rule needs mostIn, heightRatio or both").refine((m) => (m.beamBars === "through") === (m.sleeveIn !== undefined), "sleeveIn goes with beamBars through, and only there");

/** Bed joint wire. Laid, drawn and counted. Never counted for strength. */
const jointReinforcement = z.strictObject({
  product: words, wireIn: z.number().finite().min(0.1).max(0.25), widthIn: z.number().finite().min(2).max(16), everyCourses: z.number().int().min(1).max(12),
  lengthIn: z.number().finite().min(48).max(300), lapIn: inches.min(2).max(48), source: words,
});

/** Anchored veneer on one side, over a cavity. Laid and counted apart from the wall, and never part of its strength. */
const past = z.number().finite().min(-48).max(48);
const veneer = z.strictObject({
  side: z.enum(["left", "right"]),
  unit: z.strictObject({ thicknessIn: z.number().finite().min(1.5).max(8), highIn: z.number().finite().min(1.5).max(16), lengthIn: z.number().finite().min(4).max(24), /** The veneer as laid, with its mortar. */ weightPsf: z.number().finite().positive().max(200).optional(), source: words }),
  jointIn: z.number().finite().min(0.25).max(0.5).default(0.375), cavityIn: z.number().finite().min(0.5).max(12),
  ties: z.strictObject({ product: words, acrossIn: inches.min(4).max(48), upIn: inches.min(4).max(48), attachment: z.enum(["bed_joint", "fastened"]), adjustIn: non.max(3).optional(),
    /** Ties added beside openings, ends and movement joints: how near the edge, and how far apart along it. */
    edges: z.strictObject({ withinIn: inches.min(3).max(24), apartIn: inches.min(4).max(48), openingsOverIn: non.max(48).optional(), source: words }).optional(), source: words }),
  support: words, overOpenings: words.optional(), flashing: z.strictObject({ detail: words, weepIn: inches.min(4).max(48), at: z.array(z.enum(FLASHING_PLACES)).min(1).max(4).optional(), pastIn: non.max(24).optional(), damIn: inches.min(0.5).max(12).optional(), upIn: inches.min(2).max(24).optional() }).optional(),
  jointsAt: z.array(z.number().finite().positive().max(12_000)).max(40).optional(), jointWidthIn: z.number().finite().min(0.25).max(1).optional(), pastStartIn: past.optional(), pastEndIn: past.optional(),
});

const layout = z.strictObject({
  unit: masonryUnitSchema,
  jointIn: z.number().finite().min(0.25).max(0.5).default(0.375),
  bond: z.enum(["running", "stack"]).default("running"),
  /** Stack bond only: where its bond beam spacing and horizontal steel come from. */
  bondSource: words.optional(),
  /** The engineer's own classification. Never worked out from the model. */
  bearing: z.enum(["bearing", "non_bearing"]),
  grout: z.enum(["solid", "partial"]),
  /** "preliminary" lays No. 5 at 48 in to price and coordinate from. Nobody chose it for this wall, and it reads so. */
  vertical: z.union([z.literal("preliminary"), z.strictObject({ size: barSizeSchema, spacingIn: inches.min(8).max(120), coverIn: inches.max(6).default(2) })]).optional(),
  jambCells: z.number().int().min(0).max(4).default(1),
  bondBeams: z.array(z.strictObject({ at: z.union([z.literal("top"), inches]), bars: bars(2) })).max(12).default([]),
  /** Bond beam bars hooked round the end bars, as shear bars are. */
  beamHooks: z.boolean().optional(),
  /** Bent bars that carry the bond beams round a corner with another masonry wall: the leg each way from the corner. The wall that owns the corner lays them. */
  cornerBars: z.strictObject({ legIn: inches.min(8).max(120) }).optional(),
  /** How this wall is joined to a wall that meets it, by that wall's id: at its side, or at a corner whose units or beams don't match. */
  junctions: z.record(z.string(), junction).default({}),
  lintel: lintel.optional(),
  openings: z.record(z.string(), z.strictObject({ lintel: lintel.optional(), /** A drawing label, so short and without words that could carry anything else. */ lintelMark: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9.-]{0,11}$/, "is a short mark such as L1 (letters, digits, - and .)").optional(), skip: z.boolean().optional() })).default({}),
  /** What it stands on: a footing or a wall, by id. */
  supportId: z.string().trim().min(1).max(80).optional(),
  dowels: z.strictObject({ size: barSizeSchema, embedIn: inches.max(60), projectIn: inches.max(120), /** A 90 degree hook on the end in what is underneath. */ hooked: z.boolean().optional() }).optional(),
  /** The framed wall above, by id, and the bolts for its plate. */
  aboveId: z.string().trim().min(1).max(80).optional(),
  anchors: z.strictObject({ diameterIn: inches.max(1.5), spacingIn: inches.max(144), embedIn: inches.max(36), projectIn: inches.max(12), endIn: inches.max(24), source: words, /** "plate": for a plate with no wall drawn on it. */ for: z.literal("plate").optional() }).optional(),
  /** Laps and stock: the engineer's lap, and the longest bar bought. */
  lapIn: inches.max(120).optional(),
  longestBarFt: z.number().finite().min(4).max(60).optional(),
  groutPcf: z.number().finite().min(90).max(160).optional(),
  /** Added to quantities to order, percent. */
  wastePct: z.strictObject({ units: non.max(50), mortar: non.max(100), grout: non.max(100), bars: non.max(50) }).optional(),
  movementJoints: movementJoints.optional(),
  jointReinforcement: jointReinforcement.optional(),
  /** Where the base steps, from the wall's first face: from there on it stands this much over the wall's lowest base, on its own footing or wall. */
  steps: z.array(z.strictObject({ atIn: non.max(12_000), riseIn: non.max(480), supportId: z.string().trim().min(1).max(80).optional() })).min(1).max(12).optional(),
  veneer: veneer.optional(),
  /** Half-high courses by the height of their tops over the base. The units are taken with the shells and webs stated for the others. */
  halfHigh: z.strictObject({ at: z.array(z.union([z.literal("top"), inches.min(4)])).min(1).max(6) }).optional(),
}).refine((l) => (l.bond === "stack") === (l.bondSource !== undefined), { path: ["bond"], message: "stack goes with bondSource: where its bond beam spacing and horizontal steel come from" });
type StoredLayout = z.output<typeof layout>;
/** As read: the bars of a "preliminary" wall are filled in, and marked. */
export type MasonryStoredLayout = Omit<StoredLayout, "vertical"> & { readonly vertical?: { readonly size: number; readonly spacingIn: number; readonly coverIn: number } | undefined; readonly preliminary: boolean };
export const PRELIMINARY_BARS = { size: 5, spacingIn: 48, coverIn: 2 } as const;
/** What to store from a layout that was read. */
export function storedMasonryLayout(l: MasonryStoredLayout): StoredLayout {
  const { preliminary, vertical, ...rest } = l;
  return { ...rest, ...(preliminary ? { vertical: "preliminary" as const } : vertical ? { vertical } : {}) };
}

const perOpening = z.strictObject({ uniformPlf: z.number().finite().positive(), lateralSupportIn: inches.optional(), service: z.strictObject({ uniformPlf: z.number().finite().positive(), spanOver: z.number().finite().min(100).max(2000) }).optional() });
export const MASONRY_SEPARATE = ["base", "top", "anchors", "movement_joints", "lateral"] as const;
export type MasonrySeparateItem = (typeof MASONRY_SEPARATE)[number];
/** An anchor bolt's own data and the loads at the plate, on each foot of it. At the design's own level: factored for strength, service for allowable stress. */
const anchorDesign = z.strictObject({
  type: z.enum(["headed", "bent"]), fyPsi: z.number().finite().positive().max(150_000), fuPsi: z.number().finite().positive().max(200_000).optional(),
  threadsPerIn: z.number().finite().positive().max(40).optional(), /** Bent bolts: the leg past the inside of the bend. */ legIn: inches.max(12).optional(), groutKind: z.enum(["fine", "coarse"]).optional(),
  upliftPlf: non, alongPlf: non, acrossPlf: non, source: words,
});
/** The strip footing under the wall, for the wall footing calculation. Its width and thickness are read from the model. Loads at the wall's base, on each foot. */
const stripFooting = z.strictObject({
  deadPlf: non, livePlf: non, /** Left out: the larger of 1.4D and 1.2D + 1.6L. */ factoredPlf: z.number().finite().positive().optional(), allowableBearingPsf: z.number().finite().positive().max(100_000), soilDepthFt: non.max(50).default(0), fyPsi: z.number().finite().min(40_000).max(100_000),
  transverse: z.strictObject({ size: barSizeSchema, spacingIn: inches.min(3).max(48) }), longitudinal: z.strictObject({ size: barSizeSchema, count: z.number().int().min(2).max(200) }).optional(), source: words,
});
/** The concrete the dowels go into. The footing's size and bars are read from the model. */
const concreteBase = z.strictObject({
  concrete: z.literal("ACI 318-19"), fcPsi: z.number().finite().min(2500).max(10_000), lambda: z.number().finite().min(0.75).max(1).optional(), coverIn: inches.min(0.75).max(12),
  /** The dowels carry compression too. */
  compression: z.boolean().optional(),
  /** Factored load on each foot of footing. Read from the wall's loads for strength design; allowable stress design has none, so it is stated. */
  factoredAxialPlf: non.optional(),
  /** Factored shear across the wall on each foot of its base. As factoredAxialPlf. */
  factoredShearPlf: non.optional(), footing: stripFooting.optional(), source: words,
});
/** A masonry wall under this one: its bars, grout and strength are read from its own set. */
const masonryBase = z.strictObject({ masonry: z.literal(true), source: words });
const baseDesign = z.union([concreteBase, masonryBase]);
const topLoads = { upliftPlf: non, alongPlf: non, acrossPlf: non };
/** What holds the wall's top, on each foot, and the strength its source states at the design's own level: design strength for factored loads, allowable for service. */
const topDesign = z.strictObject({
  ...topLoads, strength: z.strictObject({ ...topLoads, source: words }),
  /** What the plate, its bolt holes and washers carry at one bolt. */
  plate: z.strictObject({ upliftLb: non, alongLb: non, acrossLb: non, source: words }).optional(), source: words,
});
/** A wall that meets this one and works with it: the bars that cross in their shared bond beams, and the factored shear along the junction. */
const junctionDesign = z.strictObject({ bars: bars(4), legIn: inches.max(240), hooked: z.boolean().optional(), factoredShearLb: non, source: words });

const designFields = z.strictObject({
  method: z.enum(["strength", "allowable"]),
  /** What every load in this design is. Left out of a strength design it is factored. An allowable stress design has to say service. */
  loads: z.enum(["factored", "service"]).optional(),
  combination: words,
  loadSource: words,
  material: masonryMaterialSchema,
  /** Each foot of wall, out of plane. Factored. */
  wall: z.strictObject({
    axialPlf: non, eccentricityIn: non.default(0), wallPsf: non, transversePsf: non, ductilityAxialPlf: non.optional(),
    service: z.strictObject({ axialPlf: non, wallPsf: non, transversePsf: non }).optional(), ends: z.literal("pinned"),
  }).optional(),
  /** Lengths of wall between openings taking load along the wall. From the wall's first face. Factored. */
  segments: z.array(z.strictObject({
    name: z.string().trim().min(1).max(40), fromIn: non, toIn: z.number().finite().positive(), axialLb: non, shearLb: z.number().finite().positive(), momentLbFt: non,
    ductilityAxialLb: non.optional(), type: z.enum(["ordinary", "intermediate", "special"]), frictionMu: z.number().finite().positive().max(1).optional(),
  })).max(12).default([]),
  /** By opening id, or "*" for every opening. Factored, with the masonry over the opening. */
  lintels: z.record(z.string(), perOpening).default({}),
  /** The strip each side of an opening that carries what lands on it: the width the engineer takes, clipped to the wall that is there. */
  strips: z.strictObject({ widthIn: inches.min(8).max(144), source: words }).optional(),
  anchors: anchorDesign.optional(),
  base: baseDesign.optional(),
  top: topDesign.optional(),
  /** The building's seismic design category, and whether this wall is part of what resists earthquakes. */
  seismic: z.strictObject({ category: z.enum(SEISMIC_CATEGORIES), resists: z.boolean(), source: words }).optional(),
  /** By the other wall's id. */
  junctions: z.record(z.string(), junctionDesign).optional(),
  /** A wall with no vertical bars, checked as plain masonry: the tension it may take across its bed joints, with the table and row it was read from. */
  unreinforced: z.strictObject({ tensionPsi: non.max(400), source: words }).optional(),
  /** Where something this can't work out is worked out: the calculation or drawing, in the engineer's words. */
  separately: z.partialRecord(z.enum(MASONRY_SEPARATE), words).default({}),
  /** Who accepted this design for these loads, as the digest at the time. */
  acceptedFor: z.string().max(16).optional(),
  /** Why it was accepted with something open. */
  acceptedDespite: z.string().trim().min(10).max(300).optional(),
});
/** Loads of one level only: a service load never meets a design strength, nor a factored one an allowable stress. */
const design = designFields.superRefine((d, ctx) => {
  const say = (path: string[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (d.method === "strength" && d.loads === "service") say(["loads"], "strength design takes factored loads. State them, or use method allowable.");
  if (d.method !== "allowable") {
    if (d.base && "concrete" in d.base && (d.base.factoredAxialPlf !== undefined || d.base.factoredShearPlf !== undefined)) say(["base"], "a strength design reads the factored load on the footing from wall. Leave factoredAxialPlf and factoredShearPlf out.");
    return;
  }
  if (d.loads !== "service") say(["loads"], 'allowable stress design takes service loads. Say loads: "service" once every load here is one.');
  if (d.wall?.service || d.wall?.ductilityAxialPlf !== undefined) say(["wall"], "service and ductilityAxialPlf belong to strength design. Leave them out.");
  if (d.segments.some((g) => g.ductilityAxialLb !== undefined)) say(["segments"], "ductilityAxialLb belongs to strength design. Leave it out.");
});
export type MasonryWallDesign = z.output<typeof design>;

const LAYOUT: JsonField<StoredLayout> = {
  key: "struct.masonry_layout", max: 6400, label: "Masonry layout", property: "Layout", schema: layout,
  description: "JSON: { unit: { nominalThicknessIn, faceShellIn, webIn, densityPcf?, maker?, source, status }, bearing (bearing | non_bearing), grout (solid | partial), bond? (running | stack, with bondSource), vertical?, jambCells?, bondBeams?, beamHooks?, cornerBars?, junctions?, lintel?, openings?, supportId?, dowels?, aboveId?, anchors?, lapIn?, longestBarFt?, groutPcf?, wastePct?, movementJoints?, halfHigh?, jointReinforcement?, steps?, veneer? }. The engineer states every size.",
};
const DESIGN: JsonField<MasonryWallDesign> = {
  key: "struct.masonry_design", max: 6400, label: "Masonry loads", property: "DesignLoads", schema: design,
  description: "JSON: the method, the material strengths and the loads the wall is checked for, each with its source. A load left out is reported as not checked.",
};

export function masonryWallParameters(): PackParameterSet["parameters"] {
  const at = { classId: MASONRY_WALL_CLASS, group: "Masonry wall", pset: "MutinyBIM_MasonryWall" };
  return [
    { key: MASONRY_WALL_ID_KEY, label: "Wall built in masonry", classes: [MASONRY_WALL_CLASS], valueType: "text", maxLength: 80, group: at.group, description: "Element id of the wall this masonry builds.", ifc: { pset: at.pset, property: "BuiltWall" }, copyReference: "elementId" },
    ...jsonParameters([LAYOUT, DESIGN], at),
  ];
}

export const isMasonryWall = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === MASONRY_WALL_CLASS;

export interface MasonryWallSettings { readonly wallId: string | null; readonly layout: MasonryStoredLayout | null; readonly design: MasonryWallDesign | null }

const layoutOf = (l: StoredLayout | null | undefined): MasonryStoredLayout | null => {
  if (!l) return null;
  const { vertical, ...rest } = l;
  const preliminary = vertical === "preliminary";
  return { ...rest, preliminary, ...(preliminary ? { vertical: PRELIMINARY_BARS } : vertical ? { vertical } : {}) };
};

const memo = new WeakMap<BimElement, { settings: MasonryWallSettings; problems: readonly string[] }>();
export function readMasonryWallSettings(el: BimElement): { readonly settings: MasonryWallSettings; readonly problems: readonly string[] } {
  const hit = memo.get(el);
  if (hit) return hit;
  const problems: string[] = [];
  const raw = el.kind === "component" ? el.values?.[MASONRY_WALL_ID_KEY] : undefined;
  const out = { settings: { wallId: typeof raw === "string" && raw.trim() ? raw.trim() : null, layout: layoutOf(readJson(el, LAYOUT, problems)), design: readJson(el, DESIGN, problems) ?? null }, problems };
  memo.set(el, out);
  return out;
}

export interface MasonryWallSettingsInput { wallId: string; layout: z.input<typeof layout>; design?: z.input<typeof design> }

/** The values to store, checked, or why not. */
export function masonryWallValues(s: MasonryWallSettingsInput): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const values: Record<string, string | null> = { [MASONRY_WALL_ID_KEY]: s.wallId };
  const l = layout.safeParse(s.layout);
  if (!l.success) return { refused: `Masonry layout: ${l.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ")}` };
  let refused = writeJson(LAYOUT, l.data, values);
  if (!refused && s.design) {
    const d = design.safeParse(s.design);
    refused = d.success ? writeJson(DESIGN, d.data, values) : `Masonry loads: ${d.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ")}`;
  } else if (!refused) for (const k of partKeys(DESIGN)) values[k] = null;
  return refused ? { refused } : { values };
}

/** What a guest's copy keeps: the wall and the layout its units, grout and bars are laid from, and nothing stated about either. */
export const MASONRY_GUEST_KEYS: readonly string[] = [MASONRY_WALL_ID_KEY, ...partKeys(LAYOUT)];
const UNSHARED = "not shared";
export function masonryGuestValues(el: BimElement, elements: Readonly<Record<string, BimElement>>): Record<string, string> {
  if (!isMasonryWall(el)) return {};
  const { wallId, layout: l } = readMasonryWallSettings(el).settings;
  const wall = wallId ? elements[wallId] : undefined;
  if (!l || wall?.kind !== "wall") return {};
  const { unit: { maker: _m, productId: _p, revision: _r, densityPcf: _d, ...unit }, anchors, supportId, aboveId, openings, junctions, lintel: every, groutPcf: _g, wastePct: _w, movementJoints, jointReinforcement, bondSource, steps, veneer, ...rest } = storedMasonryLayout(l);
  // A precast lintel keeps its size, and none of its maker's words or strength.
  const bare = (p: NonNullable<typeof every>): NonNullable<typeof every> => (p.type === "precast" ? { type: "precast", courses: p.courses, bearingIn: p.bearingIn, product: UNSHARED, source: UNSHARED } : p);
  // Lintel marks stay behind: they label drawings, and a guest is sent none.
  // Ids only of records that are there: a stored one could hold any words.
  const known = (id: string | undefined) => id !== undefined && elements[id] !== undefined;
  const mine = Object.entries(openings).filter(([id]) => { const o = elements[id]; return o?.kind === "opening" && o.hostId === wall.id; }).map(([id, { lintelMark: _mark, ...v }]): [string, StoredLayout["openings"][string]] => [id, { ...v, ...(v.lintel ? { lintel: bare(v.lintel) } : {}) }]);
  const out: Record<string, string | null> = { [MASONRY_WALL_ID_KEY]: wall.id };
  const refused = writeJson(LAYOUT, {
    ...rest, unit: { ...unit, source: UNSHARED }, openings: Object.fromEntries(mine), ...(every ? { lintel: bare(every) } : {}),
    junctions: Object.fromEntries(Object.entries(junctions).filter(([id]) => known(id)).map(([id, j]) => [id, { ...j, detail: UNSHARED }])),
    ...(steps ? { steps: steps.map(({ supportId: s, ...x }) => ({ ...x, ...(known(s) ? { supportId: s } : {}) })) } : {}), ...(bondSource ? { bondSource: UNSHARED } : {}),
    ...(veneer ? { veneer: { ...veneer, unit: { thicknessIn: veneer.unit.thicknessIn, highIn: veneer.unit.highIn, lengthIn: veneer.unit.lengthIn, source: UNSHARED }, ties: { ...veneer.ties, product: UNSHARED, source: UNSHARED, ...(veneer.ties.edges ? { edges: { ...veneer.ties.edges, source: UNSHARED } } : {}) }, support: UNSHARED, ...(veneer.overOpenings ? { overOpenings: UNSHARED } : {}), ...(veneer.flashing ? { flashing: { ...veneer.flashing, detail: UNSHARED } } : {}) } } : {}), ...(anchors ? { anchors: { ...anchors, source: UNSHARED } } : {}), ...(movementJoints ? { movementJoints: { ...movementJoints, source: UNSHARED } } : {}), ...(jointReinforcement ? { jointReinforcement: { ...jointReinforcement, product: UNSHARED, source: UNSHARED } } : {}), ...(known(supportId) ? { supportId } : {}), ...(known(aboveId) ? { aboveId } : {}),
  }, out);
  return refused ? {} : Object.fromEntries(Object.entries(out).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
}

const index = new WeakMap<object, ReadonlyMap<string, readonly BimElement[]>>();
/** Every wall built in masonry, with its sets in id order. The first one builds it. */
export function masonryWallIndex(elements: Readonly<Record<string, BimElement>>): ReadonlyMap<string, readonly BimElement[]> {
  const hit = index.get(elements);
  if (hit) return hit;
  const out = new Map<string, BimElement[]>();
  for (const el of elementsOfKind(elements, "component")) {
    if (!isMasonryWall(el)) continue;
    const { wallId } = readMasonryWallSettings(el).settings;
    if (wallId) out.set(wallId, [...(out.get(wallId) ?? []), el]);
  }
  for (const list of out.values()) list.sort((a, b) => (a.id < b.id ? -1 : 1));
  index.set(elements, out);
  return out;
}
