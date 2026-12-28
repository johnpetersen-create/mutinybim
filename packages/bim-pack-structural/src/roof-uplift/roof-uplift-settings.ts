// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { jsonParameters, partKeys, readJson, writeJson, type JsonField } from "../json-parts";

/**
 * What a roof uplift set stores: the wind uplift the engineer states on each
 * framed roof, the dead load they allow against it, the walls' own weight,
 * and which truss roofs bring the supplier's uplift. In place of a pressure
 * they can state the site and a pressure coefficient from its licensed
 * figure, and ASCE 7's pressure is worked out from them (wind-pressure.ts).
 *
 * A second value holds what is checked with the uplift: the lateral system it
 * acts with, the members it bends the wrong way, and the footings. A third
 * holds the details: sheathing that carries uplift with shear, sole plates,
 * seats under straps and washers, the footings' own strength and the joints
 * between them. The forces down the load path are worked out on every read
 * and never stored.
 */

export const ROOF_UPLIFT_CLASS = "struct.roof_uplift";
export const ROOF_UPLIFT_CATEGORY = "roof_uplift";

const id = z.string().trim().min(1).max(200);
const source = z.string().trim().min(3).max(200);
const name = z.string().trim().min(1).max(40);
const psf = z.number().finite().nonnegative().max(500);

const settings = z.strictObject({
  gravityTransfer: id,
  /** asd: 0.6W less 0.6D. strength: 1.0W less 0.9D. ASCE 7-16 and 7-22, 2.4.1 and 2.3.1. */
  basis: z.enum(["asd", "strength"]),
  /** Each wind case on its own: net uplift pressure, strength level, on the roof's horizontal projection. */
  cases: z.array(z.strictObject({
    name,
    /** `roofs` may be empty where trusses bring the only uplift: the case then names their wind and its method. How its pressures are found. directional or envelope: the main wind system's, which act with the shear walls' forces. components: on one member and what holds it, never added to them. */
    method: z.enum(["directional", "envelope", "components"]).optional(),
    /** The lateral system's axis this wind blows along, and which way, as that system states its force; no `sense`: either way. */
    direction: z.enum(["x", "y"]).optional(), sense: z.enum(["stated", "reversed"]).optional(),
    roofs: z.array(z.strictObject({
      framing: id, source,
      /** The pressure as stated, or the coefficient it is worked out from: one of them. */
      psf: psf.optional(),
      /** The external coefficient with G in it (GCp, GCpf or G times Cp) from its figure, negative for suction. `internal` false: an overhang's, which has both faces in it. */
      coefficient: z.strictObject({ value: z.number().finite().min(-10).max(0), zone: z.string().trim().min(1).max(60), internal: z.literal(false).optional() }).optional(),
      /** Only these members (a corner or edge zone); a later entry goes over an earlier one. */
      members: z.array(z.string().trim().min(1).max(80)).min(1).max(60).optional(),
    }).refine((r) => (r.psf === undefined) !== (r.coefficient === undefined), "states a pressure (psf) or a coefficient: one of them")).max(20),
  })).max(6).default([]).refine((l) => new Set(l.map((c) => c.name)).size === l.length, "names a case twice"),
  /** Dead load that is surely there, by framing set. It is not the gravity design's dead load, which is rounded up. */
  resistingDead: z.array(z.strictObject({ framing: id, psf, source })).max(20).default([]).refine((l) => new Set(l.map((d) => d.framing)).size === l.length, "names a framing set twice"),
  /** A wall's own weight for each foot of its solid length. Openings count for nothing. */
  wallWeight: z.array(z.strictObject({ wall: id, plf: z.number().finite().nonnegative().max(5000), source })).max(40).default([]).refine((l) => new Set(l.map((w) => w.wall)).size === l.length, "names a wall twice"),
  /** Roofs of trusses: the net uplift each truss's own drawing states at its bearings, and the basis the supplier gives it on. */
  trusses: z.strictObject({ framing: z.array(id).min(1).max(20), basis: z.enum(["asd", "strength"]), /** The wind their uplift was worked out for. */ method: z.enum(["directional", "envelope", "components"]).optional(), source }).optional(),
}).refine((s) => s.cases.length > 0 || s.trusses !== undefined, "states no wind case and no trusses");

