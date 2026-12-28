// SPDX-License-Identifier: Apache-2.0
import {
  dressedLumber, parseCfsDesignation, planWoodTrussRun, readWoodTruss, WOOD_TRUSS_CONFIGURATIONS, trussClassOf, woodTrussLayout, woodTrussPartType, woodTrussSeatMm,
  type TrussReactionCase, type WoodTrussConfiguration, type WoodTrussData, type WoodTrussRole,
} from "@permitzip/bim-pack-structural";
import { canonicalJson, elementsOfKind, unitSystemOf, type Command, type ModelState, type PartTypeElement } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorkingIfAny } from "./working";

/**
 * building.woodTruss / placeWoodTrusses / woodTrussData / setWoodTrussData: prefabricated wood trusses with metal connector
 * plates, entered from a truss shop drawing. The Structural add-on cuts the members and makes the part type
 * (`wood-truss*.ts`); this file reads the script's measures. Nothing here designs a truss: reactions, uplift and loads are
 * the supplier's, kept with their source, and what isn't given is left out.
 */

/** A size such as "2x6", or its dressed measures. */
export type WoodTrussLumber = string | {
  /** Nominal ("2x6"), dressed by PS 20; or any name, with `depth` and `thickness`. */
  readonly size: string;
  /** Species and grade as the drawing gives them ("SP No.2"). */
  readonly grade?: string;
  /** Its depth in the truss's elevation, when `size` isn't a nominal size. */
  readonly depth?: Measure;
  /** Its thickness across the truss, when `size` isn't a nominal size. */
  readonly thickness?: Measure;
  /** Laid flat, its wide face up, as in a floor truss of flat 2x4s ("4x2"). */
  readonly flat?: boolean;
};

export interface WoodTrussPoint { readonly x: Measure; readonly z: Measure }

export interface WoodTrussChordSpec {
  readonly id: string;
  readonly kind: "top" | "bottom";
  readonly from: string;
  readonly to: string;
  /** Instead of `lumber.topChord` / `lumber.bottomChord`. */
  readonly lumber?: WoodTrussLumber;
  /** How a free end is cut: `plumb` (default) or `square`. */
  readonly startCut?: "plumb" | "square";
  readonly endCut?: "plumb" | "square";
}

export interface WoodTrussWebSpec {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** Instead of `lumber.webs`. */
  readonly lumber?: WoodTrussLumber;
  /** Where the line between its points is: its `center` (default), or its `left` or `right` edge in the elevation (a level web's lower or upper edge). */
  readonly line?: "center" | "left" | "right";
}

export interface WoodTrussPlateSpec {
  /** The panel point it is at, or its centre as `{ x, z }`. At a chord's panel point its centre is on the middle of the chord's depth. */
  readonly at: string | WoodTrussPoint;
  /** Along `angleDeg`. */
  readonly length: Measure;
  /** Across it. */
  readonly width: Measure;
  /** Counter-clockwise from level in the elevation. Default 0. */
  readonly angleDeg?: number;
  /** Moves the centre from there. */
  readonly offset?: { readonly x?: Measure; readonly z?: Measure };
  /** Default `both`. */
  readonly face?: "both" | "front" | "back";
  /** The plate as the drawing calls it ("MT20"). */
  readonly type?: string;
  /** Default 1/16 in., for drawing only. */
  readonly thickness?: Measure;
}

export interface WoodTrussBearingSpec {
  /** Default `BRG1`, `BRG2`, … */
  readonly id?: string;
  /** From the truss's x = 0 to the bearing's left edge. */
  readonly from: Measure;
  readonly width: Measure;
  /** The seat's height in the truss's elevation. Default: the underside of the bottom chord there. */
  readonly elevation?: Measure;
  /** What it bears on, as the drawing says ("2x6 SP No.2"). */
  readonly support?: string;
  /** The supplier's reactions, forces. All need `source`. */
  readonly down?: Measure;
  readonly uplift?: Measure;
  readonly horizontal?: Measure;
  /**
   * The supplier's reactions one load case at a time, unfactored: down positive, uplift negative; horizontal positive
   * along the truss's x. The gravity load path carries these; `down` and `uplift` are the largest of the combinations.
   */
  readonly cases?: readonly { readonly case: TrussReactionCase; readonly vertical: Measure; readonly horizontal?: Measure }[];
}

