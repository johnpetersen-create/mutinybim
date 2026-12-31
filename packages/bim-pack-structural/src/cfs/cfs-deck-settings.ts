// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, readingKinds, type BimElement } from "@permitzip/bim-kernel";
import { cfsLoadCaseSchema, cfsPlacedLoadSchema } from "./cfs-deck-loads";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { cfsStiffenerSchema } from "./cfs-stiffener";
import { cfsConnectorProductSchema, cfsInstalledSchema } from "./cfs-connector";
import { jsonParameters, partKeys, readJson, readJsonValues, writeJson, type JsonField } from "../json-parts";
import { cfsDimensionsSchema, cfsProductSchema, cfsRollFormerSchema, sectionFor, selectedProduct, twiceSelected, type CfsProduct, type CfsRollFormer } from "./cfs-catalog";
import { cfsDirectStrengthSchema } from "./cfs-direct-strength";
import { designationKey, parseCfsDesignation, type CfsEnteredDimensions, type CfsParse } from "./cfs-section";

/**
 * What a cold-formed steel floor or roof framing set stores: the floor or roof
 * it frames, the layout the engineer chose, the loads and connection strengths
 * they state for its checks, and the products and roll former they have
 * recorded. Members and results are worked out on every read and never stored.
 */

export type CfsDeckKind = "floor" | "roof";
export const CFS_FLOOR_CLASS = "struct.cfs_floor_framing";
export const CFS_ROOF_CLASS = "struct.cfs_roof_framing";
export const CFS_FLOOR_CATEGORY = "cfs_floor_framing";
export const CFS_ROOF_CATEGORY = "cfs_roof_framing";
export const CFS_DECK_HOST_KEY: Readonly<Record<CfsDeckKind, string>> = { floor: "struct.cfs_floor_id", roof: "struct.cfs_roof_id" };
/** On a part saved from a set: the set, and which of its members the part is. */
export const CFS_DECK_PART_KEYS = { set: "struct.cfs_framing_set", member: "struct.cfs_framing_member" } as const;

const code = z.string().trim().toUpperCase().min(6).max(20);
const id = z.string().trim().min(1).max(80);
const mm = z.number().finite().positive().max(100_000);
const height = z.number().finite().min(-1_000_000).max(1_000_000);
const inches = z.number().finite().positive().max(720);
const words = z.string().trim().min(3).max(200);
const plies = z.union([z.literal(1), z.literal(2)]);
const layoutNumber = z.string().regex(/^[1-9]\d{0,3}$/, "is a layout number such as 5");
const coating = z.string().trim().max(40).optional();
/** How two C-sections make one member: webs touching, or lips facing. */
const pairs = z.enum(["back_to_back", "box"]).default("back_to_back");
const opening = z.strictObject({ headerPlies: plies.optional(), trimmerPlies: plies.optional() });
const override = z.strictObject({ double: z.boolean().optional(), skip: z.boolean().optional() });
// Each station lays out physical steel. Reject duplicates on both writes and stored-model reads.
const distinctStations = (stations: readonly number[]) => new Set(stations).size === stations.length;
const postStations = z.array(z.number().finite().nonnegative().max(100_000)).max(12).refine(distinctStations, "Post positions must be distinct.").default([]);
/** Flat strap across the top and bottom of the members, in rows this far from the layout's low edge. */
const bridging = z.strictObject({ widthIn: z.number().finite().min(0.5).max(12), mils: z.number().int().min(27).max(118), rowsMm: z.array(mm).min(1).max(12).refine(distinctStations, "Bridging rows must be distinct.") });

