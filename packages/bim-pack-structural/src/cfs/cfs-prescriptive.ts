// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { cfsGross, parseCfsDesignation } from "./cfs-section";

/**
 * Whether a building is inside the limits AISI S230-19 sets for using its
 * tables, and whether the thicknesses someone read from those tables are met.
 * The tables themselves are not here: the thickness a table calls for is typed
 * in with the table it came from. Being inside the limits is not a design. One
 * value outside them, and the building takes an engineered design.
 *
 * Bearing walls, floors and roofs: joists, ceiling joists and rafters are read
 * the same way, from the lengths a table gives for the sections it lists.
 */

const n = z.number().finite();
const plus = n.positive();
const words = z.string().trim().min(3).max(200);

export const cfsPrescriptiveSchema = z.strictObject({
  stories: z.number().int().positive().max(20).optional(),
  storyHeightFt: plus.optional(),
  studLengthFt: plus.optional(),
  meanRoofHeightFt: plus.optional(),
  /** Exposure D: also the speed in Exposure C that Table A1-3 gives for it, as read by the engineer. */
  wind: z.strictObject({ mph: plus, exposure: z.enum(["B", "C", "D"]), equivalentMph: plus.optional() }).optional(),
  groundSnowPsf: n.nonnegative().optional(),
  seismicCategory: z.enum(["A", "B", "C", "D0", "D1", "D2", "E", "F"]).optional(),
  floorDeadPsf: n.nonnegative().optional(),
  floorLivePsf: n.nonnegative().optional(),
  roofDeadPsf: n.nonnegative().optional(),
  wallDeadPsf: n.nonnegative().optional(),
  roofSlopePer12: n.nonnegative().optional(),
  cantileverIn: n.nonnegative().optional(),
  roofLivePsf: n.nonnegative().optional(),
  ceilingDeadPsf: n.nonnegative().optional(),
  atticLive: z.strictObject({ psf: n.nonnegative(), storage: z.boolean() }).optional(),
  eaveOverhangIn: n.nonnegative().optional(),
  rakeOverhangIn: n.nonnegative().optional(),
  /** Largest opening in a floor, and in a roof or ceiling, with the building's length the same way. */
  floorOpeningFt: z.strictObject({ opening: plus, building: plus }).optional(),
  roofOpeningFt: z.strictObject({ opening: plus, building: plus }).optional(),
  braceLineSpacingFt: plus.optional(),
  /** High seismic (D0 to E) or high wind (140 mph and up) areas: shape and height limits of A1.2. */
  high: z.strictObject({
    stemwallFt: n.nonnegative().optional(),
    /** Distance between braced wall lines over the diaphragm's length along them, the least and most. */
    diaphragmAspect: z.strictObject({ least: plus, most: plus }).optional(),
    diaphragmOffsetFt: n.nonnegative().optional(),
    braceLines: z.strictObject({ continuous: z.boolean(), offsetIn: n.nonnegative() }).optional(),
    /** The irregularities of A1.2.1, each looked for. Empty when there is none. */
    irregularities: z.strictObject({ found: z.array(words).max(10), source: words }).optional(),
    cantileverPastWalls: z.boolean().optional(),
  }).optional(),
  /** Thicknesses read from the standard's tables, against what is framed. */
  members: z.array(z.strictObject({ member: words, requiredMils: z.number().int().positive(), providedMils: z.number().int().positive(), source: words, designation: words.optional(), fyKsi: plus.optional(), /** Its top and bottom track, no thinner than the studs. */ trackMils: z.number().int().positive().optional() })).max(40).default([]),
  /** Sections chosen from lengths a table allows, as read by the engineer: the lightest long enough is proposed. */
  spans: z.array(z.strictObject({
    member: words, use: z.enum(["floor_joist", "ceiling_joist", "rafter", "header", "floor_opening_header"]), table: words, /** The row and column used: loads, spacing, bracing. */ row: words,
    spanFt: plus, continuous: z.boolean().default(false), /** Shortest bearing, and whether it is on an interior wall. */ bearing: z.strictObject({ lengthIn: plus, interior: z.boolean() }).optional(),
    allowed: z.array(z.strictObject({ designation: words, spanFt: plus })).min(1).max(30),
    provided: z.strictObject({ designation: words, fyKsi: plus }).optional(),
  })).max(40).default([]),
  /** Whether the building has steel floors and roof as well as walls. Bearing walls alone unless stated. */
  scope: z.array(z.enum(["walls", "floors", "roof"])).min(1).readonly().default(["walls"]),
  /** Framing the tables assume, each stated with where it is detailed. */
  details: z.partialRecord(z.enum(["stud_bracing", "track", "headers", "head_and_sill", "braced_walls", "hold_downs", "in_line_framing", "floor_to_foundation", "joist_bracing", "bearing_stiffeners", "floor_diaphragm", "wall_anchorage", "rafter_connections", "roof_diaphragm", "uplift_straps"]), words).default({}),
});
export type CfsPrescriptiveInput = z.input<typeof cfsPrescriptiveSchema>;

