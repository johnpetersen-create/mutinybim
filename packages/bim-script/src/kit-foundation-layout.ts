// SPDX-License-Identifier: Apache-2.0
import {
  isUntouchedModelFoundationType, planFoundationRetype, checkFoundation, checkJunctions, checkStems, foundationCheckStale, foundationInputs, junctionOf, stemPieces, footingInItsFrame, outlineCornersText, differentialSettlement, FOOTING_BUTTS_KEY, FOOTING_OUTLINE_KEY, FOUNDATION_ALSO_KEY, FOUNDATION_FOR_KEY, FOUNDATION_PART_KEY, FOUNDATION_WITH_KEY, foundationCheckValues, foundationForOf, foundationLoadsFrom, STRUCT_STEM_WALL_CLASS, structuralLoadingStandardOfRecord, WALL_SUPPORT_KEY, foundationColumnOf, foundationDesignSchema, foundationWallOf, occupiedFindings, planFoundation, wallKindOf,
  type FoundationCheck, type FoundationColumn, type FoundationDesign, type FoundationDesignRead, type FoundationFinding, type FoundationPlan, type FoundationPlanInputs, type HostLoad, type JunctionCheck, type StemCheck, type OutlineCorner, type PlannedJoint, type PlannedPad, type PlannedStrip,
} from "@permitzip/bim-pack-structural";
import { levelOf as levelOfElement, type BimElement, type Command, type Vec2 } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { units } from "./define";
import { building } from "./kit-building";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking, sliceOf } from "./working";
import { ScriptReadError, sliceHoldsAll } from "./slice";

/**
 * structural.foundationPlan / layFoundation: a house's footings under the
 * walls and columns the engineer names. The plan changes nothing; laying it
 * makes ordinary footings, stem walls and pedestals. A wall not named gets
 * nothing, and every size and elevation is stated.
 */