const girder = z.strictObject({
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,11}$/, "is a short name such as G1"), x: height, y: height, size: code, plies,
  /** Post centres from the girder's start. */
  postsMm: postStations, post: code.optional(), postPlies: plies.default(1),
  /** World height the posts stand at. */
  postBaseMm: height.optional(),
});
const floorLayout = z.strictObject({
  joist: code, rim: code,
  spacingMm: mm.min(150).max(1220), directionDeg: z.number().finite().min(-360).max(360), layoutFrom: z.enum(["min", "max"]).default("min"),
  supports: z.array(id).max(24),
  /** One joist over its interior supports, or one cut at each. */
  continuous: z.boolean().default(false),
  /** Supports the joists run past to a free end, and the least each runs back behind it. */
  cantilevers: z.record(id, mm).optional(),
  header: code.optional(), trimmer: code.optional(), headerPlies: plies.optional(), trimmerPlies: plies.optional(), pairs,
  openings: z.record(z.string(), opening).default({}),
  girders: z.array(girder).max(8).default([]),
  blockingAtSupports: z.boolean().default(false), blockingRowsMm: z.array(mm).max(12).refine(distinctStations, "Blocking rows must be distinct.").default([]), bridging: bridging.optional(),
  /** Holes the mill punches at mid-depth in every joist and tail joist, from its start. One closer than this to an end, or to the edge of a bearing, is left out. */
  punchouts: z.strictObject({ widthIn: inches.max(2.5), lengthIn: inches.max(4.5), spacingIn: inches.min(24), firstIn: inches, endClearIn: inches.min(10), bearingClearIn: inches }).optional(),
  joists: z.record(layoutNumber, override).default({}), coating,
});
export type CfsFloorLayout = z.output<typeof floorLayout>;
const roofLayout = z.strictObject({
  rafter: code, spacingMm: mm.min(150).max(1220), layoutFrom: z.enum(["min", "max"]).default("min"),
  supports: z.array(id).max(24),
  header: code.optional(), trimmer: code.optional(), headerPlies: plies.optional(), trimmerPlies: plies.optional(), pairs,
  openings: z.record(z.string(), opening).default({}),
  hip: z.strictObject({ size: code, plies }).optional(),
  /** Other roofs that meet this one in valleys, framed with it. */
  joined: z.array(id).min(1).max(6).optional(),
  /** How they meet: valley members that carry the jacks of both, or the others built over this one on a track laid flat along each valley. */
  valley: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("rafters"), size: code, plies }), z.strictObject({ kind: z.literal("overbuilt"), size: code })]).optional(),
  /** A tie across every pair of rafters, on the walls. The ridge then carries nothing: the rafters lean on each other, and the ties hold their feet. */
  ties: z.strictObject({ size: code, /** Left of its section across the screws at its ends. */ netAreaIn2: z.number().finite().positive().max(50).optional() }).optional(),
  /** A ridge that carries the rafters to posts and walls, or with ties one that only closes their ends. */
  ridge: z.strictObject({ size: code, plies, postsMm: postStations, /** Posts of one ridge by its key, where joined roofs give more than one: { RB2: [...] }. */ postsBy: z.record(z.string().regex(/^RB\d{1,2}$/, "is a ridge such as RB2"), postStations.removeDefault()).optional(), post: code.optional(), postPlies: plies.default(1), postBaseMm: height.optional() }).optional(),
  blockingAtSupports: z.boolean().default(false), bridging: bridging.optional(),
  rafters: z.record(layoutNumber, override).default({}), coating,
});
export type CfsRoofLayout = z.output<typeof roofLayout>;

const lbs = z.number().finite().nonnegative().max(1e6);
/** Design loads on plan, unfactored, one kind at a time, as a truss drawing's design criteria list them. */
export const CFS_TRUSS_LOADS = ["topLivePsf", "topSnowPsf", "topDeadPsf", "bottomLivePsf", "bottomDeadPsf"] as const;
export const CFS_TRUSS_ITEMS = ["truss_bracing", "supports", "diaphragm", "other_loads"] as const;
const trussLoad = z.number().finite().nonnegative().max(2000).optional();
/** Supplier-designed steel trusses in place of joists or rafters: the placed parts, and what the engineer asks of them. */
const trussSet = z.strictObject({
  parts: z.array(id).min(1).max(150).refine((p) => new Set(p).size === p.length, "names a truss twice").readonly(),
  supports: z.array(id).min(1).max(24).readonly(),
  /** What the supplier must have designed them for. */
  loads: z.strictObject({ topLivePsf: trussLoad, topSnowPsf: trussLoad, topDeadPsf: trussLoad, bottomLivePsf: trussLoad, bottomDeadPsf: trussLoad, source: words }).refine((l) => CFS_TRUSS_LOADS.some((k) => l[k] !== undefined), "states no load").optional(),
  /** What fastens each bearing, on the same terms as the supplier's reactions. */
  seat: z.strictObject({ downLb: lbs.optional(), upliftLb: lbs.optional(), source: words }).refine((c) => c.downLb !== undefined || c.upliftLb !== undefined, "states no strength").optional(),
  separately: z.partialRecord(z.enum(CFS_TRUSS_ITEMS), words).default({}),
});
export type CfsTrussSet = z.output<typeof trussSet>;

