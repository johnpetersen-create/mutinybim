// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { bearingAreaFactor } from "./stud-design";

/**
 * A wood sole or sill plate held down by bolts: what the standards ask so that
 * it isn't bent across its grain, and how it bears. Arithmetic only, no model.
 *
 * The NDS gives no design value for tension across the grain (NDS 2018 3.8.2),
 * so nothing here works out a strength for that bending. It says whether the
 * detailing that avoids it is met: plate washers near the sheathed edge
 * (SDPWS 2021 4.3.6.4.3), or the bolt spacing, washers and panels of wall
 * sheathing that carries wind uplift (4.4.1). Anything else is not resolved.
 */

const pos = z.number().finite().positive();
const words = z.string().trim().min(3).max(200);

/** SDPWS 2021 4.3.6.4.3, the same washer as IRC 2021 R602.11.1. */
export const PLATE_WASHER = { sideIn: 3, thicknessIn: 0.229, holeOverIn: 3 / 16, slotIn: 1.75, edgeIn: 0.5, abovePlf: 400 } as const;
/** SDPWS 2021 4.3.6.4.3, exception: cut washers in place of plate washers. */
export const CUT_WASHER_LIMITS = { heightToWidth: 2, nominalPlf: 1370 } as const;

/** `widthIn` is across the plate and `lengthIn` along it. */
export interface PlateWasher { readonly widthIn: number; readonly lengthIn: number; readonly thicknessIn: number; readonly holeIn: number; readonly slotIn?: number | undefined; readonly cutWasher?: boolean | undefined }
/** What is wrong with a plate washer's size, hole or slot, or null. */
export function plateWasherFault(w: PlateWasher | undefined, diameterIn: number): string | null {
  if (!w) return "no plate washer is stated";
  if (Math.min(w.widthIn, w.lengthIn) < PLATE_WASHER.sideIn - 1e-6 || w.thicknessIn < PLATE_WASHER.thicknessIn - 1e-6) return "the washer stated is smaller";
  if (w.holeIn > diameterIn + PLATE_WASHER.holeOverIn + 1e-6) return "its hole is more than 3/16 in over the bolt";
  if (w.slotIn !== undefined && w.slotIn > PLATE_WASHER.slotIn + 1e-6) return "its slot is longer than 1-3/4 in";
  if (w.slotIn !== undefined && !w.cutWasher) return "a slotted washer needs a cut washer under the nut";
  return null;
}

export interface SolePlateItem {
  readonly key: string; readonly label: string; readonly status: "met" | "over" | "not_checked"; readonly demand: number; readonly capacity: number | null; readonly unit: "lb" | "in" | "1";
  readonly ratio: number | null; readonly clause: string; readonly why: string;
}
const f2 = (v: number) => v.toFixed(2);
/** Room for the last digit of a typed fraction. */
const TOL = 1e-6;

/** Every way the plate can be kept from bending across its grain. Each is a detail the standard gives, never a strength. */
export const plateRouteSchema = z.union([
  /** A wood structural panel shear wall, SDPWS 4.3. */
  z.strictObject({
    by: z.literal("shear_wall"),
    /** Nominal unit shear capacity of the sheathing on each face that has any, lb/ft, as the engineer reads it from the standard. */
    nominalPlf: z.array(pos.max(10_000)).min(1).max(2), source: words,
    /**
     * What lifts the plate: the wall's own shear, as between the ends of a perforated wall (4.3.6.4.2.1), or wind
     * on the roof. Plate washers answer the first. The second is 4.4's, or a strap's.
     */
    upliftFrom: z.enum(["shear", "roof_wind"]).optional(),
    /** Cut washers in place of plate washers, with what the exception asks to be shown. */
    cutWashers: z.strictObject({
      /** Segmented by 4.3.2.1, with its ends anchored for uplift worked out without any dead load. */
      endsAnchoredWithoutDeadLoad: z.boolean(), segmented: z.boolean(), heightToWidth: pos.max(10), source: words,
    }).optional(),
  }),
  /** Wall sheathing that carries wind uplift and shear at once, SDPWS 4.4.1. Its spacing is the engineer's reading of the standard's table. */
  z.strictObject({ by: z.literal("sheathing_uplift"), boltSpacingIn: pos.max(96), panelIn: pos.max(2), windOnly: z.boolean(), source: words }),
]);
export type PlateRoute = z.output<typeof plateRouteSchema>;