export interface FoundationWallSpec {
  /** A wall you say bears. */
  readonly wall: string;
  /** What the plan calls it. Left out, its mark or id. */
  readonly name?: string;
  /** Its strip footing. `top` is an elevation above the project's zero. `end` is how far the strip runs past a free end; left out, as far as past the wall's sides. */
  readonly strip: { readonly width: Measure; readonly thickness: Measure; readonly top: Measure; readonly end?: Measure; /** Where a lower strip meets it: how thick the leg that steps down to that strip is, along this wall. */ readonly leg?: Measure; readonly mark?: string; readonly typeId?: string };
  /** The concrete wall between the strip and the wall above. */
  readonly stem?: { readonly thickness: Measure; readonly mark?: string; readonly fc?: Measure; readonly reinforcementNotes?: string };
}
export interface FoundationColumnSpec {
  readonly column: string;
  readonly name?: string;
  /** Its pad, or "on_strip" to stand it on a named wall's strip. */
  readonly pad: "on_strip" | { readonly width: Measure; readonly depth?: Measure; readonly thickness: Measure; readonly top: Measure; readonly mark?: string; readonly typeId?: string } | { /** Its corners about the column, turned with it, where it isn't a rectangle. */ readonly outline: readonly { readonly x: Measure; readonly y: Measure }[]; readonly thickness: Measure; readonly top: Measure; readonly mark?: string; readonly typeId?: string };
  readonly pedestal?: { readonly width: Measure; readonly depth?: Measure; readonly round?: boolean; readonly mark?: string };
}
type RectPad = Extract<FoundationColumnSpec["pad"], { readonly width: Measure }>;
/** One pad under two or more columns in a line, centered between the outer two unless shifted along that line. */
export interface CombinedPadSpec {
  readonly columns: readonly { readonly column: string; readonly name?: string; readonly pedestal?: FoundationColumnSpec["pedestal"] }[];
  /** `width` runs along the columns. */
  readonly pad: RectPad;
  readonly shift?: Measure;
}
export interface FoundationSpec {
  /** The level the footings are drawn on. */
  readonly level: string;
  readonly walls?: readonly FoundationWallSpec[];
  readonly columns?: readonly FoundationColumnSpec[];
  readonly combined?: readonly CombinedPadSpec[];
  /**
   * Soil, bars and loads. Left out, nothing is checked for strength. `transfer` names a structural.gravityTransfer that brings each
   * wall's and column's loads down; `loads` then states only what it doesn't carry (each wall's own weight, wind, seismic), and is added to it.
   */
  readonly design?: FoundationDesign & { readonly transfer?: string };
  /** For layFoundation: the footings, stem walls and pedestals already laid for these walls and columns take the new layout. Footings keep their ids and tags. */
  readonly replace?: boolean;
}
export interface FoundationInfo {
  /** Nothing stands in the way of laying it. */
  readonly complete: boolean;
  /** Loads the gravity transfer brings, with the members they come from. Line loads in lb/ft (lb on a column), point loads in lb. */
  readonly demands: readonly HostLoad[];
  /** Concrete that makes the steps. */
  readonly legs: readonly { readonly wall: string; readonly kind: "leg" | "infill"; readonly lengthMm: number; readonly thicknessMm: number; readonly topMm: number; readonly volumeMm3: number }[];
  /** How far apart two footings settle, steepest first, when their settlements are worked out. */
  readonly differential: readonly { readonly between: readonly [string, string]; readonly inches: number; readonly overFt: number }[];
  readonly strips: readonly { readonly wall: string; readonly lengthMm: number; readonly widthMm: number; readonly thicknessMm: number; readonly topMm: number; readonly buttsTo: readonly string[]; readonly volumeMm3: number }[];
  readonly stems: readonly { readonly wall: string; readonly lengthMm: number; readonly heightMm: number; readonly thicknessMm: number }[];
  readonly pads: readonly { readonly column: string; readonly carries: readonly string[]; readonly widthMm: number; readonly depthMm: number; readonly thicknessMm: number; readonly topMm: number; readonly volumeMm3: number }[];
  readonly pedestals: readonly { readonly column: string; readonly heightMm: number }[];
  readonly joints: readonly PlannedJoint[];
  /** Concrete, with every shared corner counted once. */
  readonly concreteMm3: FoundationPlan["concreteMm3"];
  readonly checks: readonly FoundationCheck[];
  /** Each stem wall as a wall: what its fill does to it, its bars, and what holds its top. */
  readonly stemChecks: readonly StemCheck[];
  /** The bars at each junction, step and pad, and how much steel they add. */
  readonly junctions: readonly JunctionCheck[];
  /** Footings and stem walls already laid here whose kept check no longer holds, against this design where one is given. */
  readonly outOfDate: readonly { readonly host: string; readonly element: string; readonly why: string }[];
  readonly findings: readonly FoundationFinding[];
}
export interface LaidFoundation extends FoundationInfo {
  /** What was made, by the wall or column it is under. */
  readonly made: { readonly strips: Readonly<Record<string, string>>; /** A curved wall's stem is straight pieces along the curve: `stems` has the first, `curvedStems` all of them. */ readonly stems: Readonly<Record<string, string>>; readonly curvedStems: Readonly<Record<string, readonly string[]>>; readonly pads: Readonly<Record<string, string>>; readonly pedestals: Readonly<Record<string, string>>; readonly legs: readonly string[] };
}

const SPEC = knownOptionKeys<FoundationSpec>({ level: true, walls: true, columns: true, combined: true, design: true, replace: true });
const COMBINED = knownOptionKeys<CombinedPadSpec>({ columns: true, pad: true, shift: true });
const COMBINED_COLUMN = knownOptionKeys<CombinedPadSpec["columns"][number]>({ column: true, name: true, pedestal: true });
const WALL = knownOptionKeys<FoundationWallSpec>({ wall: true, name: true, strip: true, stem: true });
const STRIP = knownOptionKeys<FoundationWallSpec["strip"]>({ width: true, thickness: true, top: true, end: true, leg: true, mark: true, typeId: true });
const STEM = knownOptionKeys<NonNullable<FoundationWallSpec["stem"]>>({ thickness: true, mark: true, fc: true, reinforcementNotes: true });
const COLUMN = knownOptionKeys<FoundationColumnSpec>({ column: true, name: true, pad: true, pedestal: true });
const PAD = knownOptionKeys<RectPad>({ width: true, depth: true, thickness: true, top: true, mark: true, typeId: true });
const SHAPED_PAD = knownOptionKeys<Exclude<FoundationColumnSpec["pad"], string | RectPad>>({ outline: true, thickness: true, top: true, mark: true, typeId: true });
const PEDESTAL = knownOptionKeys<NonNullable<FoundationColumnSpec["pedestal"]>>({ width: true, depth: true, round: true, mark: true });