const psf = z.number().finite().nonnegative().max(2000);
const held = z.union([inches, z.literal("held")]);
/** What holds each flange, and how far apart, or "held" for something along all of it. */
const bracing = z.strictObject({ topIn: held.optional(), bottomIn: held.optional(), /** The free end past the last support is held against moving sideways and twisting. */ freeEndHeld: z.boolean().optional(), source: words,
  /** What a brace between members is built to hold at each flange: its own available strength, its fastening's, and, for a line of `membersPerAnchor` of them, what the line is anchored to. Left out: the force each has to hold is said, and nothing is checked. */
  holds: z.strictObject({ strengthLb: lbs, connectionLb: lbs, membersPerAnchor: z.number().int().min(1).max(200), anchorLb: lbs, source: words }).optional() });
/** Available strength of one connection by the stated method, from its own calculation or its maker's document. */
const connection = z.strictObject({ availableLb: z.number().finite().positive().max(1e6), upliftLb: z.number().finite().positive().max(1e6).optional(), source: words });
/** The same by a product: its document's strengths, used only within its limits. The members' steel comes from the framing; `installed` says the rest. */
const connector = z.strictObject({ product: cfsConnectorProductSchema, installed: cfsInstalledSchema.omit({ memberMils: true, memberFuKsi: true }) });
export const CFS_CONNECTIONS = ["seat", "joist_beam", "tail_header", "header_trimmer", "girder_seat", "rafter_wall", "rafter_ridge", "rafter_hip", "hip_wall", "hip_ridge", "rafter_valley", "valley_wall", "valley_ridge", "valley_plate", "ridge_ridge", "tie_rafter", "post_ends"] as const;
export type CfsConnectionKind = (typeof CFS_CONNECTIONS)[number];
export const CFS_DECK_ITEMS = ["edges", "supports", "diaphragm", "built_up", "uplift", "other_loads", "vibration", "valley_plates", "ties"] as const;
export type CfsDeckItemKind = (typeof CFS_DECK_ITEMS)[number] | (typeof CFS_TRUSS_ITEMS)[number] | "truss_design";