const positive = z.number().finite().positive();
const psi = positive.max(5_000_000);
const factor = positive.max(3);
/** What the pressures are worked out from. V, the risk category's own wind speed, is read from its map or tool by the engineer. */
/** What says whether ASCE 7-22 Chapter 32 applies: the site against Figure 32.1-1, and the tornado speed for the building's risk category and effective plan area. */
const tornado = z.strictObject({ prone: z.boolean(), speedMph: z.number().finite().min(0).max(400).optional(), source });
export type TornadoSite = z.output<typeof tornado>;
const site = z.strictObject({
  speedMph: z.number().finite().min(50).max(300), riskCategory: z.enum(["I", "II", "III", "IV"]), exposure: z.enum(["B", "C", "D"]),
  meanRoofHeightFt: positive.max(1000), leastWidthFt: positive.max(5000), enclosure: z.enum(["enclosed", "partially_enclosed", "partially_open", "open"]),
  /** 1 where 26.8 doesn't apply. */
  kzt: z.number().finite().min(1).max(5), elevationFt: z.number().finite().min(-1500).max(15_000).optional(), tornado: tornado.optional(), source,
});
const section = z.strictObject({ /** One ply, dressed. */ thicknessIn: positive.max(24), depthIn: positive.max(60), plies: z.number().int().min(1).max(8).default(1) });
/** Which members a check is for. */
const checkedOn = z.union([
  // members: keys, as in "R1-f0", or "RB1" for every piece of it. role: only that kind, as the framing names it ("rafter", "ridge_beam", "header").
  z.strictObject({ framing: id, members: z.union([z.literal("all"), z.array(z.string().trim().min(1).max(80)).min(1).max(60)]), role: z.string().trim().min(1).max(40).optional() }),
  z.strictObject({ framing: id, posts: z.union([z.literal("all"), z.array(z.string().trim().min(1).max(80)).min(1).max(20)]) }),
  z.strictObject({ walls: z.array(id).min(1).max(20), /** chords: the posts at the ends of its shear walls, pulled by the hold-downs. */ part: z.enum(["headers", "studs", "jambs", "top_plate", "chords"]) }),
]);
const memberCheck = z.strictObject({
  id: z.string().trim().min(1).max(24), on: checkedOn,
  /** Needed for headers, studs, jambs, plates and posts. A framing member's own size is read when it is sawn. */
  section: section.optional(),
  /** Reference design values, psi, for each check wanted, all from `source`. */
  fb: psi.optional(), fv: psi.optional(), ft: psi.optional(), e: psi.optional(), emin: psi.optional(),
  /** Load duration for wind, NDS Table 2.3.2; the size factors on Fb and Ft; repetitive use; flat use; every other factor as one number. */
  cd: z.number().finite().min(0.9).max(1.6), cf: factor.optional(), cft: factor.optional(), cr: factor.optional(), cfu: factor.optional(), other: factor.optional(),
  /** How far apart the bottom edge is held, ft; 0 along its whole length. Sheathing on top does not hold it. */
  bottomBraceFt: z.number().finite().nonnegative().max(200).optional(),
  /** 240 means L/240, up. */
  deflection: z.number().finite().min(60).max(2000).optional(),
  /** What the fasteners between plies carry at one end, lb, at this load duration. */
  pliesLb: positive.optional(),
  /** Studs and plates. */
  studSpacingIn: positive.max(48).optional(), holeIn: z.number().finite().nonnegative().max(12).optional(),
  /** Wind on the wall's face with the uplift, strength level, for its studs' bending. */
  facePsf: z.number().finite().nonnegative().max(500).optional(),
  /** Left out: sawn. A glued laminated beam or an I-joist is not the same upside down, and a composite one takes its maker's volume factor. */
  family: z.enum(["sawn", "scl", "glulam", "i_joist"]).optional(),
  /** The volume factor, NDS 5.3.6 or the maker's (8.3.6), for this size and span. */
  cv: factor.optional(),
  /** Glued laminated: Fb with the top edge in tension (Fbx-), which is what uplift does to it. */
  fbNeg: psi.optional(),
  /** An I-joist upside down, as its maker rates it: moment and shear with the bottom flange in compression, the hold-down force at its end, and how far apart that flange may be held. Each at the load duration `cd`. */
  reversed: z.strictObject({ momentLbFt: positive, shearLb: positive, reactionLb: positive, unbracedFt: positive.max(100), webStiffeners: z.enum(["fitted", "not_required"]), eiLbIn2: positive.optional(), source }).optional(),
  source,
});
const checks = z.strictObject({
  site: site.optional(),
  /** The shear walls' overturning in the same wind. Each pair is an uplift case with the lateral system's wind in one direction. */
  lateral: z.strictObject({
    system: id,
    /** Left out, they follow from the direction each main-system case states. */
    pairs: z.array(z.strictObject({ case: name, direction: z.enum(["x", "y"]), /** Which way that wind blows, as the lateral system states its force; left out, both are worked out. */ sense: z.enum(["stated", "reversed"]).optional() })).min(1).max(24).optional(),
    /** hold_downs: a segment's panels gather its studs' uplift and the hold-downs take it. ties: straps take each stud line's own uplift straight down, and the hold-downs the overturning. */
    upliftBy: z.enum(["hold_downs", "ties"]), source,
  }).optional(),
  members: z.array(memberCheck).max(24).optional().refine((l) => !l || new Set(l.map((m) => m.id)).size === l.length, "names a member check twice"),
  /** What holds a footing down and still: its own weight and the soil over it, and the soil under it. */
  footings: z.strictObject({
    concretePcf: positive.max(200), soilPcf: positive.max(200).optional(), soilDepthFt: z.number().finite().nonnegative().max(50).optional(),
    allowablePsf: positive.max(100_000).optional(), friction: positive.max(2).optional(), /** The factor sliding must reach. 1 where the 0.6 on dead load is the margin. */ slidingFactor: z.number().finite().min(1).max(10).optional(), source,
  }).optional(),
});

