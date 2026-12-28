// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { FAR_POST_LB, panelDetailsSchema, type FootingUnder } from "./panel-details";

/**
 * How a braced wall panel is built, against IRC 2021 Table R602.10.4 and the
 * figures of R602.10.6 (ABW, PFH, PFG, CS-PF): sheathing, nailing, header,
 * posts, bolts and footing. Each item is read from the wall's framing where
 * the model has it, else from what the engineer states with a source, and
 * compared with the least the code asks. An item that isn't known is
 * "missing", never taken as met. Pure: inches unless a name says otherwise.
 */
const inches = (max: number) => z.number().finite().positive().max(max);
const count = (max: number) => z.number().int().min(0).max(max);
export const SHEATHINGS = ["wood_structural_panel", "structural_fiberboard", "gypsum_board", "particleboard", "cement_plaster", "hardboard", "wood_boards", "let_in"] as const;

export const panelConstructionSchema = z.strictObject({
  id: z.string().trim().min(1).max(40),
  source: z.string({ error: "names its source" }).trim().min(3).max(160),
  sheathing: z.strictObject({
    material: z.enum(SHEATHINGS), thicknessIn: inches(2), faces: z.union([z.literal(1), z.literal(2)]),
    /** It laps over the portal header in one piece from the wall's base, or from a splice. */
    overHeader: z.boolean().optional(),
    /** Continuous methods: every sheathable surface of the line, above and below openings too (R602.10.4.2). */
    wholeLine: z.boolean().optional(),
    /** A horizontal splice's height above the wall's base, and whether it falls on common blocking. Left out: one piece. */
    splice: z.strictObject({ heightIn: inches(200), blocked: z.boolean() }).optional(),
    glued: z.boolean().optional(),
  }).optional(),
  fasteners: z.strictObject({
    name: z.string().trim().min(2).max(80), eightPenny: z.boolean(), edgeIn: inches(24), fieldIn: inches(24),
    /** Into the portal header, on a grid. */
    headerGridIn: inches(24).optional(),
    /** Method BV-WSP: into the posts at the panel's ends. */
    endPostIn: inches(24).optional(),
  }).optional(),
  header: z.strictObject({
    material: z.enum(["wood", "steel"]), widthIn: inches(12), depthIn: inches(40),
    /** It runs over the panels to their outer posts. */
    overPanels: z.boolean(),
    /** 16d sinkers, king stud to header. */
    kingNails: count(40), topPlateRows: count(6), topPlateIn: inches(24),
  }).optional(),
  posts: z.strictObject({ size: z.string().trim().regex(/^2x(4|6|8|10|12)$/, "is a size such as 2x4"), atOpening: count(8), atEnd: count(8) }).optional(),
  bolts: z.strictObject({
    count: count(12), diameterIn: inches(2), washer: z.strictObject({ widthIn: inches(6), lengthIn: inches(6), thicknessIn: inches(1) }),
    /** Each end bolt from its end of the panel. */
    fromEndIn: inches(48).optional(),
  }).optional(),
  foundation: z.strictObject({
    on: z.enum(["concrete", "masonry", "floor"]), continuous: z.boolean(), widthIn: inches(120), depthIn: inches(120),
    /** Reinforcing bar numbers, 4 for No. 4, and their lap. */
    topBar: count(11), bottomBar: count(11), lapIn: inches(120),
  }).optional(),
  /** Method PFH, a portal with one leg: the smaller hold-down at its far post, and its allowable load. */
  smallHoldDownLb: z.number().finite().positive().max(50000).optional(),
  /** Studs under the header, strap and hold-down placement, bolts and support. Needed by the methods of R602.10.6 beside or without an opening. */
  details: panelDetailsSchema.optional(),
});
export type PanelConstruction = z.infer<typeof panelConstructionSchema>;