const design = z.strictObject({
  method: z.enum(["ASD", "LRFD"]), combination: words, loadSource: words,
  /** Joists, rafters, beams, ties and posts by S100's Direct Strength Method. Left out: the Effective Width Method. */
  directStrength: cfsDirectStrengthSchema.optional(),
  fyKsi: z.number().finite().min(25).max(80), fuKsi: z.number().finite().min(30).max(100), materialSource: words,
  /** On plan, in the stated combination: what is always there, and what may sit on any spans. */
  steadyPsf: psf, patternPsf: psf,
  service: z.strictObject({ steadyPsf: psf.default(0), patternPsf: psf, spanOver: z.number().finite().min(60).max(1200), source: words }).optional(),
  /** Roofs: the net load off the roof, square to it, in its own combination. */
  uplift: z.strictObject({ netPsf: psf, combination: words, source: words }).optional(),
  /** Joists, rafters and trimmers. */
  bracing: bracing.optional(),
  /** Headers, girders, hips and the ridge. */
  carrierBracing: bracing.optional(),
  /** Two rows of fasteners through the webs of every pair back to back: along it, between the rows, and one fastener's available tension strength. */
  pairTies: z.strictObject({ spacingIn: inches, gaugeIn: inches, tensionLb: z.number().finite().positive().max(1e5), source: words }).optional(),
  /** Floors: how much one joist may move under a load at one place, and how slowly it may ring, each against a limit stated here. share is the part of the load one joist takes. */
  vibration: z.strictObject({
    deflection: z.strictObject({ pointLb: z.number().finite().positive().max(5000), mostIn: z.number().finite().positive().max(5), share: z.number().finite().positive().max(1).default(1) }).optional(),
    frequency: z.strictObject({ leastHz: z.number().finite().positive().max(100), /** Everything that moves with the floor, the steel too. */ weightPsf: z.number().finite().positive().max(1000) }).optional(),
    source: words,
  }).refine((v) => v.deflection || v.frequency, "states no limit").optional(),
  connections: z.partialRecord(z.enum(CFS_CONNECTIONS), z.union([connection, connector])).default({}),
  /** Loads on one member besides the floor's or roof's own, by member key: along it, and at places from its start. */
  members: z.record(z.string().max(80), z.strictObject({ uniformPlf: z.number().finite().nonnegative().max(1e5).default(0), points: z.array(z.strictObject({ atMm: z.number().finite().nonnegative().max(100_000), loadLb: z.number().finite().nonnegative().max(1e6), /** How long it bears on the top flange, or "web" through a connection. */ bearingIn: z.union([inches, z.literal("web")]).optional() })).max(8).default([]), source: words })).default({}),
  /** A stiffener fastened to a member's web, by member key, at every place it bears and under everything that sits on it. */
  stiffeners: z.record(z.string().max(80), cfsStiffenerSchema).optional(),
  /** Loads on part of the floor or roof, placed on plan: equipment, a partition, a drift, a pond. */
  placed: z.array(cfsPlacedLoadSchema).max(16).optional(),
  /** The same framing under other loads, each checked as well: snow on one side only. */
  cases: z.array(cfsLoadCaseSchema).max(6).optional(),
  /** Where each thing this doesn't work out is worked out instead. */
  separately: z.partialRecord(z.enum(CFS_DECK_ITEMS), words).default({}),
  acceptedFor: z.string().max(16).optional(),
  acceptedDespite: z.string().trim().min(10).max(300).optional(),
}).superRefine((d, ctx) => {
  const say = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  const cases = new Set((d.cases ?? []).map((c) => c.id));
  if (cases.size !== (d.cases ?? []).length) say("cases", "names two cases alike");
  if (new Set((d.placed ?? []).map((l) => l.id)).size !== (d.placed ?? []).length) say("placed", "names two loads alike");
  for (const l of d.placed ?? []) for (const c of l.cases ?? []) if (!cases.has(c)) say("placed", `load ${l.id} acts in ${c}, which is not a stated case`);
  if (d.service) for (const c of d.cases ?? []) for (const x of [c.everywhere, ...Object.values(c.planes)]) if (x && !x.service) say("cases", `case ${c.id} needs its service loads too, as the first loads have`);
});
export type CfsDeckDesign = z.output<typeof design>;

const screw = z.strictObject({ size: z.string().trim().min(2).max(40), source: words, /** At each place, every ply together. */ perPlace: z.number().int().min(1).max(60) });
/** Screws to buy. How many at each place is stated here; the places come from the framing. */
const fasteners = z.strictObject({
  joints: z.partialRecord(z.enum(CFS_CONNECTIONS).exclude(["valley_plate"]), screw).default({}),
  /** Between the halves of each pair back to back: two rows, spaced as design.pairTies says. */
  pairs: screw.omit({ perPlace: true }).optional(),
  /** Each strap at each joist or rafter it crosses. */
  bridging: screw.optional(),
  /** Added to the net count when ordering. */
  wastePercent: z.number().finite().nonnegative().max(50).optional(),
}).refine((f) => Object.keys(f.joints).length || f.pairs || f.bridging, "states no screw");
export type CfsDeckFastenerSettings = z.output<typeof fasteners>;

const savedRecord = z.strictObject({ signature: z.string().max(16), count: z.number().int().nonnegative() });
export type CfsDeckSaved = z.output<typeof savedRecord>;