export interface WoodTrussDesignLoads {
  /** Area loads such as units.of("area_load", 20, "psf"), as the drawing's design criteria give them. */
  readonly topLive?: Measure;
  readonly topSnow?: Measure;
  readonly topDead?: Measure;
  readonly bottomLive?: Measure;
  readonly bottomDead?: Measure;
  /** A velocity. */
  readonly wind?: Measure;
  readonly notes?: string;
}

export interface WoodTrussSpec {
  readonly mark: string;
  readonly span: Measure;
  /** A named shape, laid out from the sizes below. Leave it out to enter `points`, `chords` and `webs`. */
  readonly configuration?: WoodTrussConfiguration;
  /** Rise in 12 (6 is 6/12), or an angle. */
  readonly pitch?: number | Measure;
  /** Bottom of the bottom chord to the top of the top chord, at the end of the span. */
  readonly heel?: Measure;
  /** Level distance past the end of the span: both ends, or each. */
  readonly overhang?: Measure | { readonly left?: Measure; readonly right?: Measure };
  /** How many panels the bottom chord has (howe, scissor, mono, parallel_chord). */
  readonly panels?: number;
  /** scissor: the bottom chords' rise in 12, or an angle. */
  readonly bottomPitch?: number | Measure;
  /** parallel_chord: bottom of the bottom chord to the top of the top chord. */
  readonly depth?: Measure;
  /** attic: the clear room. */
  readonly room?: { readonly width: Measure; readonly height: Measure };

  /** Panel points by name: x from the left end of the span, z up from the underside of the bottom chord there. A chord's points are on its outside edge. */
  readonly points?: Readonly<Record<string, WoodTrussPoint>>;
  readonly chords?: readonly WoodTrussChordSpec[];
  readonly webs?: readonly WoodTrussWebSpec[];

  readonly lumber: { readonly topChord: WoodTrussLumber; readonly bottomChord: WoodTrussLumber; readonly webs?: WoodTrussLumber };
  /** Lumber of single members of a named shape by id, e.g. { W1: "2x6" }. */
  readonly members?: Readonly<Record<string, WoodTrussLumber>>;
  /** Default 1. */
  readonly plies?: number;
  readonly plates?: readonly WoodTrussPlateSpec[];
  readonly bearings: readonly WoodTrussBearingSpec[];
  readonly designLoads?: WoodTrussDesignLoads;
  readonly supplier?: { readonly name?: string; readonly job?: string; readonly drawing?: string; readonly revision?: string; readonly date?: string };
  /** Where the reactions and loads were read ("Truss drawing T1, rev. 2"). Needed with any of them. */
  readonly source?: string;
  /** How many the supplier ships. */
  readonly quantity?: number;
  readonly spacing?: Measure;
  /** The truss type's id. Give an existing one to change that truss and every one placed. */
  readonly id?: string;
}

/**
 * building.steelTruss: the same shop drawing with cold-formed steel sections in place of lumber. A steel truss has no
 * connector plates here, and how its members are fastened to each other stays on the supplier's drawing.
 */
export interface SteelTrussSpec extends Omit<WoodTrussSpec, "lumber" | "members" | "plates" | "chords" | "webs"> {
  /** C-sections by their designations ("350S162-43"). */
  readonly sections: { readonly topChord: string; readonly bottomChord: string; readonly webs?: string };
  /** Sections of single members of a named shape by id, e.g. { W1: "350S162-54" }. */
  readonly members?: Readonly<Record<string, string>>;
  readonly chords?: readonly (Omit<WoodTrussChordSpec, "lumber"> & { readonly section?: string })[];
  readonly webs?: readonly (Omit<WoodTrussWebSpec, "lumber"> & { readonly section?: string })[];
}