/* ---------- details ---------- */
const walls = z.array(id).min(1).max(20);
const perFoot = positive.max(20_000);
/** A wood structural panel wall that carries uplift and shear at once, by SDPWS 2021 4.4.1. */
const sheathing = z.strictObject({
  walls, panel: z.enum(["osb", "plywood"]), /** Plywood of species other than those the table's values are for. */ otherSpecies: z.literal(true).optional(),
  thicknessIn: positive.max(1.5), /** Specific gravity of the plates and studs. */ g: z.strictObject({ value: z.number().finite().min(0.3).max(0.8), source }),
  /** Nominal uplift from Table 4.4.1 for this panel and nailing. */
  nominal: z.strictObject({ plf: perFoot, source }).optional(),
  /** Or what it is made of: the nails a foot at the plate, less those the shear needs, by one nail's NDS value at CD. */
  nails: z.strictObject({ plateFt: positive.max(24), shearFt: positive.max(24), zLb: positive.max(1000), cd: positive.max(1.6), source }).optional(),
  /** The nails at the top and bottom edges: rows, spacing in each row, and a row's distance from the panel's edge. */
  rows: z.union([z.literal(1), z.literal(2)]), rowSpacingIn: positive.max(12), edgeIn: positive.max(4),
  /** Horizontal panel joints within the story: none, over blocking whose nailing carries this nominal uplift, or by tension splice plates like the bottom's. */
  joints: z.union([z.literal("none"), z.literal("splice_plates"), z.strictObject({ blockedPlf: perFoot, source })]),
  /** The top edge is nailed to the upper top plate, and the ties from above are on this side of the wall. */
  top: z.strictObject({ upperPlate: z.boolean(), sameSide: z.boolean() }),
  base: z.union([
    /** Anchor bolts, the ones `solePlates` states: the most Table 4.4.1.6 lets them be apart, and the ends of each plate length. */
    z.strictObject({ to: z.literal("foundation"), maxSpacingIn: positive.max(96), endMinIn: positive.max(96), endMaxIn: positive.max(96), source }),
    /** Both stories' panels nailed to one member between them (4.4.1.7). */
    z.strictObject({ to: z.literal("common_member"), rows: z.union([z.literal(1), z.literal(2)]), spacingIn: positive.max(12) }),
    z.strictObject({ to: z.literal("connectors") }),
  ]),
  source,
}).refine((s) => (s.nominal === undefined) !== (s.nails === undefined), "states the nominal uplift or the nails it is made of: one of them");
/** What keeps a bottom plate from bending across its grain. */
const solePlate = z.strictObject({
  walls,
  /** past_plate: straps go from the studs to what is below, and the plate has none of it. through_plate: the plate is pulled up and its bolts hold it. */
  load: z.enum(["past_plate", "through_plate"]),
  washer: z.strictObject({ thicknessIn: positive.max(2), widthIn: positive.max(12), lengthIn: positive.max(12), /** From its edge to the plate's edge on the sheathed side. */ edgeIn: z.number().finite().nonnegative().max(12), slot: z.strictObject({ overIn: z.number().finite().nonnegative().max(2), lengthIn: positive.max(6), cutWasher: z.boolean() }).optional() }).optional(),
  bolt: z.strictObject({ diaIn: positive.max(2), spacingIn: positive.max(120), /** What one bolt and its anchorage in the concrete hold, pulled up, at this set's level. */ upLb: positive, basis: z.enum(["asd", "strength"]), source }).optional(),
  /** Bearing of the washers on the plate. */
  fcPerp: z.strictObject({ psi, /** Wet service and temperature, as one number. */ factor: factor.optional(), source }).optional(),
  source,
});
/** Wood squeezed by the strap or washer that holds it down. */
const seat = z.strictObject({
  id: z.string().trim().min(1).max(24),
  on: z.union([
    z.strictObject({ framing: id, members: z.union([z.literal("all"), z.array(z.string().trim().min(1).max(80)).min(1).max(60)]) }),
    z.strictObject({ framing: id, posts: z.enum(["top", "base"]) }),
    z.strictObject({ walls, end: z.enum(["top", "base"]), jambs: z.boolean().optional() }),
  ]),
  kind: z.enum(["washer", "strap", "plate"]),
  /** Along the grain, and across it. A round washer: its diameter as both, and `round`. */
  lengthIn: positive.max(24), widthIn: positive.max(24), round: z.literal(true).optional(), holeIn: z.number().finite().nonnegative().max(4).optional(),
  /** From the seat to the member's end, along the grain. */
  endIn: z.number().finite().nonnegative().max(1000), seats: z.number().int().min(1).max(8).default(1),
  fcPerp: psi, factor: factor.optional(), source,
});
/** What a footing's own section can take, a foot of its width, at this set's level. */
const strength = z.strictObject({ footings: z.array(id).min(1).max(40), hogLbFt: positive, sagLbFt: positive, shearLb: positive, basis: z.enum(["asd", "strength"]), source });
/** Two footings made one by steel through the joint between them, and what that joint carries whichever way it is bent, at this set's level. */
const joint = z.strictObject({ a: id, b: id, momentLbFt: positive, shearLb: positive, basis: z.enum(["asd", "strength"]), source }).refine((j) => j.a !== j.b, "joins a footing to itself");
const once = (l: readonly { readonly walls: readonly string[] }[] | undefined) => { const all = (l ?? []).flatMap((x) => x.walls); return new Set(all).size === all.length; };
const details = z.strictObject({
  sheathing: z.array(sheathing).max(8).optional().refine(once, "names a wall twice"),
  solePlates: z.array(solePlate).max(8).optional().refine(once, "names a wall twice"),
  bearing: z.array(seat).max(12).optional().refine((l) => !l || new Set(l.map((b) => b.id)).size === l.length, "names a seat twice"),
  footingStrength: z.array(strength).max(8).optional().refine((l) => once(l?.map((x) => ({ walls: x.footings }))), "names a footing twice"),
  footingJoints: z.array(joint).max(20).optional(),
});
export type UpliftDetails = z.output<typeof details>;
export type SheathingUplift = z.output<typeof sheathing>;
export type SolePlate = z.output<typeof solePlate>;
export type UpliftSeat = z.output<typeof seat>;
export type FootingJoint = z.output<typeof joint>;
export type UpliftChecks = z.output<typeof checks>;
export type UpliftMemberCheck = z.output<typeof memberCheck>;
export type RoofUpliftSettings = z.output<typeof settings> & UpliftChecks & UpliftDetails;
export type RoofUpliftInput = z.input<typeof settings> & z.input<typeof checks> & z.input<typeof details>;