interface Fields {
  readonly layout: JsonField<CfsFloorLayout> | JsonField<CfsRoofLayout>;
  readonly trusses: JsonField<CfsTrussSet>;
  readonly design: JsonField<CfsDeckDesign>;
  readonly products: JsonField<CfsProduct[]>;
  readonly machine: JsonField<CfsRollFormer>;
  readonly fasteners: JsonField<CfsDeckFastenerSettings>;
  readonly saved: JsonField<CfsDeckSaved>;
  /** Only in a guest's copy, and so not a parameter anyone can set: the drawn size of a selected product, by designation. */
  readonly shapes: JsonField<Record<string, CfsEnteredDimensions>>;
  readonly drawingOnly: string;
}
const LAYOUT_TEXT: Readonly<Record<CfsDeckKind, string>> = {
  floor: "JSON: { joist, rim (a track), spacingMm, directionDeg (the way the joists run), supports: [wall and beam ids], layoutFrom?, continuous?, cantilevers?: { [support id]: mm back from it }, header?, trimmer?, headerPlies?, trimmerPlies?, pairs? (back_to_back | box), openings?: { hole1: { headerPlies?, trimmerPlies? } }, girders?: [{ id, x, y, size, plies, postsMm?, post?, postPlies?, postBaseMm? }], blockingAtSupports?, blockingRowsMm?, bridging?: { widthIn, mils, rowsMm }, joists?: { [n]: { double?, skip? } }, coating? }. The engineer states every size.",
  roof: "JSON: { rafter, spacingMm, supports: [wall ids], layoutFrom?, header?, trimmer?, headerPlies?, trimmerPlies?, pairs? (back_to_back | box), openings?: { opening1: { headerPlies?, trimmerPlies? } }, hip?: { size, plies }, joined?: [other roof ids], valley?: { kind: rafters, size, plies } | { kind: overbuilt, size (a track) }, ties?: { size, netAreaIn2? } (across each pair of rafters at the walls: the ridge then carries nothing and has no posts), ridge?: { size, plies, postsMm?, postsBy?, post?, postPlies?, postBaseMm? }, blockingAtSupports?, bridging?: { widthIn, mils, rowsMm }, rafters?: { [n]: { double?, skip? } }, coating? }. The engineer states every size.",
};
function fieldsOf(kind: CfsDeckKind): Fields {
  const at = `struct.cfs_${kind}`;
  const name = kind === "floor" ? "Steel floor" : "Steel roof";
  const layout = kind === "floor"
    ? { key: `${at}_layout`, max: 3200, label: `${name} layout`, property: "Layout", schema: floorLayout, description: LAYOUT_TEXT.floor } satisfies JsonField<CfsFloorLayout>
    : { key: `${at}_layout`, max: 2400, label: `${name} layout`, property: "Layout", schema: roofLayout, description: LAYOUT_TEXT.roof } satisfies JsonField<CfsRoofLayout>;
  return {
    layout,
    trusses: { key: `${at}_trusses`, max: 8000, label: `${name} trusses`, property: "Trusses", schema: trussSet, description: "JSON, in place of a layout: { parts: [ids of placed steel trusses], supports: [wall and beam ids], loads?: { topLivePsf?, topSnowPsf?, topDeadPsf?, bottomLivePsf?, bottomDeadPsf?, source } (what the supplier must have designed for), seat?: { downLb?, upliftLb?, source } (what fastens each bearing), separately?: { truss_bracing?, supports?, diaphragm?, other_loads? } }. The supplier designs the trusses: they are checked for fit and against what their drawings state." },
    design: { key: `${at}_design`, max: 8000, label: `${name} loads`, property: "DesignLoads", schema: design, description: "JSON: the method, material, loads on plan, bracing and connection strengths the framing is checked for, each with its source, and where the rest is worked out (separately). Anything left out is reported as not checked." },
    products: { key: `${at}_products`, max: 3200, label: `${name} products`, property: "Products", schema: z.array(cfsProductSchema).max(20), description: "JSON list of makers' products, typed from their own documents, as on steel wall framing. A selected product's geometry and strength are used throughout." },
    machine: { key: `${at}_roll_former`, max: 1200, label: `${name} roll former`, property: "RollFormer", schema: cfsRollFormerSchema, description: "JSON: what a stated roll forming machine makes, from its own document, as on steel wall framing." },
    fasteners: { key: `${at}_fasteners`, max: 2400, label: `${name} screws`, property: "Fasteners", schema: fasteners, description: "JSON for counting screws: { joints?: { [connection]: { size, perPlace, source } }, pairs?: { size, source } (two rows at design.pairTies' spacing), bridging?: { size, perPlace, source }, wastePercent? }. A count, not a connection check." },
    saved: { key: `${at}_saved`, max: 400, label: `${name} saved as parts`, property: "SavedAsParts", schema: savedRecord, description: "JSON written when the framing is saved as parts: what it was worked out from, and how many parts." },
    shapes: { key: `${at}_shapes`, max: 3200, label: `${name} sizes`, property: "Sizes", schema: z.record(code, cfsDimensionsSchema), description: "JSON: the drawn dimensions of a designation, in inches." },
    drawingOnly: `${at}_drawing_only`,
  };
}
const FIELDS: Readonly<Record<CfsDeckKind, Fields>> = { floor: fieldsOf("floor"), roof: fieldsOf("roof") };
const CLASS: Readonly<Record<CfsDeckKind, string>> = { floor: CFS_FLOOR_CLASS, roof: CFS_ROOF_CLASS };