export interface WoodTrussMemberInfo {
  readonly id: string;
  readonly role: WoodTrussRole;
  readonly size: string;
  readonly grade?: string;
  /** The stock it is cut from. */
  readonly length: Measure;
}

export interface WoodTrussInfo {
  /** The truss's part type: pass it to `building.placeWoodTrusses` or `equipment.place`. */
  readonly type: string;
  readonly mark: string;
  /** Every member of one ply, ends cut. */
  readonly members: readonly WoodTrussMemberInfo[];
  /** What to check against the drawing. */
  readonly warnings: readonly string[];
}

export interface WoodTrussRecord extends WoodTrussInfo {
  /** Everything stored for it, in millimetres, newtons and pascals. Change a copy and pass it to `building.setWoodTrussData`. */
  readonly data: WoodTrussData;
}

export interface PlaceWoodTrussesSpec {
  /** The truss type (`building.woodTruss(…).type`). */
  readonly truss: string;
  readonly level: string;
  /** The first truss's x = 0 on plan, on the middle of its thickness. */
  readonly at: PlanPoint;
  /** The way its span runs from there, counter-clockwise from +x. Default 0. */
  readonly rotationDeg?: number;
  /** The seat (the top of the plate) over the level. */
  readonly height: Measure;
  /** Default 1. */
  readonly count?: number;
  /** Centre to centre. Default the truss's own `spacing`. */
  readonly spacing?: Measure;
  /** Which side of the first truss the others stand on, looking along the span. Default `left`. */
  readonly side?: "left" | "right";
  /** Ids are `<id>-1`, `<id>-2`, … */
  readonly id?: string;
}

const TRUSS_OPTIONS = knownOptionKeys<WoodTrussSpec>({
  mark: true, span: true, configuration: true, pitch: true, heel: true, overhang: true, panels: true, bottomPitch: true, depth: true, room: true,
  points: true, chords: true, webs: true, lumber: true, members: true, plies: true, plates: true, bearings: true, designLoads: true, supplier: true,
  source: true, quantity: true, spacing: true, id: true,
});
const RUN_OPTIONS = knownOptionKeys<PlaceWoodTrussesSpec>({ truss: true, level: true, at: true, rotationDeg: true, height: true, count: true, spacing: true, side: true, id: true });
const STEEL_TRUSS_OPTIONS = knownOptionKeys<SteelTrussSpec>({
  mark: true, span: true, configuration: true, pitch: true, heel: true, overhang: true, panels: true, bottomPitch: true, depth: true, room: true,
  points: true, chords: true, webs: true, sections: true, members: true, plies: true, bearings: true, designLoads: true, supplier: true,
  source: true, quantity: true, spacing: true, id: true,
});
const PLATE_OPTIONS = knownOptionKeys<WoodTrussPlateSpec>({ at: true, length: true, width: true, angleDeg: true, offset: true, face: true, type: true, thickness: true });
const BEARING_OPTIONS = knownOptionKeys<WoodTrussBearingSpec>({ id: true, from: true, width: true, elevation: true, support: true, down: true, uplift: true, horizontal: true, cases: true });
const LOAD_OPTIONS = knownOptionKeys<WoodTrussDesignLoads>({ topLive: true, topSnow: true, topDead: true, bottomLive: true, bottomDead: true, wind: true, notes: true });

const MAX_RUN = 500;

type Fail = (message: string) => never;
const failing = (helper: string): Fail => (message) => { throw new ScriptRunError(`${helper}: ${message}`); };

function read(m: Measure, kind: Measure["kind"], unit: Parameters<typeof measureIn>[1], what: string, example: string, fail: Fail): number {
  if (m.kind !== kind) return fail(`${what} is ${example}; the value given is a ${m.kind.replace(/_/g, " ")}.`);
  const v = measureIn(m, unit);
  return Number.isFinite(v) ? v : fail(`${what} is not a number.`);
}
const mm = (m: Measure, what: string, fail: Fail) => read(m, "length", "mm", what, "a length such as units.in(6)", fail);
const newtons = (m: Measure, what: string, fail: Fail) => read(m, "force", "N", what, 'a force such as units.of("force", 1200, "lbf")', fail);
const pascals = (m: Measure, what: string, fail: Fail) => read(m, "area_load", "Pa", what, 'an area load such as units.of("area_load", 20, "psf")', fail);