export interface CfsPrescriptiveRow { readonly item: string; readonly status: "inside" | "outside" | "not_stated"; readonly why: string; readonly clause: string }
export interface CfsPrescriptive { readonly rows: readonly CfsPrescriptiveRow[]; readonly verdict: "inside the limits" | "engineered design" | "not settled"; /** What is still to be stated, one line each. */ readonly missing: readonly string[]; readonly picks: readonly { readonly member: string; readonly lightest: string | null; readonly provided: string | null; readonly table: string }[] }

const FLOOR_DETAILS = { floor_to_foundation: ["Floor to foundation or wall connection", "D2"], joist_bracing: ["Joist bracing and blocking", "D5"], bearing_stiffeners: ["Bearing stiffeners at joist bearings", "D4"], floor_diaphragm: ["Floor diaphragm", "D9"] } as const;
const ROOF_DETAILS = { rafter_connections: ["Rafter to ceiling joist, ridge and wall connections", "F2 to F4"], roof_diaphragm: ["Roof and ceiling diaphragms", "F7"] } as const;
const HIGH_DETAILS = { wall_anchorage: ["Braced wall anchorage, chords and top track", "E11 to E13"] } as const;
const WIND_DETAILS = { uplift_straps: ["Uplift straps from rafter to foundation", "E2.1, E13.3, F8"] } as const;
/** Continuous joists the span tables leave out (D3, F2.1). */
const NOT_CONTINUOUS = { floor_joist: ["800S162-33", "1000S162-43"], ceiling_joist: ["350S162-33", "350S162-43", "550S162-33", "550S162-43", "800S162-43"] } as const;
const TABLE_CLAUSE = { floor_joist: "D3", ceiling_joist: "F2.1", rafter: "F3.1", header: "E7", floor_opening_header: "D7" } as const;

/** Whether a section is one the standard covers (Table A4-1) in steel its tables assume (A4.4). Null when it is. */
function notCovered(designation: string, fyKsi: number | undefined): string | null {
  const p = parseCfsDesignation(designation);
  if (!p.ok) return p.reason;
  const s = p.shape;
  if (s.kind !== "stud" || ![3.5, 5.5, 8, 10, 12].some((d) => Math.abs(d - s.depthIn) < 0.01) || s.flangeIn < 1.62 || s.flangeIn > 2) return `${s.designation} is not a size the standard covers: 3-1/2, 5-1/2, 8, 10 or 12 in deep with a flange of 1-5/8 to 2 in`;
  const grade = s.mils >= 54 ? 50 : 33;
  return fyKsi !== undefined && fyKsi < grade ? `${s.mils} mil steel is ${grade} ksi in the tables, not ${fyKsi}` : null;
}

const DETAILS = {
  stud_bracing: ["Stud bracing", "E4"], track: ["Track no thinner than the studs", "E3"], headers: ["Headers from the standard's tables", "E7"], head_and_sill: ["Head and sill track", "E7"],
  braced_walls: ["Braced walls and their length", "E8, E11 to E13"], hold_downs: ["Hold-downs and anchors", "E8, E11 to E13"], in_line_framing: ["Studs, joists and rafters in line", "C1"],
} as const;