export function cfsDeckParameters(partClassId: string): PackParameterSet["parameters"] {
  const rows = (["floor", "roof"] as const).flatMap((kind) => {
    const f = FIELDS[kind];
    const at = { classId: CLASS[kind], group: kind === "floor" ? "Steel floor framing" : "Steel roof framing", pset: kind === "floor" ? "MutinyBIM_SteelFloorFraming" : "MutinyBIM_SteelRoofFraming" };
    return [
      { key: CFS_DECK_HOST_KEY[kind], label: `Framed ${kind}`, classes: [CLASS[kind]], valueType: "text" as const, maxLength: 80, group: at.group, description: `Element id of the ${kind} this framing frames.`, ifc: { pset: at.pset, property: kind === "floor" ? "FramedFloor" : "FramedRoof" }, copyReference: "elementId" as const },
      ...jsonParameters([f.layout, f.trusses, f.design, f.products, f.machine, f.fasteners, f.saved] as JsonField<unknown>[], at),
    ];
  });
  const part = { classes: [partClassId], valueType: "text" as const, group: "Structural framing" };
  return [
    ...rows,
    { key: CFS_DECK_PART_KEYS.set, label: "Steel framing set", ...part, maxLength: 80, description: "Element id of the steel floor or roof framing set this part was saved from.", ifc: { pset: "MutinyBIM_SteelFraming", property: "FramingSet" }, copyReference: "elementId" as const },
    { key: CFS_DECK_PART_KEYS.member, label: "Steel framing member", ...part, maxLength: 120, description: "Which member of the steel framing set this part is, by its stable key.", ifc: { pset: "MutinyBIM_SteelFraming", property: "FramingMember" } },
  ];
}

export function cfsDeckKind(el: BimElement | undefined): CfsDeckKind | null {
  if (el?.kind !== "component") return null;
  return el.classId === CFS_FLOOR_CLASS ? "floor" : el.classId === CFS_ROOF_CLASS ? "roof" : null;
}
export const isCfsDeck = (el: BimElement | undefined): boolean => cfsDeckKind(el) !== null;

export interface CfsDeckSettings {
  readonly kind: CfsDeckKind;
  readonly hostId: string | null;
  readonly floor: CfsFloorLayout | null;
  readonly roof: CfsRoofLayout | null;
  /** Supplier trusses in place of a layout. */
  readonly trusses: CfsTrussSet | null;
  readonly design: CfsDeckDesign | null;
  readonly products: readonly CfsProduct[];
  readonly rollFormer: CfsRollFormer | null;
  readonly fasteners: CfsDeckFastenerSettings | null;
  readonly saved: CfsDeckSaved | null;
  /** A guest's copy holds these in place of the products. */
  readonly shapes: Readonly<Record<string, CfsEnteredDimensions>>;
  /** Only in a guest's copy: the drawing was shared, and whatever loads, products and checks the set has were not. */
  readonly drawingOnly: boolean;
}

/** A designation as this set draws it: the selected product's size, or what a guest was sent of it. */
export const drawnDeckSection = (s: Pick<CfsDeckSettings, "products" | "shapes">, designation: string): CfsParse =>
  s.products.length ? sectionFor(s.products, designation) : parseCfsDesignation(designation, s.shapes[designationKey(designation)] ?? {});