/** `{ key: value }`, or nothing when it wasn't given. */
const given = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } => (value === undefined ? {} : { [key]: value } as { [P in K]?: V });

function slope(p: number | Measure | undefined, what: string, fail: Fail): { readonly rise: number; readonly text: string } | undefined {
  if (p === undefined) return undefined;
  if (typeof p === "number") return Number.isFinite(p) && p >= 0 ? { rise: p / 12, text: `${p}/12` } : fail(`${what} is the rise in 12 (6 for 6/12), or an angle.`);
  const deg = read(p, "angle", "deg", what, "the rise in 12 (6 for 6/12), or an angle", fail);
  return deg >= 0 && deg < 85 ? { rise: Math.tan((deg * Math.PI) / 180), text: `${Math.round(deg * 100) / 100}°` } : fail(`${what} must be from 0 to 85 degrees.`);
}

interface Stock { size: string; depthMm: number; thicknessMm: number; grade?: string; steel?: { flangeMm: number; thicknessMm: number; lipMm: number } }
/** A C-section lying with its web in the elevation: its web is the depth, and its flange the thickness across the truss. */
function sectionOf(designation: string, what: string, fail: Fail): Stock {
  const read = parseCfsDesignation(designation);
  if (!read.ok) return fail(`${what}: ${read.reason}`);
  const s = read.shape;
  if (s.kind !== "stud") return fail(`${what}: ${s.designation} is a ${s.kind}. Give a lipped C-section, such as 350S162-43.`);
  return { size: s.designation, depthMm: s.webIn * 25.4, thicknessMm: s.flangeIn * 25.4, steel: { flangeMm: s.flangeIn * 25.4, thicknessMm: s.thicknessIn * 25.4, lipMm: s.lipIn * 25.4 } };
}
function lumberOf(l: WoodTrussLumber, what: string, fail: Fail, steel: boolean): Stock {
  if (steel) return typeof l === "string" ? sectionOf(l, what, fail) : fail(`${what} is a section's designation, such as "350S162-43".`);
  const spec = typeof l === "string" ? { size: l } : l;
  const nominal = dressedLumber(spec.size);
  const depth = spec.depth ? mm(spec.depth, `${what} depth`, fail) : nominal?.widthMm;
  const thickness = spec.thickness ? mm(spec.thickness, `${what} thickness`, fail) : nominal?.thicknessMm;
  if (depth === undefined || thickness === undefined) return fail(`${what} "${spec.size}" isn't a nominal lumber size such as "2x6". Give its \`depth\` and \`thickness\` too.`);
  const turned = spec.flat === true;
  return { size: turned ? `${spec.size} flat` : spec.size, depthMm: turned ? thickness : depth, thicknessMm: turned ? depth : thickness, ...given("grade", spec.grade) };
}

