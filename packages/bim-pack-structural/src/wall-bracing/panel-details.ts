// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { FramedBeside, PanelCheck, PanelConstruction, PanelMethod } from "./panel-construction";
import type { AlternatePanelBasis, WallBracingBasis } from "./wall-bracing-settings";

/**
 * The rest of what the figures of IRC 2021 R602.10.6 turn on: the studs and
 * header beside the opening (R602.7), where the strap goes, how a hold-down's
 * force reaches the ground, the anchor bolts (R403.1.6) and what the panel
 * stands on. One row for each item. Read from the model where it has the item,
 * else from what is stated; a stated item the model contradicts is not met,
 * and one nobody stated is missing. Forces are allowable (ASD). Pure: inches
 * and pounds unless a name says otherwise.
 */
const inches = (max: number) => z.number().finite().positive().max(max);
const pounds = z.number().finite().positive().max(50000);
const source = z.string({ error: "names its source" }).trim().min(3).max(160);
const exposure = z.enum(["B", "C", "D"]);

const anchor = z.union([
  /** Its allowable tension from a calculation, the edge distance and embedment that calculation used, and those detailed. */
  z.strictObject({ allowableLb: pounds, calcEdgeIn: inches(120), calcEmbedIn: inches(120), edgeIn: inches(120), embedIn: inches(120), source }),
  /** Read from a connection of a wood connector set in the model, and the anchorage recorded there. */
  z.strictObject({ connectors: z.string().trim().min(1).max(200), connection: z.string().trim().min(1).max(40) }),
]);
export type PanelAnchor = z.infer<typeof anchor>;

export const panelDetailsSchema = z.strictObject({
  /** The header and the studs under it as read from Table R602.7(1) and Table R602.7.5, or designed: what they were read for. */
  header: z.strictObject({
    by: z.enum(["table", "design"]), widthIn: inches(12), depthIn: inches(40), spanFt: z.number().finite().positive().max(30),
    jacks: z.number().int().min(1).max(8), kings: z.number().int().min(1).max(8), mph: z.number().finite().min(80).max(250), exposure, source,
  }).optional(),
  /** Each side of the opening, and what the header sits on. */
  studs: z.strictObject({ jacks: z.number().int().min(0).max(8), kings: z.number().int().min(0).max(8), bearing: z.enum(["jacks", "framing_anchor"]) }).optional(),
  strap: z.strictObject({
    face: z.enum(["opposite_sheathing", "same_as_sheathing"]), joins: z.enum(["header_to_jack", "other"]), eachSideOfOpening: z.boolean(),
    onHeaderIn: inches(60), onJackIn: inches(120),
    /** The least lengths its maker asks for at the capacity stated. */
    least: z.strictObject({ onHeaderIn: inches(60), onJackIn: inches(120), source }),
  }).optional(),
  holdDowns: z.strictObject({
    at: z.enum(["both_ends", "one_end"]), on: z.enum(["end_posts", "other_studs"]), device: z.enum(["embedded_strap", "bolted"]),
    /** The least thickness of post its capacity was read for. */
    leastPostIn: inches(12), anchor: anchor.optional(),
    /** A single PFH portal: the anchor of the smaller hold-down at its far post. */
    farAnchor: anchor.optional(),
  }).optional(),
  bolts: z.strictObject({ embedIn: inches(60), inPlate: z.enum(["middle_third", "outside_middle_third"]) }).optional(),
  support: z.strictObject({
    on: z.enum(["foundation", "raised_floor"]),
    /** Straight down onto it, or out past it, or back from it. */
    offset: z.enum(["none", "cantilever", "setback"]),
    /** Method CS-PF over a raised wood floor: sheathing lapped over the band joist, or framing anchors. */
    floor: z.strictObject({ lapIn: inches(24).optional(), lapNailIn: inches(24).optional(), anchors: z.strictObject({ count: z.number().int().min(1).max(12), eachWayLb: pounds, source }).optional(), solePlateNailed: z.boolean() }).optional(),
  }).optional(),
});
export type PanelDetails = z.infer<typeof panelDetailsSchema>;