export interface CfsDeckStored { readonly settings: CfsDeckSettings; readonly problems: readonly string[] }
const memo = new WeakMap<BimElement, CfsDeckStored>();
export function readCfsDeckSettings(el: BimElement): CfsDeckStored {
  const hit = memo.get(el);
  if (hit) return hit;
  const kind = cfsDeckKind(el) ?? "floor";
  const f = FIELDS[kind];
  const problems: string[] = [];
  const values = el.kind === "component" ? el.values : undefined;
  const raw = values?.[CFS_DECK_HOST_KEY[kind]];
  const design_ = readJson(el, f.design, problems) ?? null;
  const products = readJson(el, f.products, problems) ?? [];
  const out: CfsDeckStored = {
    settings: {
      kind, hostId: typeof raw === "string" && raw.trim() ? raw.trim() : null,
      floor: kind === "floor" ? (readJson(el, f.layout as JsonField<CfsFloorLayout>, problems) ?? null) : null,
      roof: kind === "roof" ? (readJson(el, f.layout as JsonField<CfsRoofLayout>, problems) ?? null) : null,
      trusses: readJson(el, f.trusses, problems) ?? null,
      design: design_, products, rollFormer: readJson(el, f.machine, problems) ?? null, fasteners: readJson(el, f.fasteners, problems) ?? null, saved: readJson(el, f.saved, problems) ?? null,
      // Beside loads or products these would draw one size and check another.
      shapes: design_ || products.length ? {} : (readJson(el, f.shapes, problems) ?? {}),
      drawingOnly: !design_ && !products.length && values?.[f.drawingOnly] === "yes",
    },
    problems,
  };
  memo.set(el, out);
  return out;
}

interface DeckInput { hostId: string; /** In place of a layout. */ trusses?: z.input<typeof trussSet>; design?: z.input<typeof design>; products?: readonly z.input<typeof cfsProductSchema>[]; rollFormer?: z.input<typeof cfsRollFormerSchema>; fasteners?: z.input<typeof fasteners> }
export interface CfsFloorSettingsInput extends DeckInput { kind: "floor"; layout?: z.input<typeof floorLayout> }
export interface CfsRoofSettingsInput extends DeckInput { kind: "roof"; layout?: z.input<typeof roofLayout> }

const clear = (f: Pick<JsonField<unknown>, "key" | "max">, out: Record<string, string | null>): null => { for (const k of partKeys(f)) out[k] = null; return null; };

/** The values to store, checked, or why not. The saved record is left as it is. */
export function cfsDeckValues(s: CfsFloorSettingsInput | CfsRoofSettingsInput): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const twice = twiceSelected((s.products ?? []) as CfsProduct[])[0];
  if (twice) return { refused: `Two selected products stand for ${twice}. Select one.` };
  const f = FIELDS[s.kind];
  const values: Record<string, string | null> = { [CFS_DECK_HOST_KEY[s.kind]]: s.hostId };
  if (!s.layout === !s.trusses) return { refused: `State the ${s.kind}'s layout, or the supplier's trusses that frame it, not ${s.layout ? "both" : "neither"}.` };
  const extra = s.trusses ? (["design", "products", "rollFormer", "fasteners"] as const).filter((k) => s[k] !== undefined) : [];
  if (extra.length) return { refused: `With trusses, leave out ${extra.join(" and ")}: their supplier designs and makes them. trusses.loads states what they must be designed for.` };
  const refused = (s.layout ? writeJson(f.layout as JsonField<unknown>, s.layout, values) : clear(f.layout, values))
    ?? (s.trusses ? writeJson(f.trusses, s.trusses as CfsTrussSet, values) : clear(f.trusses, values))
    ?? (s.design ? writeJson(f.design, s.design as CfsDeckDesign, values) : clear(f.design, values))
    ?? (s.products?.length ? writeJson(f.products, [...s.products] as CfsProduct[], values) : clear(f.products, values))
    ?? (s.rollFormer ? writeJson(f.machine, s.rollFormer as CfsRollFormer, values) : clear(f.machine, values))
    ?? (s.fasteners ? writeJson(f.fasteners, s.fasteners as CfsDeckFastenerSettings, values) : clear(f.fasteners, values));
  return refused ? { refused } : { values };
}