function dataOf(spec: WoodTrussSpec, fail: Fail, steel = false): WoodTrussData {
  const spanMm = mm(spec.span, "span", fail);
  const pitch = slope(spec.pitch, "pitch", fail);
  const heelMm = spec.heel ? mm(spec.heel, "heel", fail) : undefined;
  const thicknesses = new Map<number, string>();
  const lumber = (l: WoodTrussLumber, what: string) => {
    const { thicknessMm, ...rest } = lumberOf(l, what, fail, steel);
    if (![...thicknesses.keys()].some((t) => Math.abs(t - thicknessMm) < 0.1)) thicknesses.set(thicknessMm, rest.size);
    return rest;
  };
  const chordLumber = (c: Pick<WoodTrussChordSpec, "id" | "kind" | "lumber">) => lumber(c.lumber ?? spec.members?.[c.id] ?? (c.kind === "top" ? spec.lumber.topChord : spec.lumber.bottomChord), `Chord ${c.id}`);
  const webLumber = (w: Pick<WoodTrussWebSpec, "id" | "lumber">) => {
    const l = w.lumber ?? spec.members?.[w.id] ?? spec.lumber.webs;
    return l === undefined ? fail(steel ? `web ${w.id} has no section. Give \`sections.webs\`, or the web's own \`section\`.` : `web ${w.id} has no size. Give \`lumber.webs\`, or the web's own \`lumber\`.`) : lumber(l, `Web ${w.id}`);
  };

  let points: Record<string, [number, number]> = {};
  let chords: WoodTrussData["chords"];
  let webs: WoodTrussData["webs"];
  const configuration = spec.configuration;
  if (configuration !== undefined) {
    if (!WOOD_TRUSS_CONFIGURATIONS.includes(configuration)) return fail(`there is no configuration "${String(configuration)}". Use ${WOOD_TRUSS_CONFIGURATIONS.join(", ")}, or enter \`points\`, \`chords\` and \`webs\`.`);
    if (spec.points || spec.chords || spec.webs) return fail("give either a `configuration` or `points`, `chords` and `webs`, not both.");
    const over = spec.overhang;
    const [left, right] = over === undefined ? [undefined, undefined] : "kind" in over ? [over, over] : [over.left, over.right];
    const bottomPitch = slope(spec.bottomPitch, "bottomPitch", fail);
    const layout = woodTrussLayout({
      configuration, spanMm,
      ...given("slope", pitch?.rise), ...given("bottomSlope", bottomPitch?.rise), ...given("heelMm", heelMm),
      ...given("depthMm", spec.depth ? mm(spec.depth, "depth", fail) : undefined),
      ...given("overhangLeftMm", left ? mm(left, "overhang", fail) : undefined), ...given("overhangRightMm", right ? mm(right, "overhang", fail) : undefined),
      ...given("panels", spec.panels),
      ...given("room", spec.room ? { widthMm: mm(spec.room.width, "room width", fail), heightMm: mm(spec.room.height, "room height", fail) } : undefined),
      bottomChordDepthMm: lumberOf(spec.lumber.bottomChord, "The bottom chord", fail, steel).depthMm,
    });
    if ("problem" in layout) return fail(layout.problem);
    points = layout.points;
    const ids = [...layout.chords, ...layout.webs].map((m) => m.id);
    const stray = Object.keys(spec.members ?? {}).find((id) => !ids.includes(id));
    if (stray !== undefined) return fail(`\`members\` names "${stray}", which this truss doesn't have. Its members are ${ids.join(", ")}.`);
    chords = layout.chords.map((c) => ({ ...c, ...chordLumber(c) }));
    webs = layout.webs.map((w) => ({ ...w, ...webLumber(w) }));
  } else {
    if (!spec.points || !spec.chords) return fail("give a `configuration`, or the drawing's own `points`, `chords` and `webs`.");
    const only = (["overhang", "panels", "bottomPitch", "depth", "room", "members"] as const).find((k) => spec[k] !== undefined);
    if (only) return fail(`\`${only}\` belongs to a named \`configuration\`. With \`points\`, the points and members say it.`);
    points = Object.fromEntries(Object.entries(spec.points).map(([name, p]) => [name, [mm(p.x, `Point ${name} x`, fail), mm(p.z, `Point ${name} z`, fail)]]));
    chords = spec.chords.map((c) => ({ id: c.id, kind: c.kind, from: c.from, to: c.to, ...chordLumber(c), ...given("startCut", c.startCut), ...given("endCut", c.endCut) }));
    webs = (spec.webs ?? []).map((w) => ({ id: w.id, from: w.from, to: w.to, ...webLumber(w), ...given("line", w.line) }));
  }
  // A steel ply is as thick as its widest flange, and its members' webs are flush at the front.
  const [plyThicknessMm] = steel ? [Math.max(...thicknesses.keys())] : thicknesses.keys();
  if (plyThicknessMm === undefined) return fail("the truss has no members.");
  if (!steel && thicknesses.size > 1) return fail(`every member of a ply has one thickness, but ${[...thicknesses].map(([t, size]) => `${size} is ${Math.round((t / 25.4) * 1000) / 1000} in.`).join(" and ")}. Check the sizes, or lay the flat ones with \`flat: true\`.`);

  const at = (name: string): [number, number] => (Object.hasOwn(points, name) ? points[name] : undefined) ?? fail(`a plate is at panel point "${name}", which the truss doesn't have. Its points are ${Object.keys(points).join(", ")}.`);
  const plates = (spec.plates ?? []).map((p) => {
    assertKnownOptions(p, PLATE_OPTIONS, "building.woodTruss plate");
    let x: number, z: number;
    if (typeof p.at === "string") {
      const name = p.at;
      [x, z] = at(name);
      const on = chords.filter((c) => c.from === name || c.to === name);
      const under = on.length > 0 ? on : chords.filter((c) => {
        const [a, b] = [at(c.from), at(c.to)];
        const [lo, hi] = a[0] <= b[0] ? [a, b] : [b, a];
        return x >= lo[0] && x <= hi[0] && Math.abs(lo[1] + ((hi[1] - lo[1]) * (x - lo[0])) / (hi[0] - lo[0]) - z) < 3.2;
      });
      const c = under[0];
      if (c) z += ((c.kind === "top" ? -1 : 1) * c.depthMm) / 2;
    } else {
      x = mm(p.at.x, "plate x", fail);
      z = mm(p.at.z, "plate z", fail);
    }
    return {
      xMm: x + (p.offset?.x ? mm(p.offset.x, "plate offset x", fail) : 0), zMm: z + (p.offset?.z ? mm(p.offset.z, "plate offset z", fail) : 0),
      lengthMm: mm(p.length, "plate length", fail), widthMm: mm(p.width, "plate width", fail), angleDeg: p.angleDeg ?? 0,
      face: p.face ?? "both" as const, thicknessMm: p.thickness ? mm(p.thickness, "plate thickness", fail) : 25.4 / 16,
      ...given("at", typeof p.at === "string" ? p.at : undefined), ...given("type", p.type),
    };
  });

  const bearings = spec.bearings.map((b, i) => {
    assertKnownOptions(b, BEARING_OPTIONS, "building.woodTruss bearing");
    const id = b.id ?? `BRG${i + 1}`;
    const fromMm = mm(b.from, `Bearing ${id} from`, fail), widthMm = mm(b.width, `Bearing ${id} width`, fail);
    return {
      id, fromMm, widthMm,
      // Off the bottom chord there is no underside to read: the check that follows says where the span runs.
      elevationMm: b.elevation ? mm(b.elevation, `Bearing ${id} elevation`, fail) : woodTrussSeatMm({ chords, points }, fromMm, widthMm) ?? 0,
      ...given("support", b.support),
      ...given("downN", b.down ? newtons(b.down, `Bearing ${id} down`, fail) : undefined),
      ...given("upliftN", b.uplift ? newtons(b.uplift, `Bearing ${id} uplift`, fail) : undefined),
      ...given("horizontalN", b.horizontal ? newtons(b.horizontal, `Bearing ${id} horizontal`, fail) : undefined),
      ...given("cases", b.cases?.map((c) => ({ case: c.case, verticalN: newtons(c.vertical, `Bearing ${id} ${c.case} vertical`, fail), ...given("horizontalN", c.horizontal ? newtons(c.horizontal, `Bearing ${id} ${c.case} horizontal`, fail) : undefined) }))),
    };
  });
  const l = spec.designLoads;
  if (l) assertKnownOptions(l, LOAD_OPTIONS, "building.woodTruss designLoads");
  const designLoads = l && {
    ...given("topLivePa", l.topLive ? pascals(l.topLive, "topLive", fail) : undefined), ...given("topSnowPa", l.topSnow ? pascals(l.topSnow, "topSnow", fail) : undefined),
    ...given("topDeadPa", l.topDead ? pascals(l.topDead, "topDead", fail) : undefined), ...given("bottomLivePa", l.bottomLive ? pascals(l.bottomLive, "bottomLive", fail) : undefined),
    ...given("bottomDeadPa", l.bottomDead ? pascals(l.bottomDead, "bottomDead", fail) : undefined),
    ...given("windMps", l.wind ? read(l.wind, "velocity", "m/s", "wind", 'a velocity such as units.of("velocity", 115, "mph")', fail) : undefined),
    ...given("notes", l.notes),
  };
  return {
    schema: 1, mark: spec.mark, ...(steel ? { material: "steel" as const } : {}), configuration: configuration ?? "explicit",
    plies: spec.plies ?? 1, plyThicknessMm, spanMm, ...given("pitch", pitch?.text), ...given("slope", pitch?.rise), ...given("heelMm", heelMm),
    points, chords, webs, plates, bearings,
    ...given("designLoads", designLoads), ...given("supplier", spec.supplier), ...given("source", spec.source), ...given("quantity", spec.quantity),
    ...given("spacingMm", spec.spacing ? mm(spec.spacing, "spacing", fail) : undefined),
  };
}