const CONCRETE_PCF = 150;
const FOOT = 304.8;
/** What an earlier layout made for these walls and columns, by what it is under. */
interface Laid { readonly footings: ReadonlyMap<string, string>; readonly pedestals: ReadonlyMap<string, string>; readonly stems: ReadonlyMap<string, readonly string[]>; readonly legs: readonly string[]; readonly all: readonly string[] }
function laidFor(elements: Readonly<Record<string, BimElement>>, hosts: ReadonlySet<string>): Laid {
  const footings = new Map<string, string>(), pedestals = new Map<string, string>(), stems = new Map<string, string[]>(), legs: string[] = [];
  const valueOf = (el: BimElement, key: string) => ("values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined)?.[key] : undefined);
  const under = new Map<string, string>();
  for (const el of Object.values(elements)) {
    const host = foundationForOf(el);
    if (!host || !hosts.has(host) || el.kind !== "component") continue;
    if (el.classId === "struct.pedestal") pedestals.set(host, el.id);
    else if (valueOf(el, FOUNDATION_PART_KEY)) legs.push(el.id);
    else { footings.set(host, el.id); under.set(el.id, host); }
  }
  for (const el of Object.values(elements)) {
    const on = el.kind === "wall" && el.classId === STRUCT_STEM_WALL_CLASS ? under.get(String(valueOf(el, WALL_SUPPORT_KEY))) : undefined;
    if (on) stems.set(on, [...(stems.get(on) ?? []), el.id]);
  }
  return { footings, pedestals, stems, legs, all: [...footings.values(), ...pedestals.values(), ...[...stems.values()].flat(), ...legs] };
}

function planned(ctx: ScriptContext, call: string, spec: FoundationSpec): { plan: FoundationPlan; info: FoundationInfo; levelMm: number; laid: Laid; transfer: string | null; design: FoundationDesignRead | null } {
  const fail = (m: string): never => { throw new ScriptRunError(`${call}: ${m}`); };
  const length = (m: Measure | undefined, what: string, signed = false): number => {
    if (m?.kind !== "length") return fail(`state ${what} as a length, such as units.in(16).`);
    const mm = measureIn(m, "mm");
    return Number.isFinite(mm) && (signed || mm > 0) ? mm : fail(`${what} must be more than zero.`);
  };
  assertKnownOptions(spec, SPEC, call);
  const walls = spec.walls ?? [], columns = spec.columns ?? [], combined = spec.combined ?? [];
  if (walls.length + columns.length + combined.length === 0) fail("name the walls and columns that bear. None is picked for you.");
  const elements = elementsOf(ctx);
  const level = elements[spec.level];
  if (level?.kind !== "level") return fail(`${spec.level} is not a level.`);
  const columnOf = (model: Parameters<typeof foundationColumnOf>[0], c: { readonly column: string; readonly name?: string }): FoundationColumn => {
    const read = foundationColumnOf(model, c.column);
    if (typeof read === "string") return fail(`${read}.`);
    return c.name ? { ...read, label: c.name } : read;
  };
  const padOf = (pad: Exclude<FoundationColumnSpec["pad"], string>, label: string) => {
    const at = `the pad under ${label}`;
    if ("outline" in pad) {
      assertKnownOptions(pad, SHAPED_PAD, call);
      const outline = pad.outline.map((p) => ({ x: length(p.x, `${at}'s corners`, true), y: length(p.y, `${at}'s corners`, true) }));
      if (outline.length < 3) return fail(`${at} needs three corners or more.`);
      const span = (v: readonly number[]) => Math.max(...v) - Math.min(...v);
      return { outline, widthMm: span(outline.map((p) => p.x)), depthMm: span(outline.map((p) => p.y)), thicknessMm: length(pad.thickness, `${at}'s thickness`), topMm: length(pad.top, `${at}'s top elevation`, true) };
    }
    assertKnownOptions(pad, PAD, call);
    return { widthMm: length(pad.width, `${at}'s width`), depthMm: length(pad.depth ?? pad.width, `${at}'s depth`), thicknessMm: length(pad.thickness, `${at}'s thickness`), topMm: length(pad.top, `${at}'s top elevation`, true) };
  };
  const pedestalOf = (p: FoundationColumnSpec["pedestal"], label: string) => {
    if (!p) return {};
    assertKnownOptions(p, PEDESTAL, call);
    const pd = `the pedestal under ${label}`;
    if (p.round && p.depth) fail(`${pd} is round, so leave its depth out.`);
    return { pedestal: { widthMm: length(p.width, `${pd}'s width`), depthMm: length(p.depth ?? p.width, `${pd}'s depth`), ...(p.round ? { round: true } : {}) } };
  };
  const input: FoundationPlanInputs = onWorking(ctx, call, (model) => ({
    unitSystem: unitsOf(ctx),
    walls: walls.map((w) => {
      assertKnownOptions(w, WALL, call); assertKnownOptions(w.strip, STRIP, call); if (w.stem) assertKnownOptions(w.stem, STEM, call);
      const read = foundationWallOf(elements, w.wall);
      if (typeof read === "string") return fail(`${read}.`);
      const wall = w.name ? { ...read, label: w.name } : read;
      const at = `the strip under ${wall.label}`;
      const end = w.strip.end === undefined ? undefined : length(w.strip.end, `${at}'s end`, true);
      if (end !== undefined && end < 0) return fail(`${at} can't stop short of the wall.`);
      return {
        wall, strip: { widthMm: length(w.strip.width, `${at}'s width`), thicknessMm: length(w.strip.thickness, `${at}'s thickness`), topMm: length(w.strip.top, `${at}'s top elevation`, true), ...(end === undefined ? {} : { endMm: end }), ...(w.strip.leg ? { legMm: length(w.strip.leg, `${at}'s step leg`) } : {}) },
        ...(w.stem ? { stem: { thicknessMm: length(w.stem.thickness, `the stem wall under ${wall.label}'s thickness`) } } : {}),
      };
    }),
    columns: columns.map((c) => {
      assertKnownOptions(c, COLUMN, call);
      const column = columnOf(model, c);
      return { column, pad: c.pad === "on_strip" ? null : padOf(c.pad, column.label), ...pedestalOf(c.pedestal, column.label) };
    }),
    ...(combined.length ? { combined: combined.map((g) => {
      assertKnownOptions(g, COMBINED, call);
      const on = g.columns.map((c) => { assertKnownOptions(c, COMBINED_COLUMN, call); const column = columnOf(model, c); return { column, ...pedestalOf(c.pedestal, column.label) }; });
      return { columns: on, pad: padOf(g.pad, on.map((c) => c.column.label).join(" and ")), ...(g.shift ? { shiftMm: length(g.shift, "the combined pad's shift", true) } : {}) };
    }) } : {}),
  }));
  const { transfer, ...stated } = spec.design ?? {};
  const parsed = spec.design === undefined ? null : foundationDesignSchema.safeParse(stated);
  if (parsed && !parsed.success) { const i = parsed.error.issues[0]; return fail(`design.${i?.path.map(String).join(".") ?? ""}: ${i?.message ?? "can't be read"}`); }
  let design = parsed?.data ?? null;
  const plan = planFoundation(input);
  const allColumns = [...input.columns.map((c) => c.column), ...(input.combined ?? []).flatMap((g) => g.columns.map((c) => c.column))];
  const names = new Map([...input.walls.map((w) => w.wall), ...allColumns].map((h) => [h.id, h.label]));
  const stray = Object.keys(design?.loads ?? {}).find((id) => !names.has(id));
  if (stray) fail(`design.loads names ${stray}, which this layout doesn't carry.`);
  const strayStem = Object.keys(design?.stems ?? {}).find((id) => !plan.stems.some((s) => s.hostId === id));
  if (strayStem) fail(`design.stems names ${strayStem}, which has no stem wall in this layout.`);
  const laid = laidFor(elements, new Set(names.keys()));
  const findings = [...plan.findings, ...occupiedFindings(elements, plan, (id) => names.get(id) ?? id, new Set(spec.replace ? laid.all : []))];

  // Loads the framing brings down, with the concrete between it and the footing, added to what is stated.
  const demands: HostLoad[] = [], unstated = new Set<string>();
  if (design && transfer !== undefined) {
    const read = onWorking(ctx, call, (model) => foundationLoadsFrom(model.elements, transfer, { walls: walls.map((w) => w.wall), columns: allColumns.map((c) => c.id) }));
    if (typeof read === "string") return fail(`design.transfer: ${read}.`);
    for (const p of read.problems) findings.push({ severity: "warning", code: "load-lost", ids: [transfer], message: `Loads from the gravity transfer may be short: ${p}` });
    const loads = { ...design.loads };
    for (const [id, got] of read.loads) {
      demands.push(got);
      const own = loads[id];
      if (!own && walls.some((w) => w.wall === id)) { unstated.add(id); continue; }
      const stem = plan.stems.find((s) => s.hostId === id), pedestal = plan.pedestals.find((p) => p.hostId === id);
      const between = stem ? (stem.thicknessMm * stem.heightMm * CONCRETE_PCF) / FOOT ** 2 : pedestal ? (pedestal.volumeMm3 * CONCRETE_PCF) / FOOT ** 3 : 0;
      const sum = (a: number | undefined, b: number) => (a ?? 0) + b, part = (a: number | undefined, b: number) => (a === undefined && b === 0 ? {} : { v: sum(a, b) });
      const roof = part(own?.roofLive, got.line.roofLive).v, snow = part(own?.snow, got.line.snow).v;
      loads[id] = {
        ...own, dead: sum(own?.dead, got.line.dead) + between, live: sum(own?.live, got.line.live), ...(roof === undefined ? {} : { roofLive: roof }), ...(snow === undefined ? {} : { snow }),
        ...(got.points.length || own?.points ? { points: [...(own?.points ?? []), ...got.points.map(({ from, ...p }) => ({ ...p, source: `from ${from.join(", ")}`.slice(0, 200) }))] } : {}),
      };
    }
    // The edition recorded for the project, where the design states none.
    const record = design.loading ? null : onWorking(ctx, call, (model) => structuralLoadingStandardOfRecord(model));
    const edition = record?.status === "recorded" ? /^(?:7-)?(?:20)?(16|22)$/.exec(record.edition ?? "")?.[1] : undefined;
    design = { ...design, loads, ...(edition ? { loading: { edition: edition === "16" ? "2016" as const : "2022" as const, source: "The project's Code of Record" } } : {}) };
  }
  const checks = checkFoundation(plan, design, wallKindOf(elements)).map((c): FoundationCheck => (unstated.has(c.hostId) ? { ...c, why: "State the wall's own weight in design.loads. The gravity transfer doesn't carry it." } : c));
  const stemChecks = checkStems(plan, design), junctions = checkJunctions(plan, design);
  const outOfDate = onWorking(ctx, call, (model) => [...laid.footings, ...[...laid.stems].flatMap(([host, ids]) => ids.map((id) => [host, id] as const))].flatMap(([host, id]) => {
    const el = model.elements[id], pad = plan.pads.find((p) => p.hostId === host), why = el ? foundationCheckStale(model, el, design ? foundationInputs(design, pad?.carries ?? [host], el.kind === "wall" ? "stem" : !pad ? "strip" : pad.carries.length > 1 ? "combined" : "pad") : undefined) : null;
    return why ? [{ host, element: id, why }] : [];
  }));
  return {
    design, plan, laid, transfer: transfer ?? null, levelMm: levelOfElement(elements, level)?.elevationMm ?? level.elevationMm,
    info: {
      complete: !findings.some((f) => f.severity === "error"), findings, joints: plan.joints, concreteMm3: plan.concreteMm3,
      checks, stemChecks, junctions, outOfDate, demands, differential: differentialSettlement(plan, checks),
      legs: plan.legs.map((l) => ({ wall: l.hostId, kind: l.kind, lengthMm: l.widthMm, thicknessMm: l.thicknessMm, topMm: l.topMm, volumeMm3: l.volumeMm3 })),
      strips: plan.strips.map((s) => ({ wall: s.hostId, lengthMm: s.lengthMm, widthMm: s.widthMm, thicknessMm: s.thicknessMm, topMm: s.topMm, buttsTo: s.buttsTo, volumeMm3: s.volumeMm3 })),
      stems: plan.stems.map((s) => ({ wall: s.hostId, lengthMm: s.arc ? s.arc.radiusMm * Math.abs(s.arc.sweep) : Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y), heightMm: s.heightMm, thicknessMm: s.thicknessMm })),
      pads: plan.pads.map((p) => ({ column: p.hostId, carries: p.carries, widthMm: p.widthMm, depthMm: p.depthMm, thicknessMm: p.thicknessMm, topMm: p.topMm, volumeMm3: p.volumeMm3 })),
      pedestals: plan.pedestals.map((p) => ({ column: p.hostId, heightMm: p.heightMm })),
    },
  };
}