const FIELD: JsonField<RoofUpliftSettings> = {
  key: "struct.roof_uplift", max: 6400, label: "Roof uplift", property: "RoofUplift", schema: settings,
  description: "JSON: { gravityTransfer, basis (asd | strength), cases: [{ name, method? (directional | envelope | components), direction? (x | y), sense?, roofs: [{ framing, members?, psf or coefficient: { value, zone, internal? }, source }] }], resistingDead?, wallWeight?, trusses? }. Every pressure or coefficient and every weight is typed by the engineer with its source.",
};
const CHECKS: JsonField<UpliftChecks> = {
  key: "struct.roof_uplift_checks", max: 8000, label: "Checked with the uplift", property: "RoofUpliftChecks", schema: checks,
  description: "JSON: { site?: wind speed, risk category, exposure, height, least width, enclosure, kzt, elevationFt?, tornado?: { prone, speedMph?, source }, source; lateral?: { system, pairs?: [{ case, direction, sense? }], upliftBy (hold_downs | ties), source }; members?: member checks with stated design values; footings?: weights and soil values with their source }.",
};
const DETAILS: JsonField<UpliftDetails> = {
  key: "struct.roof_uplift_details", max: 8000, label: "Uplift details", property: "RoofUpliftDetails", schema: details,
  description: "JSON: { sheathing?: walls whose panels carry uplift with shear (SDPWS 4.4), solePlates?: what keeps bottom plates from bending across the grain, bearing?: seats of straps and washers, footingStrength?, footingJoints? }. Every nominal value, bolt and section strength is typed with its source.",
};
export const roofUpliftParameters = (): PackParameterSet["parameters"] => jsonParameters([FIELD, CHECKS, DETAILS], { classId: ROOF_UPLIFT_CLASS, group: "Roof uplift", pset: "MutinyBIM_RoofUplift" });