function info(type: string, data: Pick<WoodTrussData, "mark">, shape: { readonly members: readonly { readonly id: string; readonly role: WoodTrussRole; readonly size: string; readonly grade?: string; readonly lengthMm: number }[]; readonly warnings: readonly string[] }): WoodTrussInfo {
  return {
    type, mark: data.mark, warnings: shape.warnings,
    members: shape.members.map((m) => ({ id: m.id, role: m.role, size: m.size, ...given("grade", m.grade), length: { kind: "length", value: m.lengthMm / 1000 } })),
  };
}

const existingType = (ctx: ScriptContext, id: string): PartTypeElement | undefined => {
  const el = onWorkingIfAny(ctx, (model: ModelState) => model.elements[id]) ?? ctx.model.find(id);
  return el?.kind === "part_type" ? el : undefined;
};

function save(ctx: ScriptContext, id: string, data: WoodTrussData, fail: Fail): WoodTrussInfo {
  const stated = data.bearings.some((b) => b.downN !== undefined || b.upliftN !== undefined || b.horizontalN !== undefined || (b.cases?.length ?? 0) > 0) || Object.keys(data.designLoads ?? {}).length > 0;
  if (stated && !data.source) return fail("reactions and design loads need `source`: the drawing they were read from. They are the supplier's; this tool calculates none.");
  const made = woodTrussPartType(data, onWorkingIfAny(ctx, unitSystemOf));
  if (!made.ok) return fail(`${data.mark} can't be made. ${made.problems.join(" ")}`);
  const before = existingType(ctx, id);
  // Saving the same truss again is no change.
  if (!before || canonicalJson(before.definition) !== canonicalJson(made.definition))
    ctx.edit({ type: "save_part_types", label: `${data.material === "steel" ? "Steel" : "Wood"} truss ${data.mark}`, types: [{ typeId: id, definition: made.definition }] });
  return info(id, data, made.shape);
}