export const foundationLayout = {
  /** Work out the footings, stem walls and pedestals under the walls and columns you name. Changes nothing. */
  foundationPlan: (ctx: ScriptContext, spec: FoundationSpec): FoundationInfo => planned(ctx, "structural.foundationPlan", spec).info,

  /** Lay that plan as ordinary footings, stem walls and pedestals. Refused while the plan has an error. */
  layFoundation(ctx: ScriptContext, spec: FoundationSpec): LaidFoundation {
    const call = "structural.layFoundation";
    const { plan, info, levelMm, laid, transfer, design } = planned(ctx, call, spec);
    const stop = info.findings.filter((f) => f.severity === "error");
    if (stop.length) throw new ScriptRunError(`${call}: ${stop.map((f) => f.message).join(" ")}`);
    const mm = units.mm, tidy = (n: number) => Math.round(n * 1e4) / 1e4 + 0;
    const up = (elevationMm: number) => tidy(elevationMm - levelMm);
    const at = (p: Vec2) => ({ x: mm(p.x), y: mm(p.y) });
    const before = elementsOf(ctx), keep = spec.replace ? laid : null;
    type FootingIdentity = Pick<FoundationWallSpec["strip"], "mark" | "typeId">;
    const specOf = (p: PlannedPad): FootingIdentity => { const pad = spec.columns?.find((c) => c.column === p.hostId)?.pad; return pad && pad !== "on_strip" ? pad : spec.combined?.find((g) => g.columns.some((c) => c.column === p.hostId))?.pad ?? {}; };
    const stripOf = (s: PlannedStrip): FootingIdentity => spec.walls?.find((x) => x.wall === s.hostId)?.strip ?? {};
    // A partial read can bring a strip's current type without the other sizes.
    // Check before deleting any old legs or moving any supports, even if the
    // script catches the refusal and continues with another operation.
    if (keep) {
      const slice = sliceOf(ctx);
      if (!slice || !sliceHoldsAll(slice, "element_type")) {
        const automatic = (host: string) => {
          const id = keep.footings.get(host), el = id && before[id];
          if (!el || el.kind !== "component" || !el.typeId) return false;
          const current = before[el.typeId];
          return !current || isUntouchedModelFoundationType(current);
        };
        if (plan.pads.some((p) => automatic(p.hostId) && !specOf(p).typeId) || plan.strips.some((s) => automatic(s.hostId) && !stripOf(s).typeId)) {
          throw new ScriptReadError(`${call}: to reuse the right size when replacing a typed footing, read the full type catalogue with "element_type" in reads.kinds.`);
        }
      }
    }
    const made = { strips: {} as Record<string, string>, stems: {} as Record<string, string>, curvedStems: {} as Record<string, readonly string[]>, pads: {} as Record<string, string>, pedestals: {} as Record<string, string>, legs: [] as string[] };
    // What no longer has a place goes first; what does keeps its id. A stem wall or pedestal is made again under the same id.
    if (keep) {
      const pads = new Map(plan.pads.map((p) => [p.hostId, true])), strips = new Set(plan.strips.map((s) => s.hostId));
      const gone = [...keep.legs, ...[...keep.footings].flatMap(([host, id]) => (pads.has(host) || strips.has(host) ? [] : [id])), ...[...keep.stems.values()].flat(), ...keep.pedestals.values()];
      if (gone.length) ctx.edit({ type: "delete_elements", ids: gone, policy: "cascade" });
    }
    for (const p of plan.pads) made.pads[p.hostId] = keep?.footings.get(p.hostId) ?? ctx.id("ftg");
    for (const s of plan.strips) made.strips[s.hostId] = keep?.footings.get(s.hostId) ?? ctx.id("ftg");
    const footing = (id: string, f: { readonly at: Vec2; readonly rotationDeg: number; readonly outline: readonly Vec2[]; readonly corners?: readonly OutlineCorner[]; readonly topMm: number; readonly thicknessMm: number }, box: { readonly w: number; readonly d: number } | null, classId: string, named: FootingIdentity, values: Readonly<Record<string, string | null>>) => {
      const { corners } = footingInItsFrame(f);
      const had = keep && before[id];
      if (had) {
        ctx.edit({ type: "set_element_placement", elementId: id, placement: { kind: "point", levelId: spec.level, position: f.at, rotationDeg: f.rotationDeg, offsetMm: up(f.topMm) } } as Command);
        ctx.edit({ type: "set_element_values", elementIds: [id], values: { "struct.footing_thickness_mm": f.thicknessMm, [FOOTING_OUTLINE_KEY]: outlineCornersText(corners), [FOOTING_BUTTS_KEY]: null, [FOUNDATION_WITH_KEY]: null, [FOUNDATION_ALSO_KEY]: null, ...values, ...(named.mark ? { mark: named.mark } : {}) } } as Command);
        if (named.typeId && had.kind === "component" && named.typeId !== had.typeId) {
          ctx.edit({ type: "set_element_type", elementIds: [id], typeId: named.typeId });
        } else if (!named.typeId) {
          for (const command of planFoundationRetype(elementsOf(ctx), id)) ctx.edit(command);
        }
        return;
      }
      const kept = Object.fromEntries(Object.entries(values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
      building.footing(ctx, {
        id, level: spec.level, classId, at: at(f.at), thickness: mm(f.thicknessMm), rotationDeg: f.rotationDeg, baseOffset: mm(up(f.topMm)), values: kept,
        ...(box ? { width: mm(box.w), depth: mm(box.d) } : { outline: corners.map((c) => ({ x: mm(c.x), y: mm(c.y), ...(c.bulge ? { bulge: c.bulge } : {}) })) }), ...(named.mark ? { mark: named.mark } : {}), ...(named.typeId ? { typeId: named.typeId } : {}),
      });
    };
    for (const p of plan.pads) footing(made.pads[p.hostId] ?? "", p, p.shaped ? null : { w: p.widthMm, d: p.depthMm }, "struct.footing_pad", specOf(p), { [FOUNDATION_FOR_KEY]: p.hostId, ...(p.carries.length > 1 ? { [FOUNDATION_ALSO_KEY]: JSON.stringify({ ids: p.carries.filter((id) => id !== p.hostId) }) } : {}) });
    const idOf = (host: string) => made.strips[host] ?? made.pads[host] ?? [...plan.pads].flatMap((p) => (p.carries.includes(host) ? [made.pads[p.hostId] ?? ""] : []))[0] ?? "";
    const legIds = plan.legs.map((l) => ({ leg: l, id: ctx.id("ftg") }));
    const meets = (s: PlannedStrip) => [...new Set([...plan.joints.flatMap((j) => (j.between[0] === s.hostId ? [idOf(j.between[1])] : j.between[1] === s.hostId ? [idOf(j.between[0])] : [])), ...legIds.flatMap((l) => (l.leg.hostId === s.hostId || l.leg.lowerId === s.hostId ? [l.id] : []))])].filter(Boolean);
    for (const s of plan.strips) {
      const ids = s.shaped || plan.legs.length ? meets(s) : [];
      footing(made.strips[s.hostId] ?? "", { ...s, at: { x: tidy((s.start.x + s.end.x) / 2), y: tidy((s.start.y + s.end.y) / 2) } }, s.shaped ? null : { w: s.lengthMm, d: s.widthMm }, "struct.footing", stripOf(s), { [FOUNDATION_FOR_KEY]: s.hostId, ...(ids.length ? { [FOUNDATION_WITH_KEY]: JSON.stringify({ ids }) } : {}) });
    }
    for (const { leg: l, id } of legIds) {
      footing(id, l, { w: l.widthMm, d: l.depthMm }, "struct.footing", {}, { [FOUNDATION_FOR_KEY]: l.hostId, [FOUNDATION_PART_KEY]: l.kind });
      made.legs.push(id);
    }
    for (const s of plan.strips) if (s.buttsTo.length) building.buttFooting(ctx, { strip: made.strips[s.hostId] ?? "", to: s.buttsTo.map(idOf) });
    for (const s of plan.stems) {
      const w = spec.walls?.find((x) => x.wall === s.hostId)?.stem, ids = keep?.stems.get(s.hostId) ?? [];
      const laid = stemPieces(s).map(([from, to], i) => building.stemWall(ctx, { ...(ids[i] ? { id: ids[i] } : {}), footing: made.strips[s.hostId] ?? "", thickness: mm(s.thicknessMm), height: mm(s.heightMm), from: at(from), to: at(to), ...(w?.mark ? { mark: w.mark } : {}), ...(w?.fc ? { fc: w.fc } : {}), ...(w?.reinforcementNotes ? { reinforcementNotes: w.reinforcementNotes } : {}) }));
      made.stems[s.hostId] = laid[0] ?? "";
      if (s.arc) made.curvedStems[s.hostId] = laid;
    }
    for (const p of plan.pedestals) {
      const c = spec.columns?.find((x) => x.column === p.hostId)?.pedestal ?? spec.combined?.flatMap((g) => g.columns).find((x) => x.column === p.hostId)?.pedestal, id = keep?.pedestals.get(p.hostId);
      made.pedestals[p.hostId] = building.pedestal(ctx, { ...(id ? { id } : {}), level: spec.level, at: at(p.at), width: mm(p.widthMm), ...(p.round ? { shape: "round" as const } : { depth: mm(p.depthMm) }), height: mm(p.heightMm), rotationDeg: p.rotationDeg, baseOffset: mm(up(p.baseMm)), values: { [FOUNDATION_FOR_KEY]: p.hostId }, ...(c?.mark ? { mark: c.mark } : {}) });
    }
    // The check stays with the footing it was made for, with what it was made from.
    if (design) {
      const keepOn = (id: string, c: FoundationCheck | StemCheck, more: Parameters<typeof foundationCheckValues>[4]) => {
        const values = onWorking(ctx, call, (model) => { const el = model.elements[id]; return el ? foundationCheckValues(model, el, c, transfer, more) : null; });
        if (values) ctx.edit({ type: "set_element_values", elementIds: [id], values } as Command);
      };
      const stemsOf = (host: string) => made.curvedStems[host] ?? (made.stems[host] ? [made.stems[host]] : []);
      for (const c of info.checks) {
        const carries = plan.pads.find((p) => p.hostId === c.hostId)?.carries ?? [c.hostId], on = [...stemsOf(c.hostId), ...carries.flatMap((id) => made.pedestals[id] ?? [])];
        keepOn(idOf(c.hostId), c, { inputs: foundationInputs(design, carries, c.kind), parts: on, ...(c.kind === "strip" ? { junction: junctionOf(info.junctions, c.hostId) } : {}) });
      }
      // A stem wall that isn't asked for a check keeps none, as before.
      for (const c of info.stemChecks) if (design.stems?.[c.hostId]) for (const id of stemsOf(c.hostId)) keepOn(id, c, { inputs: foundationInputs(design, [c.hostId], "stem") });
    }
    return { ...info, made };
  },
};