export interface SolePlateBolt {
  readonly diameterIn: number; readonly washer: PlateWasher | undefined;
  /** Bolt center to the plate's edge on each face, inches. With one sheathed face, the sheathed one first. */
  readonly toEdgesIn: readonly [number, number];
  /** Along the plate, to the next bolt and to the plate's end. Infinity where there is none. */
  readonly spacingIn: number; readonly plateEndIn: number;
  /** Uplift on this bolt from the plate, lb, any load level. */
  readonly upliftLb: number;
}
const CROSS = "Wood has no design value for bending across its grain (NDS 2018 3.8.2)";
/**
 * Whether the plate is kept from bending across its grain. Empty when no route
 * is stated and nothing lifts the plate; never "met" without a route.
 */
export function solePlateDetailing(b: SolePlateBolt, route: PlateRoute | undefined): readonly SolePlateItem[] {
  const label = "Plate bending across its grain";
  const item = (status: SolePlateItem["status"], clause: string, why: string): SolePlateItem => ({ key: "plate_bending", label, status, demand: b.upliftLb, capacity: null, unit: "lb", ratio: null, clause, why });
  if (!route) return b.upliftLb > 0 ? [item("not_checked", "SDPWS 2021 4.3.6.4", `Not resolved. ${CROSS}, and uplift that reaches the plate through sheathing on one face bends it so. Carry the uplift by a hold-down or strap, or state how the plate is detailed.`)] : [];
  const w = b.washer, out: SolePlateItem[] = [];
  const gaps = (faces: number) => b.toEdgesIn.slice(0, faces).map((e) => e - (w ? w.widthIn / 2 : 0));
  const dimension = (key: string, name: string, most: number, there: number, clause: string, why: string) => { out.push({ key, label: name, status: there <= most + TOL ? "met" : "over", demand: there, capacity: most, unit: "in", ratio: null, clause, why }); };
  if (route.by === "shear_wall") {
    const clause = "SDPWS 2021 4.3.6.4.3", x = route.cutWashers;
    if (x) {
      const total = route.nominalPlf.reduce((n, v) => n + v, 0);
      const wrong = [
        ...(b.upliftLb > 0 ? ["the bolts carry uplift, and it is for bolts in shear alone"] : []),
        ...(x.segmented ? [] : ["the wall isn't designed as segments (4.3.2.1)"]),
        ...(x.endsAnchoredWithoutDeadLoad ? [] : ["its ends aren't anchored for uplift found without dead load"]),
        ...(x.heightToWidth > CUT_WASHER_LIMITS.heightToWidth + TOL ? [`its height is ${f2(x.heightToWidth)} times its width, over 2`] : []),
        ...(total > CUT_WASHER_LIMITS.nominalPlf + TOL ? [`its nominal unit shear is ${Math.round(total)} lb/ft, over 1,370`] : []),
      ];
      return [item(wrong.length ? "over" : "met", `${clause}, exception`, wrong.length ? `Cut washers are asked for and the exception doesn't hold: ${wrong.join("; ")}.` : `The exception for cut washers holds (${x.source}). No strength is claimed for the plate across its grain.`)];
    }
    const fault = plateWasherFault(w, b.diameterIn), near = route.nominalPlf.map((v) => v > PLATE_WASHER.abovePlf);
    let ok = !fault;
    gaps(route.nominalPlf.length).forEach((gap, k) => {
      if (!near[k] || !w) return;
      dimension("washer_edge", "Washer to the plate's sheathed edge", PLATE_WASHER.edgeIn, Math.max(0, gap), clause, `Sheathing on this face has a nominal unit shear of ${Math.round(route.nominalPlf[k] ?? 0)} lb/ft, over 400, so its washer edge must be within 1/2 in.`);
      if (gap > PLATE_WASHER.edgeIn + TOL) ok = false;
    });
    if (ok && b.upliftLb > 0 && route.upliftFrom !== "shear") {
      out.push(item("not_checked", route.upliftFrom ? "SDPWS 2021 4.4.1" : clause, route.upliftFrom
        ? `Not resolved. Plate washers by 4.3.6.4.3 are for the wall's own shear, not wind uplift from the roof. Detail the sheathing for uplift by 4.4.1, or carry it by a strap. ${CROSS}.`
        : `Not resolved. The bolts carry uplift: state upliftFrom, the wall's own shear or wind on the roof. ${CROSS}.`));
      return out;
    }
    out.push(item(ok ? "met" : "over", clause, ok ? `Plate washers of the size asked for${near.some(Boolean) ? ", within 1/2 in of the sheathed edge" : ""} (${route.source}). No strength is claimed for the plate across its grain.` : `Not resolved: ${fault ?? "the washer stops short of the sheathed edge"}. ${CROSS}.`));
    return out;
  }
  const clause = "SDPWS 2021 4.4.1", wrong: string[] = [];
  if (!route.windOnly) wrong.push("it is for wind alone");
  if (route.panelIn < 7 / 16 - TOL) wrong.push("the panels are under 7/16 in");
  const fault = plateWasherFault(w, b.diameterIn);
  if (fault) wrong.push(fault);
  if (w) { const gap = Math.max(0, gaps(1)[0] ?? 0); dimension("washer_edge", "Washer to the plate's sheathed edge", PLATE_WASHER.edgeIn, gap, `${clause}.6`, "At every bolt."); if (gap > PLATE_WASHER.edgeIn + TOL) wrong.push("the washer stops more than 1/2 in short of the sheathed edge"); }
  if (Number.isFinite(b.spacingIn)) { dimension("uplift_spacing", "Bolt spacing for uplift through sheathing", route.boltSpacingIn, b.spacingIn, `${clause}.6`, `${f2(route.boltSpacingIn)} in is the engineer's reading (${route.source}).`); if (b.spacingIn > route.boltSpacingIn + TOL) wrong.push("the bolts are further apart than stated"); }
  const least = 7 * b.diameterIn, most = Math.min(route.boltSpacingIn / 2, 12);
  // Only a bolt with no other between it and the plate's end is held to the end distance; the caller gives that bolt its real one.
  if (Number.isFinite(b.plateEndIn) && (b.plateEndIn < least - TOL || b.plateEndIn > most + TOL)) wrong.push(`the end bolt is ${f2(b.plateEndIn)} in from the plate's end, not ${f2(least)} to ${f2(most)}`);
  out.push(item(wrong.length ? "over" : "met", clause, wrong.length ? `Not resolved: ${wrong.join("; ")}. ${CROSS}.` : `Uplift through the sheathing, detailed as the standard asks (${route.source}). No strength is claimed for the plate across its grain.`));
  return out;
}

