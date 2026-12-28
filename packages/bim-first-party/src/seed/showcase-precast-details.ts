// SPDX-License-Identifier: Apache-2.0
import { detailContentBounds, executeCommand, type Command, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { DetailBuilder } from "./showcase-details";

const IN = 25.4;
const pt = (xIn: number, yIn: number): Vec2 => ({ x: Math.round(xIn * IN * 1000) / 1000, y: Math.round(yIn * IN * 1000) / 1000 });
const len = (inches: number): number => Math.round(inches * IN * 1000) / 1000;

export const PRECAST_DETAILS_SHEET = "sheet-s504";
export const PRECAST_LEDGE_VIEW = "view-detail-dt-it-ledge";
export const PRECAST_COLUMN_BASE_VIEW = "view-detail-hss-column-base";
export const PRECAST_FLANGE_VIEW = "view-detail-dt-flange-connector";

function run(model: ModelState, commands: readonly Command[]): ModelState {
  let cur = model;
  for (const command of commands) {
    const res = executeCommand(cur, command);
    if (!res.ok) throw new Error(`showcase-precast-details command ${command.type} failed: ${res.error.code} — ${res.error.message}`);
    cur = { ...res.model, revision: (cur.revision + 1) as Revision };
  }
  return cur;
}

function view(b: DetailBuilder, name: string): void {
  b.commands.push({ type: "create_view", viewId: b.viewId, name, viewType: "detail", props: { scale: b.scale, discipline: "structure" } });
}

/** DT stem bearing on an IT ledge: the same detail `precast-connection-details` drafts through the script kit. */
function ledgeBearing(): DetailBuilder {
  const b = new DetailBuilder(PRECAST_LEDGE_VIEW, 8, "dtl-s501-ledge");
  view(b, "DT STEM TO IT LEDGE BEARING");
  const LEDGE_TOP = 12;
  const LEDGE_END = 9;
  const IT_TOP = 36;
  const STEM_BOTTOM = 12.5;
  b.regionPoints([pt(-12, 0), pt(LEDGE_END, 0), pt(LEDGE_END, LEDGE_TOP), pt(0, LEDGE_TOP), pt(0, IT_TOP), pt(-12, IT_TOP)], { hatch: "concrete", tone: "halftone", lineStyle: "wide" });
  b.regionRect(1, STEM_BOTTOM, 9.25, IT_TOP - STEM_BOTTOM, { hatch: "concrete", tone: "halftone", lineStyle: "wide" });
  b.breakLine(pt(-11, IT_TOP + 1.5), pt(-11, -1.5), "right", 3);
  b.breakLine(pt(9.75, STEM_BOTTOM - 1), pt(9.75, IT_TOP + 1.5), "right", 3);
  b.component("structural.bearing_pad", pt(1.5, LEDGE_TOP), { widthIn: 3.5, heightIn: 0.5, options: { pad: "random_fiber" } });
  const embed = { studs: 2, stud: "1/2", thickness: len(0.375), studLength: len(3) };
  b.component("structural.embed_plate", pt(5.25, LEDGE_TOP - 3.375), { widthIn: 3.25, options: embed });
  b.component("structural.embed_plate", pt(8.5, STEM_BOTTOM + 3.375), { widthIn: 3.25, rotationDeg: 180, mirror: true, options: embed });
  b.regionRect(6, LEDGE_TOP, 2, 0.5, { hatch: "steel_section", lineStyle: "wide" });
  b.component("structural.rebar_hook", pt(LEDGE_END - 0.75, 7.25), { widthIn: 16.25, rotationDeg: 180, mirror: true, options: { bar: "#4", hook: "180" } });
  for (const [x, y] of [[6.84, 4.94], [-4.3, 7.75], [-9.3, 7.75], [-4.3, 32.75], [-9.3, 32.75]] as const) b.component("structural.rebar_section", pt(x, y), { options: { bar: "#5" } });
  b.component("structural.strand_pattern", pt(-8.25, 1.75), { options: { strand: "1/2", rows: 2, columns: 4, spacing: len(2) } });
  b.component("structural.weld_symbol", pt(8.05, LEDGE_TOP + 0.3), { widthIn: 12, heightIn: 6, options: { side: "arrow", size: "1/4", length: "3", fieldWeld: true, tail: "TYP." } });
  b.dimension(pt(0, 0), pt(LEDGE_END, 0), 0.45, " LEDGE");
  b.dimension(pt(LEDGE_END, 0), pt(LEDGE_END, LEDGE_TOP), 0.4);
  // Half an inch past the foot: the zero inch must print (1'-0 1/2").
  b.dimension(pt(LEDGE_END, 0), pt(LEDGE_END, STEM_BOTTOM), 0.85, " STEM BRG.");
  b.calloutStack("left", -17, IT_TOP + 2, 2.6, [
    { text: "PRECAST INVERTED TEE (IT)\nSEE PLAN FOR MARK", to: pt(-6, 24) },
    { text: "#5 LONGIT. BARS", to: pt(-4, 33) },
    { text: "#4 LEDGE BAR W/ STD.\n180° HOOK @ 8\" O.C.", to: pt(4.5, 3.5) },
    { text: '(8) 1/2" Ø 270K STRANDS', to: pt(-7.25, 2.5) },
  ]);
  b.calloutStack("right", 24, IT_TOP + 2, 2.8, [
    { text: 'PRECAST DOUBLE TEE STEM\n1" CLR. TO IT WEB', to: pt(5, 28) },
    { text: 'PL 3/8" EMBED W/ (2) 1/2" Ø\nHEADED STUDS, STEM & LEDGE', to: pt(7.2, STEM_BOTTOM + 1.5) },
    { text: '1/2" SLUG PL, FIELD WELD\nAFTER ERECTION', to: pt(7, LEDGE_TOP + 0.25) },
    { text: '3-1/2" x 1/2" RANDOM-ORIENTED\nFIBER BEARING PAD', to: pt(3, LEDGE_TOP + 0.25) },
  ]);
  return b;
}

/** An HSS column on a base plate, non-shrink grout and cast-in anchor rods, with the column's section. */
function columnBase(): DetailBuilder {
  const b = new DetailBuilder(PRECAST_COLUMN_BASE_VIEW, 8, "dtl-s501-base");
  view(b, "HSS COLUMN BASE PLATE");
  b.regionRect(-14, -16, 28, 16, { hatch: "concrete", tone: "halftone", lineStyle: "wide" });
  b.breakLine(pt(-16, -14), pt(16, -14), "right", 4);
  b.component("structural.grout_pad", pt(-8.5, 0), { widthIn: 17, heightIn: 1.5, options: { shoulder: "sloped" } });
  b.component("structural.base_plate", pt(-7, 1.5), { widthIn: 14, options: { thickness: len(1.25), holes: 2, edge: len(2), hole: len(1.3125) } });
  // Rod height puts the washer on the plate top (y = 2.75): washer bottom = height − 1.4 d − washer.
  for (const x of [-5, 5]) b.component("structural.anchor_rod", pt(x - 1.125, -13), { heightIn: 15.75 + 1.05 + 0.1875, options: { diameter: "3/4", projection: len(4) } });
  b.regionRect(-4, 2.75, 0.5, 19.25, { hatch: "steel_section", lineStyle: "wide" });
  b.regionRect(3.5, 2.75, 0.5, 19.25, { hatch: "steel_section", lineStyle: "wide" });
  b.breakLine(pt(-6, 21), pt(6, 21), "left", 3);
  b.component("structural.weld_symbol", pt(4.05, 3), { widthIn: 10, heightIn: 5, options: { size: "5/16", allAround: true } });
  b.component("structural.hss_section", pt(19, 13), { widthIn: 8, heightIn: 8, options: { wall: len(0.5) } });
  b.dimension(pt(-5, -16), pt(5, -16), 0.45, " RODS");
  b.calloutStack("left", -18, 24, 2.6, [
    { text: "HSS 8x8x1/2 COLUMN", to: pt(-3.75, 14) },
    { text: 'PL 1-1/4" BASE PLATE', to: pt(-6, 2.1) },
    { text: '1-1/2" NON-SHRINK GROUT', to: pt(-7.6, 0.7) },
    { text: '(4) 3/4" Ø F1554 GR. 36\nANCHOR RODS W/ HVY HEX NUT', to: pt(-5, -8) },
    { text: "CONCRETE PIER", to: pt(-10, -10) },
  ]);
  b.calloutStack("right", 30, 24, 2.4, [{ text: "COLUMN SECTION\nHSS 8x8x1/2", to: pt(27, 17) }]);
  return b;
}

/** Double-tee flange-to-flange connector across the joint, sealed on top. */
function flangeConnector(): DetailBuilder {
  const b = new DetailBuilder(PRECAST_FLANGE_VIEW, 4, "dtl-s501-flange");
  view(b, "DT FLANGE-TO-FLANGE CONNECTOR");
  b.regionRect(-16, 0, 15.5, 4, { hatch: "concrete", tone: "halftone", lineStyle: "wide" });
  b.regionRect(0.5, 0, 15.5, 4, { hatch: "concrete", tone: "halftone", lineStyle: "wide" });
  b.breakLine(pt(-14.5, -1), pt(-14.5, 5), "left", 3);
  b.breakLine(pt(14.5, 5), pt(14.5, -1), "left", 3);
  b.component("structural.dt_flange_connector", pt(-7, 0), { widthIn: 14, heightIn: 4, options: { jumper: "plate", gap: len(1) } });
  b.component("structural.sealant_backer_rod", pt(-0.5, 2.72), { widthIn: 1, heightIn: 1.28 });
  b.dimension(pt(-7, 0), pt(7, 0), 0.4, " CONNECTOR");
  b.calloutStack("left", -20, 9, 2.6, [
    { text: '4" DT FLANGE', to: pt(-11, 2) },
    { text: "EMBEDDED FACEPLATE W/\nBENT ANCHOR BAR", to: pt(-2.2, 1.3) },
  ]);
  b.calloutStack("right", 20, 9, 2.6, [
    { text: "JOINT SEALANT ON\nCLOSED-CELL BACKER ROD", to: pt(0.2, 3.7) },
    { text: "SLUG PL, FIELD WELD\nBOTH FACEPLATES", to: pt(0.2, 1.9) },
  ]);
  return b;
}

/**
 * Sheet S-504: precast connection details for the parking-structure set, drawn
 * with the Structural add-on's parametric detail components (`structural.*`)
 * through the real drafting commands: DT stem on IT ledge, HSS column base and
 * the DT flange-to-flange connector.
 */
export function appendShowcasePrecastDetails(model: ModelState): ModelState {
  const details = [ledgeBearing(), columnBase(), flangeConnector()];
  let m = run(model, details.flatMap((d) => d.commands));
  const crops: Command[] = details.map((d) => {
    const b = detailContentBounds(m, d.viewId);
    if (!b) throw new Error(`showcase-precast-details: empty bounds for ${d.viewId}`);
    const pad = 0.35 * IN * d.scale;
    const r = (n: number) => Math.round(n * 1000) / 1000;
    return { type: "set_view_crop", viewId: d.viewId, crop: { min: { x: r(b.min.x - pad), y: r(b.min.y - pad) }, max: { x: r(b.max.x + pad), y: r(b.max.y + pad) } } };
  });
  m = run(m, [
    ...crops,
    { type: "create_sheet", sheetId: PRECAST_DETAILS_SHEET, number: "S-504", name: "PRECAST CONNECTION DETAILS", discipline: "structure", group: "Structural", sortOrder: 359 },
    { type: "place_viewport", viewportId: "vp-s501-ledge", sheetId: PRECAST_DETAILS_SHEET, viewId: PRECAST_LEDGE_VIEW, center: { x: 235, y: 205 } },
    { type: "place_viewport", viewportId: "vp-s501-base", sheetId: PRECAST_DETAILS_SHEET, viewId: PRECAST_COLUMN_BASE_VIEW, center: { x: 640, y: 205 } },
    { type: "place_viewport", viewportId: "vp-s501-flange", sheetId: PRECAST_DETAILS_SHEET, viewId: PRECAST_FLANGE_VIEW, center: { x: 440, y: 450 } },
  ]);
  return m;
}