export function checkCfsPrescriptive(i: z.output<typeof cfsPrescriptiveSchema>): CfsPrescriptive {
  const rows: CfsPrescriptiveRow[] = [];
  const at = "A1-1";
  const say = (item: string, status: CfsPrescriptiveRow["status"], why: string, clause: string) => { rows.push({ item, status, why, clause }); };
  const most = (item: string, v: number | undefined, limit: number, unit: string, clause = at) =>
    v === undefined ? say(item, "not_stated", "State it.", clause) : say(item, v <= limit + 1e-9 ? "inside" : "outside", `${+v.toFixed(2)} against ${+limit.toFixed(2)} ${unit}`, clause);
  const [floors, roof] = [i.scope.includes("floors"), i.scope.includes("roof")];
  const mph = i.wind ? Math.max(i.wind.mph, i.wind.equivalentMph ?? 0) : 0;
  const highWind = mph >= 140;
  const highSeismic = i.seismicCategory !== undefined && ["D0", "D1", "D2", "E"].includes(i.seismicCategory);
  most("Stories above grade", i.stories, 3, "stories");
  most("Story height", i.storyHeightFt, 11 + 7 / 12, "ft");
  most("Wall stud length", i.studLengthFt, 10, "ft");
  most("Mean roof height", i.meanRoofHeightFt, 33, "ft");
  most(`Wind speed, Exposure ${i.wind?.exposure ?? "not stated"}`, i.wind?.mph, i.wind?.exposure === "D" ? 166 : 180, "mph");
  most("Ground snow", i.groundSnowPsf, 70, "psf");
  rows.push(i.seismicCategory === undefined ? { item: "Seismic Design Category", status: "not_stated", why: "State it.", clause: at }
    : i.seismicCategory === "F" ? { item: "Seismic Design Category", status: "outside", why: "F is not covered", clause: at }
    : { item: "Seismic Design Category", status: "inside", why: highSeismic ? `${i.seismicCategory}: the limits for high seismic areas apply too` : i.seismicCategory, clause: at });
  most("Floor dead load", i.floorDeadPsf, 10, "psf");
  most("Floor live load", i.floorLivePsf, 40, "psf");
  // High seismic areas have their own dead load limits (A1-2), in place of the general ones.
  if (highSeismic) {
    most("Roof and ceiling dead load, high seismic area", i.roofDeadPsf, 25, "psf");
    most("Wall dead load, high seismic area", i.wallDeadPsf, 14, "psf");
    if (i.groundSnowPsf !== undefined && i.roofDeadPsf !== undefined) {
      if (i.roofDeadPsf > 15) most("Ground snow with a heavy roof, high seismic area", i.groundSnowPsf, 30, "psf");
      else if (i.groundSnowPsf > 30) say("Roof weight class", "inside", "More than 30 psf of snow: read the tables for a heavy weight roof", "A1.1");
    }
  } else {
    most("Roof dead load", i.roofDeadPsf, 12, "psf");
    most("Wall dead load", i.wallDeadPsf, 10, "psf");
  }
  if (i.cantileverIn !== undefined) most("Floor cantilever", i.cantileverIn, 24, "in");
  const steepest = highSeismic ? 6 : 12;
  rows.push(i.roofSlopePer12 === undefined ? { item: "Roof slope", status: "not_stated", why: "State it.", clause: at } : { item: "Roof slope", status: i.roofSlopePer12 >= 3 && i.roofSlopePer12 <= steepest ? "inside" : "outside", why: `${i.roofSlopePer12} in 12 against 3 to ${steepest} in 12`, clause: highSeismic ? "A1-2" : at });
  if (i.wind?.exposure === "D") say("Exposure D wind as Exposure C", i.wind.equivalentMph === undefined ? "not_stated" : i.wind.equivalentMph > i.wind.mph ? "inside" : "outside", i.wind.equivalentMph === undefined ? "Enter the equivalent speed Table A1-3 gives (wind.equivalentMph)." : `${i.wind.equivalentMph} mph in Exposure C, as read from Table A1-3`, "A1.1");
  if (i.braceLineSpacingFt !== undefined) most("Distance between braced wall lines", i.braceLineSpacingFt, 60, "ft", "E8.1.1");
  const opening = (item: string, o: { opening: number; building: number } | undefined, cap: number, clause: string) => { if (o) most(item, o.opening, Math.min(cap, o.building / 2), "ft", clause); };
  opening("Largest floor opening", i.floorOpeningFt, 12, "D7");
  opening("Largest roof or ceiling opening", i.roofOpeningFt, 8, "F5");
  if (roof) {
    if (i.roofLivePsf === undefined) say("Roof live load", "not_stated", "State it.", at);
    else say("Roof live load", i.roofLivePsf >= 16 && i.roofLivePsf <= 70 ? "inside" : "outside", `${i.roofLivePsf} against 16 to 70 psf`, at);
    most("Ceiling dead load", i.ceilingDeadPsf, 5, "psf");
    most(`Attic live load, ${i.atticLive?.storage ? "with" : "without"} storage`, i.atticLive?.psf, i.atticLive?.storage ? 20 : 10, "psf");
    most("Eave overhang", i.eaveOverhangIn, 24, "in");
    most("Rake overhang", i.rakeOverhangIn, 12, "in");
  }
  if (highSeismic || highWind) {
    const h = i.high ?? {};
    if (highSeismic) most("Stemwall height", h.stemwallFt, 4, "ft", "A1.2");
    if (!h.diaphragmAspect) say("Diaphragm aspect ratios", "not_stated", "State the least and most.", "A1.2");
    else say("Diaphragm aspect ratios", h.diaphragmAspect.least >= 0.25 && h.diaphragmAspect.most <= 4 ? "inside" : "outside", `${h.diaphragmAspect.least} to ${h.diaphragmAspect.most} against 0.25 to 4`, "A1.2");
    most("Diaphragm offsets in plan", h.diaphragmOffsetFt, 4, "ft", "A1.2");
    if (!h.braceLines) say("Braced wall lines run straight down to the foundation", "not_stated", "State it.", "A1.2");
    else say("Braced wall lines run straight down to the foundation", h.braceLines.continuous && h.braceLines.offsetIn === 0 ? "inside" : "outside", h.braceLines.continuous ? `offset ${h.braceLines.offsetIn} in` : "a line stops above the foundation", "A1.2");
    if (highSeismic) {
      if (!h.irregularities) say("Irregularities", "not_stated", "State which of the six of A1.2.1 were found, or none, and where that is worked out.", "A1.2.1");
      else say("Irregularities", h.irregularities.found.length ? "outside" : "inside", h.irregularities.found.length ? h.irregularities.found.join("; ") : `none, ${h.irregularities.source}`, "A1.2.1");
    }
    if (i.seismicCategory === "E") say("Floors cantilevered past exterior walls, Category E", h.cantileverPastWalls === undefined ? "not_stated" : h.cantileverPastWalls ? "outside" : "inside", h.cantileverPastWalls === undefined ? "State it." : h.cantileverPastWalls ? "not allowed" : "none", "A1.1");
  }
  if (!i.members.length) rows.push({ item: "Member thicknesses", status: "not_stated", why: "Enter what the standard's tables call for, with the table.", clause: "E3" });
  for (const m of i.members) rows.push({ item: m.member, status: m.providedMils >= m.requiredMils ? "inside" : "outside", why: `${m.providedMils} mil against ${m.requiredMils} mil from ${m.source}`, clause: "as entered" });
  for (const m of i.members) {
    const bad = m.designation ? notCovered(m.designation, m.fyKsi) : null;
    if (m.designation) say(`${m.member}: section and steel`, bad ? "outside" : "inside", bad ?? m.designation, "A4.3, A4.4");
    if (m.trackMils !== undefined) say(`${m.member}: track`, m.trackMils >= m.providedMils ? "inside" : "outside", `${m.trackMils} mil track on ${m.providedMils} mil studs`, "E3");
  }
  const picks: { member: string; lightest: string | null; provided: string | null; table: string }[] = [];
  for (const kind of ["floor_joist", "rafter", "ceiling_joist"] as const) {
    const wanted = kind === "floor_joist" ? floors : roof;
    if (wanted && !i.spans.some((x) => x.use === kind)) say(kind === "floor_joist" ? "Floor joist sizes" : kind === "rafter" ? "Rafter sizes" : "Ceiling joist sizes", "not_stated", "Enter the lengths the standard's table allows, with the table (spans).", TABLE_CLAUSE[kind]);
  }
  for (const x of i.spans) {
    const barred = x.continuous && (x.use === "floor_joist" || x.use === "ceiling_joist") ? (NOT_CONTINUOUS[x.use] as readonly string[]) : [];
    const usable = x.allowed.flatMap((a) => {
      const p = parseCfsDesignation(a.designation);
      return p.ok && !notCovered(a.designation, undefined) && !barred.includes(p.shape.designation) ? [{ name: p.shape.designation, spanFt: a.spanFt, area: cfsGross(p.shape).areaIn2 }] : [];
    });
    const lightest = usable.filter((a) => a.spanFt >= x.spanFt - 1e-9).sort((a, b) => a.area - b.area)[0]?.name ?? null;
    picks.push({ member: x.member, lightest, provided: x.provided?.designation ?? null, table: `${x.table}, ${x.row}` });
    const clause = TABLE_CLAUSE[x.use];
    if (!x.provided) say(x.member, lightest ? "not_stated" : "outside", lightest ? `${lightest} is the lightest that spans ${x.spanFt} ft in ${x.table}. State what is framed.` : `Nothing entered from ${x.table} spans ${x.spanFt} ft.`, clause);
    else {
      const p = parseCfsDesignation(x.provided.designation);
      const bad = notCovered(x.provided.designation, x.provided.fyKsi);
      const name = p.ok ? p.shape.designation : x.provided.designation;
      const row = usable.find((a) => a.name === name);
      if (bad) say(x.member, "outside", bad, "A4.3, A4.4");
      else if (barred.includes(name)) say(x.member, "outside", `The table does not apply to a continuous ${name}.`, clause);
      else if (!row) say(x.member, "not_stated", `Enter the length ${x.table} allows for ${name}.`, clause);
      else say(x.member, row.spanFt >= x.spanFt - 1e-9 ? "inside" : "outside", `${name} spans ${x.spanFt} ft, ${row.spanFt} ft allowed in ${x.table}, ${x.row}`, clause);
    }
    if (x.use === "floor_joist" || x.use === "ceiling_joist") {
      const least = x.use === "floor_joist" && x.bearing?.interior ? 3.5 : 1.5;
      if (!x.bearing) say(`${x.member}: bearing`, "not_stated", "State its shortest bearing.", clause);
      else say(`${x.member}: bearing`, x.bearing.lengthIn >= least ? "inside" : "outside", `${x.bearing.lengthIn} in against ${least} in at least`, clause);
    }
  }
  const details: Partial<Record<keyof typeof i.details, readonly [string, string]>> = { ...DETAILS, ...(floors ? FLOOR_DETAILS : {}), ...(roof ? ROOF_DETAILS : {}), ...(highSeismic || highWind ? HIGH_DETAILS : {}), ...(highWind ? WIND_DETAILS : {}) };
  for (const key of Object.keys(details) as (keyof typeof details)[]) {
    const where = i.details[key];
    const [item, clause] = details[key] ?? ["", ""];
    say(item, where ? "inside" : "not_stated", where ?? "State where it is detailed.", clause);
  }
  const verdict = rows.some((r) => r.status === "outside") ? "engineered design" : rows.some((r) => r.status === "not_stated") ? "not settled" : "inside the limits";
  return { rows, verdict, missing: rows.filter((r) => r.status === "not_stated").map((r) => `${r.item} (S230-19 ${r.clause}): ${r.why}`), picks };
}