export const isRoofUplift = (el: BimElement | undefined): boolean => el?.kind === "component" && el.classId === ROOF_UPLIFT_CLASS;
export const roofUpliftSets = (elements: Readonly<Record<string, BimElement>>): BimElement[] => elementsOfKind(elements, "component").filter(isRoofUplift).sort((a, b) => a.id.localeCompare(b.id));

const memo = new WeakMap<BimElement, { settings: RoofUpliftSettings | null; problems: readonly string[] }>();
export function readRoofUpliftSettings(el: BimElement): { readonly settings: RoofUpliftSettings | null; readonly problems: readonly string[] } {
  const hit = memo.get(el);
  if (hit) return hit;
  const problems: string[] = [];
  const path = readJson(el, FIELD, problems), with_ = readJson(el, CHECKS, problems), more = readJson(el, DETAILS, problems);
  const out = { settings: path ? { ...path, ...with_, ...more } : null, problems };
  memo.set(el, out);
  return out;
}

export function roofUpliftValues(input: RoofUpliftInput): { readonly values: Record<string, string | null> } | { readonly refused: string } {
  const { site: s, lateral, members, footings, sheathing: panels, solePlates, bearing, footingStrength, footingJoints, ...path } = input;
  const said = { ...(s ? { site: s } : {}), ...(lateral ? { lateral } : {}), ...(members?.length ? { members } : {}), ...(footings ? { footings } : {}) };
  const more = { ...(panels?.length ? { sheathing: panels } : {}), ...(solePlates?.length ? { solePlates } : {}), ...(bearing?.length ? { bearing } : {}), ...(footingStrength?.length ? { footingStrength } : {}), ...(footingJoints?.length ? { footingJoints } : {}) };
  const words = (e: z.ZodError) => ({ refused: e.issues.slice(0, 2).map((i) => `${i.path.join(".") || "value"} ${i.message}`).join("; ") });
  const r = settings.safeParse(path);
  if (!r.success) return words(r.error);
  const values: Record<string, string | null> = {};
  let refused = writeJson(FIELD, r.data, values);
  const put = <T>(f: JsonField<T>, v: object): { readonly refused: string } | null => {
    // Nothing said: its fields are cleared.
    if (!Object.keys(v).length) { for (const k of partKeys(f)) values[k] = null; return null; }
    const read = f.schema.safeParse(v);
    if (!read.success) return words(read.error);
    refused ??= writeJson(f, read.data, values);
    return null;
  };
  const bad = put(CHECKS, said) ?? put(DETAILS, more);
  if (bad) return bad;
  return refused ? { refused } : { values };
}