/** What the wall's framing shows beside the panel. Null where the model has none. */
export interface FramedBeside {
  readonly header: { readonly widthIn: number; readonly depthIn: number; readonly label: string } | null;
  readonly studSize: string | null;
  readonly studSpacingIn: number | null;
  /** King and jack studs at the panel's edge at the opening. */
  readonly atOpening: number | null;
  /** Of those, the jacks and the kings, and whether the jacks run up to the header and it runs out over them. */
  readonly jacks?: number | null;
  readonly kings?: number | null;
  readonly jacksBear?: boolean | null;
  /** Full-height studs drawn together at the panel's edge away from the opening. */
  readonly endDrawn?: number;
  /** The header design saved for this opening, if there is one. */
  readonly headerDesign?: { readonly ok: boolean; readonly text: string } | null;
}
export type CheckGroup = "geometry" | "detailing" | "capacity";
export interface PanelCheck {
  readonly group: CheckGroup;
  readonly key: string;
  readonly what: string;
  readonly need: string;
  readonly have: string | null;
  readonly from: "model" | "stated" | null;
  readonly status: "met" | "not_met" | "missing";
  readonly clause: string;
}
export type PanelMethod = "LIB" | "DWB" | "WSP" | "SFB" | "GB" | "PBS" | "PCP" | "HPS" | "BV-WSP" | "CS-WSP" | "CS-SFB" | "ABW" | "PFH" | "PFG" | "CS-G" | "CS-PF";
interface Sheet { readonly material: (typeof SHEATHINGS)[number]; readonly thicknessIn: number; readonly edgeIn: number; readonly fieldIn: number; readonly studIn: number; readonly grade?: "8d" }
/** Table R602.10.4: least thickness, widest fastener and stud spacing. The fastener itself is by the tables it names, so it is the engineer's. */
const WSP_38 = { material: "wood_structural_panel", thicknessIn: 0.375, edgeIn: 6, fieldIn: 12, studIn: 24 } as const;
const PORTAL = { material: "wood_structural_panel", edgeIn: 3, fieldIn: 3, studIn: 24, grade: "8d" } as const;
const TABLE: Record<PanelMethod, Sheet> = {
  LIB: { material: "let_in", thicknessIn: 0, edgeIn: 24, fieldIn: 24, studIn: 16 }, DWB: { material: "wood_boards", thicknessIn: 0.75, edgeIn: 24, fieldIn: 24, studIn: 24 },
  WSP: WSP_38, "CS-WSP": WSP_38, "CS-G": WSP_38, "BV-WSP": { ...WSP_38, thicknessIn: 0.4375, edgeIn: 4, grade: "8d" },
  SFB: { material: "structural_fiberboard", thicknessIn: 0.5, edgeIn: 3, fieldIn: 6, studIn: 16 }, "CS-SFB": { material: "structural_fiberboard", thicknessIn: 0.5, edgeIn: 3, fieldIn: 6, studIn: 16 },
  GB: { material: "gypsum_board", thicknessIn: 0.5, edgeIn: 7, fieldIn: 7, studIn: 24 }, PBS: { material: "particleboard", thicknessIn: 0.375, edgeIn: 3, fieldIn: 6, studIn: 16 },
  PCP: { material: "cement_plaster", thicknessIn: 0, edgeIn: 6, fieldIn: 6, studIn: 16 }, HPS: { material: "hardboard", thicknessIn: 0.4375, edgeIn: 4, fieldIn: 8, studIn: 16 },
  ABW: { ...WSP_38, grade: "8d" }, PFH: { ...PORTAL, thicknessIn: 0.375 }, PFG: { ...PORTAL, thicknessIn: 0.4375 }, "CS-PF": { ...PORTAL, thicknessIn: 0.4375 },
};
const FIGURE: Partial<Record<PanelMethod, string>> = { ABW: "Figure R602.10.6.1", PFH: "Figure R602.10.6.2", PFG: "Figure R602.10.6.3", "CS-PF": "Figure R602.10.6.4", "BV-WSP": "Figure R602.10.6.5.2" };
const BOLTS: Partial<Record<PanelMethod, readonly [count: number, diameterIn: number]>> = { ABW: [2, 0.5], PFH: [1, 0.625], PFG: [2, 0.5], "CS-PF": [2, 0.5] };
/** Its header's least net size. */
export const PORTAL_HEADER_IN = { widthIn: 3, depthIn: 11.25 } as const;
export const PFH_SMALL_HOLD_DOWN_LB = FAR_POST_LB;
export const isPortal = (m: PanelMethod): boolean => m === "PFH" || m === "PFG" || m === "CS-PF";
/** Methods whose panels don't count until every item of their figure is known and met. */
export const needsConstruction = (m: PanelMethod): boolean => isPortal(m) || m === "ABW" || m === "BV-WSP" || m === "CS-G";