function trussOf(ctx: ScriptContext, id: string, fail: Fail): { readonly type: PartTypeElement; readonly record: Extract<ReturnType<typeof readWoodTruss>, { ok: true }> } {
  const el = onWorkingIfAny(ctx, (model: ModelState) => model.elements[id]) ?? ctx.model.find(id);
  if (!el) return fail(`${id} isn't in the model.`);
  const type = el.kind === "part" ? existingType(ctx, el.typeId) : el.kind === "part_type" ? el : undefined;
  if (!type) return fail(`${id} is ${el.kind === "part" ? "a part whose type isn't in this read" : `a ${el.kind.replace(/_/g, " ")}`}, not a wood truss.`);
  const record = readWoodTruss(type.definition);
  return record.ok ? { type, record } : fail(record.problem);
}

export function woodTruss(ctx: ScriptContext, spec: WoodTrussSpec): WoodTrussInfo {
  const fail = failing("building.woodTruss");
  assertKnownOptions(spec, TRUSS_OPTIONS, "building.woodTruss");
  return save(ctx, spec.id ?? ctx.id("wood-truss"), dataOf(spec, fail), fail);
}

export function steelTruss(ctx: ScriptContext, spec: SteelTrussSpec): WoodTrussInfo {
  const fail = failing("building.steelTruss");
  assertKnownOptions(spec, STEEL_TRUSS_OPTIONS, "building.steelTruss");
  const { sections, chords, webs, ...rest } = spec;
  const own = <T extends { readonly section?: string }>({ section, ...m }: T) => ({ ...m, ...given("lumber", section) });
  return save(ctx, spec.id ?? ctx.id("steel-truss"), dataOf({ ...rest, lumber: sections, ...(chords ? { chords: chords.map(own) } : {}), ...(webs ? { webs: webs.map(own) } : {}) }, fail, true), fail);
}