/** Settings checked as they would be stored and read back, without storing them. Parts saved from an earlier layout are not theirs. */
export function trialCfsDeckSettings(s: CfsFloorSettingsInput | CfsRoofSettingsInput): CfsDeckSettings | { readonly refused: string } {
  const encoded = cfsDeckValues(s);
  if ("refused" in encoded) return encoded;
  const f = FIELDS[s.kind];
  const problems: string[] = [];
  const read = <T>(field: JsonField<T>): T | null => readJsonValues(encoded.values, field, problems) ?? null;
  const out: CfsDeckSettings = {
    kind: s.kind, hostId: s.hostId, floor: s.kind === "floor" ? read(f.layout as JsonField<CfsFloorLayout>) : null, roof: s.kind === "roof" ? read(f.layout as JsonField<CfsRoofLayout>) : null,
    trusses: read(f.trusses), design: read(f.design), products: read(f.products) ?? [], rollFormer: read(f.machine), fasteners: read(f.fasteners), saved: null, shapes: {}, drawingOnly: false,
  };
  return problems[0] ? { refused: problems[0] } : out;
}

/** Only the loads and acceptance, for recording a decision on a set as it stands. */
export function cfsDeckDesignValues(kind: CfsDeckKind, d: CfsDeckDesign): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const values: Record<string, string | null> = {};
  const refused = writeJson(FIELDS[kind].design, d, values);
  return refused ? { refused } : { values };
}
export function cfsDeckSavedValues(kind: CfsDeckKind, saved: CfsDeckSaved | null): Record<string, string | null> {
  const values: Record<string, string | null> = {};
  if (saved) writeJson(FIELDS[kind].saved, saved, values); else clear(FIELDS[kind].saved, values);
  return values;
}

/** Which of a product's dimensions change what is drawn. What the designation gives by itself is not sent. */
export function drawnDeckDimensions(products: readonly CfsProduct[], shapes: CfsDeckSettings["shapes"], designation: string): CfsEnteredDimensions {
  const own = products.length ? (selectedProduct(products, designation)?.dimensions ?? {}) : (shapes[designationKey(designation)] ?? {});
  const plain = parseCfsDesignation(designation);
  const is = plain.ok ? plain.shape : undefined;
  const out: CfsEnteredDimensions = {};
  // A bend is drawn square, so its radius isn't sent: it changes nothing a guest sees.
  for (const k of ["webIn", "flangeIn", "lipIn", "thicknessIn"] as const) { const v = own[k]; if (v !== undefined && !(k === "lipIn" && is?.kind !== "stud") && (!is || Math.abs(v - is[k]) > 1e-9)) out[k] = v; }
  return out;
}

export const cfsDeckGuestKeys = (kind: CfsDeckKind): readonly string[] => { const f = FIELDS[kind]; return [CFS_DECK_HOST_KEY[kind], ...partKeys(f.layout), ...partKeys(f.shapes), ...partKeys(f.saved), f.drawingOnly]; };
export function cfsDeckGuestRecord(s: CfsDeckSettings, layout: unknown, shapes: Record<string, CfsEnteredDimensions>): Record<string, string> {
  const f = FIELDS[s.kind];
  const out: Record<string, string | null> = { [CFS_DECK_HOST_KEY[s.kind]]: s.hostId, [f.drawingOnly]: "yes" };
  if (s.saved && writeJson(f.saved, s.saved, out)) return {};
  if (layout !== undefined && writeJson(f.layout as JsonField<unknown>, layout, out)) return {};
  if (Object.keys(shapes).length && writeJson(f.shapes, shapes, out)) return {};
  return Object.fromEntries(Object.entries(out).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
}

const index = new WeakMap<object, ReadonlyMap<string, readonly string[]>>();
/** Every floor and roof with a steel framing set, joined roofs too: its sets in id order. The first frames it. */
export function cfsDeckIndex(view: Readonly<Record<string, BimElement>>): ReadonlyMap<string, readonly string[]> {
  const elements = readingKinds(view, ["component"]);
  const hit = index.get(elements);
  if (hit) return hit;
  const out = new Map<string, string[]>();
  for (const el of elementsOfKind(elements, "component")) {
    if (!isCfsDeck(el)) continue;
    const { hostId, roof } = readCfsDeckSettings(el).settings;
    for (const host of new Set([...(hostId ? [hostId] : []), ...(roof?.joined ?? [])])) out.set(host, [...(out.get(host) ?? []), el.id].sort());
  }
  index.set(elements, out);
  return out;
}