/** An anchor's allowable strength, or why it isn't known. */
export interface AnchorRead { readonly lb: number | null; readonly text: string; readonly from: "model" | "stated" | null; readonly geometry: { readonly calcEdgeIn: number; readonly calcEmbedIn: number; readonly edgeIn: number; readonly embedIn: number } | null }
/** The footings drawn under a panel and the opening beside it. Bars are the least number read from their types; null where none is typed. */
export interface FootingUnder { readonly ids: readonly string[]; readonly widthIn: number; readonly depthIn: number | null; readonly topBar: number | null; readonly bottomBar: number | null; readonly underPanel: boolean; readonly underOpening: boolean; /** From the wall's centerline to the nearest side. */ readonly edgeIn: number }

export interface DetailsInput {
  readonly method: PanelMethod;
  readonly stated: PanelConstruction | undefined;
  readonly alternate: AlternatePanelBasis | undefined;
  readonly framed: FramedBeside | null;
  readonly basis: Pick<WallBracingBasis, "wind">;
  readonly stories: number;
  /** SDC D0 to D2, and townhouses in C (R602.11.1, R403.1.6.1). */
  readonly strict: boolean;
  /** The widest opening beside the panel. */
  readonly openingFt: number | null;
  readonly lengthIn: number;
  /** A leg at each side of the opening, or one. */
  readonly layout: "single" | "double";
  readonly footing: FootingUnder | null;
  /** A stated wall of a lower story under the panel. */
  readonly over: string | null;
  readonly anchor: AnchorRead;
  readonly farAnchor: AnchorRead;
}

/** Figure R602.10.6.2's smaller hold-down, and Figure R602.10.6.4's choices over a floor. */
export const FAR_POST_LB = 1000;
const FLOOR_LAP_IN = 9.25, FLOOR_ANCHORS = 2, FLOOR_ANCHOR_LB = 670;
/** R403.1.6. */
const EMBED_IN = 7, FROM_END_IN = 12, END_DIAMETERS = 7, APART_IN = 72, APART_THREE_STORY_IN = 48;
const PLY_IN = 1.5;
const EPS = 0.01;
const n = (v: number) => String(Math.round(v * 1000) / 1000);
const past = (a: "B" | "C" | "D", b: "B" | "C" | "D") => a < b;