export interface PerpBearing {
  /** Along the grain, and across it. A round washer's length along the grain is its diameter (3.10.4). */
  readonly alongIn: number; readonly acrossIn: number; readonly round?: boolean; readonly holeAreaIn2?: number;
  /** From the bearing's edge to the member's end, along the grain. */
  readonly toMemberEndIn: number;
  readonly fcPerpPsi: number; readonly cm: number; readonly ct: number;
}
/** Allowable load across the grain, NDS 2018 3.10.2: no load duration factor applies to it (2.3.2). */
export function perpBearingLb(b: PerpBearing): { readonly lb: number; readonly areaIn2: number; readonly cb: number } {
  const areaIn2 = Math.max(0, (b.round ? (Math.PI / 4) * b.alongIn * b.acrossIn : b.alongIn * b.acrossIn) - (b.holeAreaIn2 ?? 0));
  // 3.10.4: only where the bearing stops 3 in or more from the member's end.
  const cb = bearingAreaFactor(b.alongIn, b.toMemberEndIn >= 3 - TOL);
  return { lb: areaIn2 * b.fcPerpPsi * b.cm * b.ct * cb, areaIn2, cb };
}
/** The hole or slot a washer leaves out of its bearing. A slot is counted square-ended. */
export const washerOpeningIn2 = (w: Pick<PlateWasher, "holeIn" | "slotIn">): number => (w.slotIn !== undefined && w.slotIn > w.holeIn ? w.slotIn * w.holeIn : (Math.PI / 4) * w.holeIn ** 2);