export function woodTrussData(ctx: ScriptContext, id: string): WoodTrussRecord {
  const { type, record } = trussOf(ctx, id, failing("building.woodTrussData"));
  const changed = record.changedByHand;
  const warnings = [
    ...record.shape.warnings,
    ...(changed.length > 0 ? [`${changed.join(", ")} ${changed.length === 1 ? "was" : "were"} changed by hand on the type, so schedules no longer match the truss's data. Save the data again with building.setWoodTrussData to correct ${changed.length === 1 ? "it" : "them"}.`] : []),
  ];
  // A copy: the stored data is shared by every reader.
  return { ...info(type.id, record.data, { ...record.shape, warnings }), data: structuredClone(record.data) };
}

export function setWoodTrussData(ctx: ScriptContext, id: string, data: WoodTrussData): WoodTrussInfo {
  const fail = failing("building.setWoodTrussData");
  return save(ctx, trussOf(ctx, id, fail).type.id, data, fail);
}

export function placeWoodTrusses(ctx: ScriptContext, spec: PlaceWoodTrussesSpec): readonly string[] {
  const fail = failing("building.placeWoodTrusses");
  assertKnownOptions(spec, RUN_OPTIONS, "building.placeWoodTrusses");
  const { type, record } = trussOf(ctx, spec.truss, fail);
  const count = spec.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > MAX_RUN) return fail(`\`count\` is a whole number from 1 to ${MAX_RUN}.`);
  const spacingMm = spec.spacing ? mm(spec.spacing, "spacing", fail) : record.data.spacingMm;
  if (count > 1 && spacingMm === undefined) return fail(`${record.data.mark} has no spacing of its own. Give \`spacing\`, centre to centre.`);
  const thick = record.data.plies * record.data.plyThicknessMm;
  if (count > 1 && (spacingMm ?? 0) < thick) return fail(`trusses ${Math.round(((spacingMm ?? 0) / 25.4) * 100) / 100} in. apart overlap: each is ${Math.round((thick / 25.4) * 100) / 100} in. thick. Give a wider \`spacing\`, or more \`plies\` for a girder.`);
  const prefix = spec.id ?? ctx.id("truss");
  const ids = Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);
  const commands: Command[] = planWoodTrussRun({
    typeId: type.id, ids, levelId: levelOf(ctx, spec.level), at: { x: mm(spec.at.x, "at x", fail), y: mm(spec.at.y, "at y", fail) },
    spanDeg: spec.rotationDeg ?? 0, spacingMm: spacingMm ?? 0, toward: spec.side ?? "left", heightMm: mm(spec.height, "height", fail), classId: trussClassOf(record.data),
  });
  for (const command of commands) ctx.edit(command);
  const quantity = record.data.quantity;
  const placed = quantity === undefined ? undefined : onWorkingIfAny(ctx, (model) => elementsOfKind(model.elements, "part").filter((p) => p.typeId === type.id).length);
  if (quantity !== undefined && placed !== undefined && placed > quantity) ctx.report(`Warning: more ${record.data.mark} trusses than the supplier ships`, `${placed} are placed, and the supplier's quantity is ${quantity}.`);
  return ids;
}