export function panelDetails(i: DetailsInput): readonly PanelCheck[] {
  const { method: m, stated: c, framed, alternate: a } = i;
  const d = c?.details;
  const { mph, exposure: exp } = i.basis.wind;
  const portal = m === "PFH" || m === "PFG" || m === "CS-PF";
  if (!portal && m !== "ABW" && m !== "CS-G") return [];
  const figure = m === "ABW" ? "Figure R602.10.6.1" : m === "PFH" ? "Figure R602.10.6.2" : m === "PFG" ? "Figure R602.10.6.3" : m === "CS-PF" ? "Figure R602.10.6.4" : "Table R602.10.4 note c";
  const out: PanelCheck[] = [];
  const add = (key: string, what: string, need: string, have: string | null, ok: boolean | null, clause: string, from: PanelCheck["from"] = "stated", group: PanelCheck["group"] = "detailing") =>
    void out.push({ group, key, what, need, have, from: have === null ? null : from, status: ok === null || have === null ? "missing" : ok ? "met" : "not_met", clause });

  // The header and the studs under it.
  if (i.openingFt !== null) {
    const h = d?.header;
    const size = framed?.header ?? c?.header ?? null;
    const design = framed?.headerDesign ?? null;
    add("header-size", "header size it was read for", size ? `${n(size.widthIn)} x ${n(size.depthIn)} in` : "the header's", h ? `${n(h.widthIn)} x ${n(h.depthIn)} in, by ${h.by}` : null, h && size ? Math.abs(h.widthIn - size.widthIn) <= EPS && Math.abs(h.depthIn - size.depthIn) <= EPS : null, "Table R602.7(1)");
    add("header-span", "header span it was read for", `${n(i.openingFt)} ft opening`, h ? `${n(h.spanFt)} ft` : null, h ? h.spanFt >= i.openingFt - 0.02 : null, "Table R602.7(1)");
    if (design) add("header-design", "header design in the model", "current, and passes at the size framed", design.text, design.ok, "R602.7", "model", "capacity");
    const s = d?.studs;
    const count = (key: "jacks" | "kings", what: string, need: number | undefined, clause: string) => {
      const drawn = framed?.[key] ?? null;
      const said = s?.[key] ?? null;
      const have = drawn ?? said;
      const differs = drawn !== null && said !== null && drawn !== said;
      add(key, what, need === undefined ? "the number read" : `${need}`, have === null ? null : `${have}${differs ? `, stated as ${said}` : ""}`, have === null || need === undefined ? null : !differs && have >= Math.max(need, portal ? 1 : 0), clause, drawn === null ? "stated" : "model");
    };
    // R602.7.5: where one jack is enough, a framing anchor may take its place. A portal's strap ends on the jack.
    const hung = s?.bearing === "framing_anchor" && !portal && h?.jacks === 1 && !(framed?.jacks ?? 0);
    if (!hung) count("jacks", "jack studs each side", h?.jacks, "R602.7.5, Table R602.7(1)");
    count("kings", "full-height studs each side", h?.kings, "Table R602.7.5");
    if (h) add("stud-wind", "wind the studs were read for", `${n(mph)} mph, exposure ${exp}`, `${n(h.mph)} mph, exposure ${h.exposure}`, h.mph >= mph && !past(h.exposure, exp), "Table R602.7.5");
    if (s && c?.posts && s.jacks + s.kings !== c.posts.atOpening) add("stud-sum", "studs at the opening", `${c.posts.atOpening} posts as stated`, `${s.jacks} jack and ${s.kings} king`, false, figure);
    const drawn = framed?.jacksBear ?? null;
    add("jack-bearing", "header bears on", portal || (h?.jacks ?? 2) > 1 ? "its jack studs" : "its jack studs, or a framing anchor", drawn === false && !hung ? "no jacks drawn up to it" : drawn ? `its jack studs, as framed${s?.bearing === "framing_anchor" ? ", stated as a framing anchor" : ""}` : s ? (s.bearing === "jacks" ? "its jack studs" : "a framing anchor") : null,
      hung ? true : drawn === false || s?.bearing === "framing_anchor" ? false : drawn ?? (s ? s.jacks > 0 : null), "R602.7.5", drawn === null || hung ? "stated" : "model");
  }

  if (portal) {
    const s = d?.strap;
    const r = a?.strap;
    const faces = c?.sheathing?.faces;
    add("strap-face", "strap on the face", "opposite the sheathing", s ? (faces === 2 ? "sheathed on both faces" : s.face === "opposite_sheathing" ? "opposite the sheathing" : "the sheathed face") : null, s ? faces !== 2 && s.face === "opposite_sheathing" : null, figure);
    add("strap-joins", "strap joins", "header to jack stud, each side of the opening", s ? `${s.joins === "header_to_jack" ? "header to jack stud" : "other members"}, ${s.eachSideOfOpening ? "each side" : "one side"}` : null, s ? s.joins === "header_to_jack" && s.eachSideOfOpening : null, figure);
    const deep = framed?.header?.depthIn ?? c?.header?.depthIn ?? null;
    add("strap-length", "strap on the header and the jack", s ? `${n(s.least.onHeaderIn)} and ${n(s.least.onJackIn)} in${deep === null ? "" : `, within the ${n(deep)} in header`}` : "its maker's least", s ? `${n(s.onHeaderIn)} and ${n(s.onJackIn)} in` : null,
      s ? s.onHeaderIn >= s.least.onHeaderIn - EPS && s.onJackIn >= s.least.onJackIn - EPS && (deep === null || s.onHeaderIn <= deep + EPS) : null, "Table R602.10.6.4 note a");
    const studs = framed?.studSize ?? c?.posts?.size ?? null;
    const read = r?.mph !== undefined && r.exposure !== undefined && r.studs !== undefined ? { mph: r.mph, exposure: r.exposure, studs: r.studs } : null;
    add("strap-read", "strap force read for", `${n(mph)} mph, exposure ${exp}, ${studs ?? "the wall's"} studs`, read ? `${n(read.mph)} mph, exposure ${read.exposure}, ${read.studs} studs` : null, read && studs ? read.mph >= mph && !past(read.exposure, exp) && read.studs === studs : null, "Table R602.10.6.4", "stated", "capacity");
  }

  const held = m === "ABW" || m === "PFH";
  if (held) {
    const h = d?.holdDowns;
    const need = a?.holdDown?.needLb;
    add("hold-down-ends", "hold-downs at", m === "PFH" ? "both ends of the leg" : "both ends of the panel", h ? (h.at === "both_ends" ? "both ends" : "one end") : null, h ? h.at === "both_ends" : null, figure);
    add("hold-down-post", "hold-downs on", "the end posts", h ? (h.on === "end_posts" ? "the end posts" : "other studs") : null, h ? h.on === "end_posts" : null, figure);
    if (m === "PFH") add("hold-down-device", "hold-down device", "strap embedded in the concrete", h ? (h.device === "embedded_strap" ? "embedded strap" : "bolted to an anchor") : null, h ? h.device === "embedded_strap" : null, figure);
    const p = c?.posts;
    const thick = p ? Math.min(framed?.atOpening ?? p.atOpening, p.atEnd) * PLY_IN : null;
    add("hold-down-into", "post its device was read for", thick === null ? "the posts' thickness" : `${n(thick)} in posts`, h ? `${n(h.leastPostIn)} in at least` : null, h && thick !== null ? h.leastPostIn <= thick + EPS : null, figure, "stated", "capacity");
    const link = (key: string, what: string, needLb: number | undefined, r: AnchorRead) => {
      add(key, what, needLb === undefined ? "the hold-down force" : `${needLb} lb`, r.lb === null ? r.text : `${Math.floor(r.lb)} lb, ${r.text}`, r.lb === null || needLb === undefined ? null : r.lb >= needLb, figure, r.from, "capacity");
      const g = r.geometry;
      if (!g) return;
      const drawn = i.footing && g.edgeIn > i.footing.edgeIn + 0.1 ? i.footing.edgeIn : null;
      add(`${key}-place`, `${what}: edge and embedment`, `${n(g.calcEdgeIn)} and ${n(g.calcEmbedIn)} in, as its calculation used`, drawn === null ? `${n(g.edgeIn)} and ${n(g.embedIn)} in` : `${n(g.edgeIn)} in stated, ${n(drawn)} in from the wall's center to the footing's side as drawn`, drawn === null && g.edgeIn >= g.calcEdgeIn - EPS && g.embedIn >= g.calcEmbedIn - EPS, figure, drawn === null ? "stated" : "model", "capacity");
    };
    link("anchor", "anchor in the concrete", need, i.anchor);
    if (m === "PFH" && i.layout === "single") link("far-anchor", "far post's anchor", FAR_POST_LB, i.farAnchor);
  }

  if (m === "CS-G") return out;
  // What it stands on. The figures show it straight over concrete, a masonry stem, or (CS-PF) a wood floor.
  const p = d?.support;
  const onFloor = p?.on === "raised_floor";
  const floorOk = m === "CS-PF";
  const clash = p && c?.foundation && !onFloor === (c.foundation.on === "floor");
  add("support", "stands over", floorOk ? "a foundation or a raised wood floor" : held ? "its concrete foundation, directly" : "its concrete or masonry foundation, directly", i.over && p && !onFloor ? `wall ${i.over} of a lower story` : p ? `${onFloor ? "a raised wood floor" : "its foundation"}${clash ? `, stated on ${c?.foundation?.on}` : ""}` : null,
    p ? !clash && (onFloor ? floorOk : !i.over) : null, m === "PFG" ? "R602.10.6.3" : figure, i.over && p && !onFloor ? "model" : "stated");
  add("support-line", "in line with what is under it", "no cantilever or setback", p ? (p.offset === "none" ? "in line" : p.offset === "cantilever" ? "cantilevered" : "set back") : null, p ? p.offset === "none" : null, figure);
  if (onFloor && floorOk) {
    const f = p.floor;
    const lap = f?.lapIn !== undefined && f.lapNailIn !== undefined ? `sheathing lapped ${n(f.lapIn)} in, nails at ${n(f.lapNailIn)} in` : null;
    const by = f?.anchors ? `${f.anchors.count} framing anchors, ${f.anchors.eachWayLb} lb each way` : null;
    const lapOk = f?.lapIn !== undefined && f.lapNailIn !== undefined && f.lapIn >= FLOOR_LAP_IN - EPS && f.lapNailIn <= 3 + EPS;
    const byOk = !!f?.anchors && f.anchors.count >= FLOOR_ANCHORS && f.anchors.eachWayLb >= FLOOR_ANCHOR_LB;
    add("floor-tie", "tie to the floor's band", `sheathing lapped ${n(FLOOR_LAP_IN)} in with nails at 3 in, or ${FLOOR_ANCHORS} framing anchors of ${FLOOR_ANCHOR_LB} lb each way`, [lap, by].filter(Boolean).join("; ") || null, lap || by ? lapOk || byOk : null, figure);
    add("sole-plate", "sole plate nailed to the floor", "by Table R602.3(1)", f ? (f.solePlateNailed ? "yes" : "no") : null, f?.solePlateNailed ?? null, figure);
    return out;
  }
  const b = c?.bolts;
  add("bolt-embedment", "bolts into the concrete", `${EMBED_IN} in`, d?.bolts ? `${n(d.bolts.embedIn)} in` : null, d?.bolts ? d.bolts.embedIn >= EMBED_IN - EPS : null, "R403.1.6");
  add("bolt-plate", "bolts in the sole plate", "middle third of its width", d?.bolts ? (d.bolts.inPlate === "middle_third" ? "middle third" : "outside it") : null, d?.bolts ? d.bolts.inPlate === "middle_third" : null, "R403.1.6");
  const e = b?.fromEndIn;
  if (m !== "ABW") {
    // One bolt (PFH) is as far from the other end as it is left with; two or more are one near each end.
    const least = b ? END_DIAMETERS * b.diameterIn : 0;
    const other = b && e !== undefined && b.count === 1 ? i.lengthIn - e : Infinity;
    add("bolt-ends", "end bolts from the plate's ends", b ? `${n(least)} to ${FROM_END_IN} in` : `7 diameters to ${FROM_END_IN} in`, e === undefined ? null : `${n(e)} in`, e === undefined || !b ? null : e >= least - EPS && other >= least - EPS && e <= FROM_END_IN + EPS, "R403.1.6");
  }
  if (b && e !== undefined && b.count > 1) {
    const apart = (i.lengthIn - 2 * e) / (b.count - 1);
    const most = i.strict && i.stories > 2 ? APART_THREE_STORY_IN : APART_IN;
    add("bolt-spacing", "bolts apart", `${most} in at most`, `${n(Math.max(0, apart))} in`, apart > 0 && apart <= most + EPS, most === APART_IN ? "R403.1.6" : "R403.1.6.1");
  }
  return out;
}