export interface ConstructionInput {
  readonly method: PanelMethod;
  readonly stated: PanelConstruction | undefined;
  readonly framed: FramedBeside | null;
  readonly sdc: string;
  /** First of two stories. */
  readonly storyAbove: boolean;
  /** The portal leg's height: the header's top. */
  readonly legFt: number;
  readonly lengthIn: number;
  /** An opening runs along one side. */
  readonly besideOpening: boolean;
  /** SDC D0 to D2, and townhouses in C (R602.11.1). Left out: by `sdc` alone. */
  readonly strict?: boolean;
  /** Method PFH: a leg at each side of the opening, or one. Left out: one, which asks for more. */
  readonly layout?: "single" | "double";
  /** The footing drawn under it. */
  readonly footing?: FootingUnder | null;
}

const n = (v: number) => String(Math.round(v * 1000) / 1000);
const EPS = 0.01;

export function panelConstruction(i: ConstructionInput): readonly PanelCheck[] {
  const { method: m, stated: c, framed, sdc } = i;
  const t = TABLE[m];
  const figure = FIGURE[m];
  const table = "Table R602.10.4";
  const out: PanelCheck[] = [];
  const add = (key: string, what: string, need: string, have: string | null, ok: boolean | null, clause: string, from: PanelCheck["from"] = "stated", group: CheckGroup = "detailing") =>
    void out.push({ group, key, what, need, have, from: have === null ? null : from, status: ok === null || have === null ? "missing" : ok ? "met" : "not_met", clause });

  const s = c?.sheathing;
  add("sheathing", "sheathing", t.thicknessIn ? `${t.material.replace(/_/g, " ")}, ${n(t.thicknessIn)} in` : t.material.replace(/_/g, " "), s ? `${s.material.replace(/_/g, " ")}, ${n(s.thicknessIn)} in` : null, s ? s.material === t.material && s.thicknessIn >= t.thicknessIn - 0.001 : null, figure && t.thicknessIn ? `${table}, ${figure}` : table);
  if (s?.glued && (sdc === "C" || sdc.startsWith("D"))) add("glue", "adhesive", "none in SDC C to D2", "glued", false, `${table} note a`);
  if (m === "LIB" || m === "PCP") { /* its pieces are fastened by their own rule, not on an edge spacing */ }
  else if (m !== "DWB") {
    // First of two stories: Figure R602.10.6.1's edge spacing is closer.
    const edge = m === "ABW" && i.storyAbove ? 4 : t.edgeIn;
    const f = c?.fasteners;
    add("fastener", "fastener", t.grade ? "8d common or galvanized box nails" : "by the table its method names", f ? f.name : null, f ? !t.grade || f.eightPenny : null, figure ?? table);
    add("edge", "edge spacing", `${n(edge)} in`, f ? `${n(f.edgeIn)} in` : null, f ? f.edgeIn <= edge + EPS : null, figure ?? table);
    add("field", "field spacing", `${n(t.fieldIn)} in`, f ? `${n(f.fieldIn)} in` : null, f ? f.fieldIn <= t.fieldIn + EPS : null, figure ?? table);
    if (m === "BV-WSP") add("end-post", "nails at end posts", "4 in", f?.endPostIn ? `${n(f.endPostIn)} in` : null, f?.endPostIn ? f.endPostIn <= 4 + EPS : null, table);
  }
  if (framed?.studSpacingIn) add("studs", "stud spacing", `${n(t.studIn)} in`, `${n(framed.studSpacingIn)} in`, framed.studSpacingIn <= t.studIn + EPS, table, "model");
  if (m === "CS-PF" || m === "CS-G" || m === "CS-WSP" || m === "CS-SFB") add("whole-line", "sheathing over the whole line", "above and below openings too", s?.wholeLine === undefined ? null : s.wholeLine ? "yes" : "no", s?.wholeLine ?? null, "R602.10.4.2");
  if (!needsConstruction(m)) return out;

  if (s?.splice) {
    // The middle 24 in. of the leg.
    const mid = (i.legFt * 12) / 2;
    add("splice", "panel splice", isPortal(m) ? "on common blocking, in the middle 24 in. of its height" : "on common framing", `${n(s.splice.heightIn)} in up, ${s.splice.blocked ? "blocked" : "not blocked"}`, s.splice.blocked && (!isPortal(m) || Math.abs(s.splice.heightIn - mid) <= 12 + EPS), figure ?? "R602.10.4.4");
  }
  if (isPortal(m)) {
    const clause = figure ?? "";
    const h = c?.header;
    const drawn = framed?.header ?? null;
    const size = drawn ?? h;
    const differs = drawn && h && (Math.abs(drawn.widthIn - h.widthIn) > EPS || Math.abs(drawn.depthIn - h.depthIn) > EPS);
    add("header", "header, net", `wood, ${n(PORTAL_HEADER_IN.widthIn)} x ${n(PORTAL_HEADER_IN.depthIn)} in`, size && h ? `${h.material}, ${n(size.widthIn)} x ${n(size.depthIn)} in${differs ? `, stated as ${n(h.widthIn)} x ${n(h.depthIn)}` : ""}` : null,
      size && h ? h.material === "wood" && !differs && size.widthIn >= PORTAL_HEADER_IN.widthIn - EPS && size.depthIn >= PORTAL_HEADER_IN.depthIn - EPS : null, clause, drawn ? "model" : "stated");
    add("header-reach", "header over the panels", "to their outer posts", h ? (h.overPanels ? "yes" : "no") : null, h?.overPanels ?? null, clause);
    add("king-nails", "king stud to header", "6-16d sinkers", h ? `${h.kingNails}-16d` : null, h ? h.kingNails >= 6 : null, clause);
    add("top-plate", "top plate to header", "2 rows of 16d sinkers at 3 in", h ? `${h.topPlateRows} rows at ${n(h.topPlateIn)} in` : null, h ? h.topPlateRows >= 2 && h.topPlateIn <= 3 + EPS : null, clause);
    add("over-header", "sheathing over the header", "yes", s?.overHeader === undefined ? null : s.overHeader ? "yes" : "no", s?.overHeader ?? null, clause);
    const g = c?.fasteners?.headerGridIn;
    add("header-grid", "nails into the header", "3 in grid", g ? `${n(g)} in grid` : null, g ? g <= 3 + EPS : null, clause);
  }
  if (isPortal(m) || m === "ABW") {
    const clause = figure ?? "";
    const p = c?.posts;
    const size = framed?.studSize ?? p?.size ?? null;
    const differs = framed?.studSize && p && framed.studSize !== p.size;
    const drawn = i.besideOpening ? framed?.atOpening ?? null : null;
    const at = drawn ?? p?.atOpening ?? null;
    add("posts", "posts", "double 2x4 at each edge", p && size && at !== null ? `${at}-${size} and ${p.atEnd}-${size}${differs ? `, stated as ${p.size}` : ""}` : null, p && at !== null ? !differs && at >= 2 && p.atEnd >= 2 : null, clause, framed?.studSize ? "model" : "stated");
    const [least, dia] = BOLTS[m] ?? [0, 0];
    const b = c?.bolts;
    // Over a raised floor there is no sill to bolt: panelDetails asks for the floor's own ties.
    const bolted = !(m === "CS-PF" && c?.details?.support?.on === "raised_floor");
    if (bolted) add("bolts", "anchor bolts", `${least}, ${n(dia)} in diameter`, b ? `${b.count}, ${n(b.diameterIn)} in` : null, b ? b.count >= least && b.diameterIn >= dia - 0.001 : null, clause);
    if (m === "ABW") add("bolt-ends", "bolts from the panel's ends", "6 to 12 in", b?.fromEndIn ? `${n(b.fromEndIn)} in` : null, b?.fromEndIn ? b.fromEndIn >= 6 - EPS && b.fromEndIn <= 12 + EPS : null, clause);
    // R602.11.1's larger washer in D0 to D2 and for townhouses in C, else the figure's.
    const strict = i.strict ?? sdc.startsWith("D");
    const w = !bolted ? null : strict ? ([3, 0.229] as const) : m === "ABW" ? null : ([2, 0.1875] as const);
    if (w) add("washer", "plate washer", `${w[0]} x ${w[0]} x ${n(w[1])} in`, b ? `${n(b.washer.widthIn)} x ${n(b.washer.lengthIn)} x ${n(b.washer.thicknessIn)} in` : null, b ? Math.min(b.washer.widthIn, b.washer.lengthIn) >= w[0] - EPS && b.washer.thicknessIn >= w[1] - 0.0005 : null, strict ? "R602.11.1" : clause);
  }
  if (m === "ABW" || m === "PFH") {
    const clause = figure ?? "";
    const f = c?.foundation;
    add("foundation", "stands on", "concrete, continuous under the line", f ? `${f.on}${f.continuous ? ", continuous" : ", not continuous"}` : null, f ? f.on === "concrete" && f.continuous : null, `${clause}, R602.10.9`);
    // A footing drawn outranks the one stated, and the two must agree.
    const g = i.footing ?? null;
    const width = g?.widthIn ?? f?.widthIn, depth = g?.depthIn ?? f?.depthIn;
    const off = (drawn: number | null | undefined, said: number | undefined, by: number) => drawn !== null && drawn !== undefined && said !== undefined && Math.abs(drawn - said) > by;
    const sizeOff = off(g?.widthIn, f?.widthIn, 0.5) || off(g?.depthIn, f?.depthIn, 0.5);
    const gap = g && (!g.underPanel || (i.besideOpening && !g.underOpening)) ? (g.underPanel ? "none drawn under the opening" : "none drawn under the panel") : null;
    add("footing", i.besideOpening ? "footing under the panel and the opening" : "footing under the panel", "12 x 12 in", gap ?? (width !== undefined && depth !== undefined ? `${n(width)} x ${n(depth)} in${sizeOff && f ? `, stated as ${n(f.widthIn)} x ${n(f.depthIn)}` : ""}` : null),
      gap ? false : width !== undefined && depth !== undefined ? !sizeOff && width >= 12 - EPS && depth >= 12 - EPS : null, clause, g ? "model" : "stated");
    const top = g?.topBar ?? f?.topBar, bottom = g?.bottomBar ?? f?.bottomBar;
    const barsOff = off(g?.topBar, f?.topBar, 0) || off(g?.bottomBar, f?.bottomBar, 0);
    add("bars", "footing bars", "No. 4 top and bottom, 15 in lap", f && top !== undefined && bottom !== undefined ? `No. ${top} top, No. ${bottom} bottom, ${n(f.lapIn)} in lap${barsOff ? `, stated as No. ${f.topBar} and No. ${f.bottomBar}` : ""}` : null, f && top !== undefined && bottom !== undefined ? !barsOff && top >= 4 && bottom >= 4 && f.lapIn >= 15 - EPS : null, clause, g && (g.topBar !== null || g.bottomBar !== null) ? "model" : "stated");
  }
  // Figure R602.10.6.2: a portal with one leg has a smaller hold-down at the header's far post.
  if (m === "PFH" && i.layout !== "double") add("small-hold-down", "far post's hold-down", `${PFH_SMALL_HOLD_DOWN_LB} lb`, c?.smallHoldDownLb ? `${c.smallHoldDownLb} lb` : null, c?.smallHoldDownLb ? c.smallHoldDownLb >= PFH_SMALL_HOLD_DOWN_LB : null, figure ?? "", "stated", "capacity");
  return out;
}

/** What no check here reaches, by method. */
export function notVerified(m: PanelMethod, connected = false): readonly string[] {
  return [
    ...(isPortal(m) ? ["the header, stud and strap readings against their tables", ...(m === "PFG" || m === "CS-PF" ? ["the footing"] : [])] : []),
    ...(m === "ABW" || m === "CS-G" ? ["the header and stud readings against their tables"] : []),
    ...(connected ? [] : ["connection to the floor or roof above and below (R602.10.8)", "what is under the panel (R602.10.9)"]),
  ];
}