export interface PlateBearing {
  readonly plateWidthIn: number; readonly plateEndIn: number; readonly washer: PlateWasher | undefined;
  readonly fcPerpPsi: number; readonly cm: number; readonly ct: number; readonly source: string;
  /** Service loads that reverse: lifting on the washer, and pressing down through a post or stud on the plate. */
  readonly upliftLb: number; readonly downLb?: number; readonly post?: { readonly alongIn: number; readonly acrossIn: number; readonly toPlateEndIn: number };
}
/** Bearing across the plate's grain both ways: its washer in uplift, its post in compression. */
export function plateBearing(p: PlateBearing): readonly SolePlateItem[] {
  const out: SolePlateItem[] = [], n0 = (v: number) => Math.round(v).toLocaleString("en-US");
  const say = (key: string, label: string, load: number, b: PerpBearing) => {
    const r = perpBearingLb(b);
    if (r.areaIn2 <= 0) { out.push({ key, label, status: "not_checked", demand: load, capacity: null, unit: "lb", ratio: null, clause: "NDS 2018 3.10.2", why: "Nothing is left to bear on after its hole." }); return; }
    const ratio = load / r.lb;
    out.push({ key, label, status: ratio <= 1 + 1e-9 ? "met" : "over", demand: load, capacity: r.lb, unit: "lb", ratio, clause: "NDS 2018 3.10.2", why: `${f2(r.areaIn2)} in2 at ${n0(p.fcPerpPsi)} psi (${p.source})${r.cb > 1 ? `, times ${r.cb.toFixed(3)} for a short bearing (3.10.4)` : ""}.` });
  };
  if (p.upliftLb > 0) {
    const w = p.washer;
    if (!w) out.push({ key: "washer_bearing", label: "Washer bearing on the plate", status: "not_checked", demand: p.upliftLb, capacity: null, unit: "lb", ratio: null, clause: "NDS 2018 3.10.2", why: "State the washer: its size and hole." });
    else say("washer_bearing", "Washer bearing on the plate", p.upliftLb, { alongIn: w.lengthIn, acrossIn: Math.min(w.widthIn, p.plateWidthIn), holeAreaIn2: washerOpeningIn2(w), toMemberEndIn: p.plateEndIn - w.lengthIn / 2, fcPerpPsi: p.fcPerpPsi, cm: p.cm, ct: p.ct });
  }
  if ((p.downLb ?? 0) > 0) {
    if (!p.post) out.push({ key: "post_bearing", label: "Post bearing on the plate", status: "not_checked", demand: p.downLb ?? 0, capacity: null, unit: "lb", ratio: null, clause: "NDS 2018 3.10.2", why: "State the post's size." });
    else say("post_bearing", "Post bearing on the plate", p.downLb ?? 0, { alongIn: p.post.alongIn, acrossIn: Math.min(p.post.acrossIn, p.plateWidthIn), toMemberEndIn: p.post.toPlateEndIn, fcPerpPsi: p.fcPerpPsi, cm: p.cm, ct: p.ct });
  }
  return out;
}
