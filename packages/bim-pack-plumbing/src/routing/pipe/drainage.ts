import type { BimElement, MepSystem, ModelState, PortRef, RunFitting, RunPoint, RunSegment, FlowTurn, PipeRunCheckDef, PipeSlopeRead, SlopedSystem } from "@permitzip/bim-kernel";
import { LAST_NOMINAL_BELOW_DN200_IN, livePartType, outfallOf, paramValue, resolveConnectors, resolveSegmentFlowSign, fittingFamily, resolveFitting, type FittingFamily, elementsOfKind, nominalSizeText, segmentAxis, runLabel, inPerFtLabel, leastSlopeFor, serviceOf, slopeAssessment, type DirectionAllowance, type DirectionRule, type PipeDesign, TURN_PHRASE, branchOrientation, isPitchedOrLevel, isPumpedRunElement, isVerticalLeg, nominalInOf, slopeInPerFt, slopeMeets, turnOrientation, unitSystemOf } from "@permitzip/bim-kernel";
import { projectPlumbingSettings } from "./plumbing-catalog";
import { drainSlopeEditionDefaults, resolvePlumbingCodeRulesFromEntry, type DrainMinSlopeBand } from "./plumbing-settings";

/**
 * Drainage rules: slope on horizontal drains, which fittings may change the
 * flow's direction where, and which way flow runs through each fitting. The
 * gravity arithmetic (slope, which way a turn takes flow) is the kernel's
 * (`routing/pipe/gravity.ts`); these are the plumbing code's answers on it.
 */

type Elements = Readonly<Record<string, BimElement>>;

function allows(a: DirectionAllowance, inches: number): boolean {
  if (typeof a === "boolean") return a;
  if (a.minIn !== undefined && inches < a.minIn - 1e-6) return false;
  if (a.maxIn !== undefined && inches > a.maxIn + 1e-6) return false;
  return true;
}

function allowanceWords(a: DirectionAllowance): string {
  if (typeof a === "boolean") return "";
  if (a.minIn !== undefined && a.maxIn !== undefined) return ` only from ${a.minIn}" to ${a.maxIn}"`;
  if (a.minIn !== undefined) return ` only at ${a.minIn}" and larger`;
  if (a.maxIn !== undefined) return ` only up to ${a.maxIn}"`;
  return "";
}

/** A family's direction rule with the project's override on top. */
export function directionRuleOf(family: FittingFamily, design: PipeDesign | undefined): DirectionRule | null {
  const base = family.pipe?.direction;
  const own = design?.directionRules?.find((r) => r.family === family.id);
  if (!base && !own) return null;
  const any = { hv: true, vh: true, hh: true } as const;
  return { ...(base ?? any), ...(own?.hv !== undefined ? { hv: own.hv } : {}), ...(own?.vh !== undefined ? { vh: own.vh } : {}), ...(own?.hh !== undefined ? { hh: own.hh } : {}) };
}

const SUGGEST: Readonly<Record<"turn" | "branch", Readonly<Record<FlowTurn, readonly string[]>>>> = {
  turn: { hv: ["dwv.quarter_bend_short_sweep", "dwv.quarter_bend_long_sweep"], vh: ["dwv.quarter_bend_long_sweep", "dwv.quarter_bend_short_sweep"], hh: ["dwv.quarter_bend_long_sweep"] },
  branch: { hv: ["dwv.sanitary_tee", "dwv.combo_wye_eighth"], vh: ["dwv.combo_wye_eighth", "dwv.wye"], hh: ["dwv.combo_wye_eighth", "dwv.wye"] },
};

/** Why `family` can't change the flow's direction this way at this size, or null. The reason names a fitting that can. */
export function directionIssue(family: FittingFamily, turn: FlowTurn, inches: number, design: PipeDesign | undefined, what: "turn" | "branch"): string | null {
  const rule = directionRuleOf(family, design);
  if (!rule || allows(rule[turn], inches)) return null;
  const alt = SUGGEST[what][turn]
    .map((id) => fittingFamily(id))
    .find((f): f is FittingFamily => f !== null && f.id !== family.id && (() => {
      const r = directionRuleOf(f, design);
      return !r || allows(r[turn], inches);
    })());
  const limit = allowanceWords(rule[turn]);
  return `A ${family.name.toLowerCase()} can't take flow ${TURN_PHRASE[turn]}${limit ? ` here (${limit.trim()}; this is ${inches}")` : ""}${alt ? `; use a ${alt.name.toLowerCase()}` : ""}`;
}

/** Does the segment drain towards the end that meets `port`? Null when it is level or vertical. */
function drainsToward(seg: RunSegment, port: "start" | "end"): boolean | null {
  if (!isPitchedOrLevel(seg)) return null;
  const here = port === "start" ? seg.start.z : seg.end.z;
  const far = port === "start" ? seg.end.z : seg.start.z;
  if (Math.abs(here - far) < 0.1) return null;
  return here < far;
}

function linkedSegment(elements: Elements, f: RunFitting, portId: string): { seg: RunSegment; end: "start" | "end" } | null {
  const p = f.ports.find((q) => q.id === portId);
  const el = p?.link ? elements[p.link.elementId] : undefined;
  if (el?.kind !== "run_segment" || !p?.link) return null;
  return p.link.port === "start" || p.link.port === "end" ? { seg: el, end: p.link.port } : null;
}

function systemOf(elements: Elements, el: RunSegment | RunFitting): MepSystem | null {
  const s = elements[el.systemId];
  return s?.kind === "mep_system" ? s : null;
}

const PUMP_PART_RE = /\b(pump|ejector|lift\s*station|grinder)\b|_pump\b|^pump_/i;
const RECEPTOR_PART_RE = /\b(floor\s*(sink|drain)|hub\s*drain|funnel\s*drain|mop\s*sink|standpipe|receptor|neutralizer)\b/i;
const RECEPTOR_CONN_CODES: ReadonlySet<string> = new Set(["FD", "FS", "TD", "CN"]);

/**
 * True when a transition's downstream port connects directly into a pump inlet,
 * indirect receptor, or gravity outfall terminal. Reducing from a gravity drain
 * (e.g. a 3/4" primary condensate drain) into a condensate pump's smaller inlet
 * (e.g. 1/4") or receptor is an indirect/equipment-inlet termination, not a
 * pipe-to-pipe drain line size reduction.
 */
function isIndirectOrPumpInlet(elements: Elements, link: PortRef | undefined): boolean {
  if (!link) return false;
  const part = elements[link.elementId];
  if (part?.kind !== "part") return false;
  const type = livePartType(elements, part);
  if (!type) return false;
  const def = type.definition;
  const conn = resolveConnectors(def, part.values, link.port)[0];
  if (!conn || conn.flowDirection === "out") return false;
  if (conn.values?.["plumbing_gas.indirect_inlet"] === true) return true;
  if (outfallOf(part, elements) !== null) return true;
  const roleKeys = ["drainage_role", "accessory_role", "role"] as const;
  for (const key of roleKeys) {
    const v = paramValue(def, part.values, key);
    if (typeof v === "string" && (PUMP_PART_RE.test(v) || RECEPTOR_PART_RE.test(v))) return true;
  }
  const hasPumpParam = (keys: Iterable<string>) => {
    for (const k of keys) if (k.startsWith("pump_")) return true;
    return false;
  };
  if (hasPumpParam(Object.keys(part.values)) || hasPumpParam(Object.keys(def.typeValues)) || [...def.typeParams, ...def.instanceParams].some((p) => p.name.startsWith("pump_"))) {
    return true;
  }
  const connType = paramValue(def, part.values, "default_connection_type");
  if (typeof connType === "string" && RECEPTOR_CONN_CODES.has(connType.trim().toUpperCase())) return true;
  const name = `${def.familyName} ${def.typeName}`;
  return PUMP_PART_RE.test(name) || RECEPTOR_PART_RE.test(name);
}

/** Drainage reasons a fitting is wrong where it is: direction change, flow direction through it, drains getting smaller. */
export function drainageFittingIssue(elements: Elements, f: RunFitting): string | null {
  const system = systemOf(elements, f);
  if (!system || serviceOf(system.systemKind) !== "drainage") return null;
  const rf = resolveFitting(system, f);
  if (!rf?.family.pipe) return null;
  const design = system.design?.pipe;
  const name = runLabel(elements, f);
  const size = f.ports[0]?.size;
  const inches = size ? nominalInOf(size) : 0;
  if (f.fittingType === "elbow") {
    const [pa, pb] = f.ports;
    if (!pa || !pb) return null;
    const turn = turnOrientation(pa.direction, pb.direction);
    const why = directionIssue(rf.family, turn, inches, design, "turn");
    if (why) return why;
    const a = linkedSegment(elements, f, pa.id);
    const b = linkedSegment(elements, f, pb.id);
    const ta = a ? drainsToward(a.seg, a.end) : null;
    const tb = b ? drainsToward(b.seg, b.end) : null;
    if (turn === "hh" && ta !== null && tb !== null && ta === tb) {
      return ta ? `Both drains at the ${name} slope down into it, so they meet head-on; one has to slope away from it` : `Both drains at the ${name} slope away from it; flow can't split at an elbow, so one has to slope towards it`;
    }
    if (turn !== "hh") {
      const horiz = isVerticalLeg(pa.direction) ? { t: tb, s: b } : { t: ta, s: a };
      if (horiz.t !== null && horiz.s) {
        if (turn === "hv" && horiz.t === false) return `The ${runLabel(elements, horiz.s.seg)} slopes away from the ${name}, but flow goes down the pipe below it; slope it down towards the ${name}`;
        if (turn === "vh" && horiz.t === true) return `The ${runLabel(elements, horiz.s.seg)} slopes down into the ${name}, against the flow coming down the pipe above it; slope it away`;
      }
    }
    return null;
  }
  if ((f.fittingType === "tee" || f.fittingType === "wye") && f.host) {
    const host = elements[f.host.segmentId];
    if (host?.kind !== "run_segment" || !f.ports[0]) return null;
    // A lateral stores the direction it was cut for, including angles within the fitting tolerance.
    if (f.host.downstreamSign !== undefined && f.host.downstreamSign !== resolveSegmentFlowSign(elements, host)) {
      return `The ${name} would direct flow upstream. Keep the current flow direction or reroute the lateral first.`;
    }
    // Every branch it takes: a double fitting's two, from opposite sides.
    for (const port of f.ports) {
      const turn = branchOrientation(segmentAxis(host), port.direction);
      const why = directionIssue(rf.family, turn, nominalInOf(port.size), design, "branch");
      if (why) return why;
      const b = linkedSegment(elements, f, port.id);
      const t = b ? drainsToward(b.seg, b.end) : null;
      if (b && t === false) return `The ${runLabel(elements, b.seg)} slopes away from the ${name}, so it can't drain into the run it joins; slope it down towards the ${name}`;
    }
    return null;
  }
  if (f.fittingType === "transition") {
    const [pa, pb] = f.ports;
    if (!pa || !pb || pa.size.shape !== "pipe" || pb.size.shape !== "pipe") return null;
    // The downstream side is the one whose pipe leaves the fitting downward (vertical) or slopes away from it.
    const downstreamOf = (pid: string, dir: RunPoint): boolean | null => {
      if (isVerticalLeg(dir)) return dir.z < 0;
      const s = linkedSegment(elements, f, pid);
      const t = s ? drainsToward(s.seg, s.end) : null;
      return t === null ? null : !t;
    };
    const aDown = downstreamOf(pa.id, pa.direction);
    const bDown = downstreamOf(pb.id, pb.direction);
    const down = aDown === true ? pa : bDown === true ? pb : aDown === false ? pb : bDown === false ? pa : null;
    const up = down === pa ? pb : down === pb ? pa : null;
    if (down && up && down.size.shape === "pipe" && up.size.shape === "pipe" && down.size.nominalMm < up.size.nominalMm - 0.5) {
      if (isIndirectOrPumpInlet(elements, down.link)) return null;
      return `A drain can't get smaller in the direction of flow; the ${name} goes from ${nominalInOf(up.size)}" down to ${nominalInOf(down.size)}"`;
    }
  }
  return null;
}

/** IPC 704.1 (2018, 2021 and 2024 editions): drainage pipe upstream of a grease interceptor falls at least 1/4 in. per ft, whatever its size. */
const GREASE_MIN_SLOPE_IN_PER_FT = 0.25;

/** 8 in. and larger, DN 200 (7.87 in.) included: the sizes IPC Table 704.1 lets lie at 1/16 in. per ft. */
const LARGE_DRAIN_OVER_IN = LAST_NOMINAL_BELOW_DN200_IN;
/** What a large drain is drawn at unless asked; one laid flatter gets a note (`largeDrainNote`). */
const LARGE_DRAIN_USUAL_IN_PER_FT = 0.125;
/** The systems IPC Table 704.1 is read for at 1/16. Storm (IPC 1106.3), condensate and any other add-on's drain keep 1/8. */
const LARGE_DRAIN_KINDS: ReadonlySet<string> = new Set(["sanitary", "indirect_waste"]);

const bandFor = (bands: readonly DrainMinSlopeBand[], nominalIn: number): number | null => bands.find((b) => nominalIn <= b.maxNominalIn + 1e-6)?.inPerFt ?? null;

/** A settings record's slope bands, smallest size first; worked out once per record, as every drain asks. */
const BANDS = new WeakMap<object, readonly DrainMinSlopeBand[]>();
function minSlopeBands(entry: ReturnType<typeof projectPlumbingSettings>): readonly DrainMinSlopeBand[] {
  let bands = BANDS.get(entry);
  if (!bands) BANDS.set(entry, (bands = [...resolvePlumbingCodeRulesFromEntry(entry).drainage.minSlopes].sort((a, b) => a.maxNominalIn - b.maxNominalIn)));
  return bands;
}

/**
 * Unless the system specifies its own slope bands, use the project's plumbing rules: its `codeRules.drainage.minSlopes`, else its code
 * basis's own (`drainSlopeEditionDefaults`), and never under 1/4 in. per ft in a grease waste system, which is
 * the pipe upstream of the interceptor. Only sanitary and indirect waste may go under 1/8, and only from 8 in. up.
 * Project slopes that stop short of a large drain leave it to the code basis. Null for a system that isn't
 * drainage, or a smaller size past the last band.
 */
export function drainMinSlope(read: PipeSlopeRead, system: SlopedSystem, nominalIn: number): number | null {
  if (serviceOf(system.systemKind) !== "drainage") return null;
  const entry = projectPlumbingSettings(read);
  const large = nominalIn > LARGE_DRAIN_OVER_IN;
  const byCode = bandFor(minSlopeBands(entry), nominalIn) ?? (large ? bandFor(drainSlopeEditionDefaults(resolvePlumbingCodeRulesFromEntry(entry).codeBasis), nominalIn) : null);
  if (system.systemKind === "grease_waste") return Math.max(byCode ?? 0, GREASE_MIN_SLOPE_IN_PER_FT);
  return large && !LARGE_DRAIN_KINDS.has(system.systemKind) ? Math.max(byCode ?? 0, LARGE_DRAIN_USUAL_IN_PER_FT) : byCode;
}

/** Fall an edit can lose, mm, only by storing both ends of a drain to a thousandth. */
const STORED_FALL_MM = 0.002;

/** Slope a gravity drain needs, or the reason it falls short. */
export function slopeIssue(elements: Elements, seg: RunSegment): string | null {
  const system = systemOf(elements, seg);
  if (!system || serviceOf(system.systemKind) !== "drainage" || seg.size.shape !== "pipe" || !isPitchedOrLevel(seg)) return null;
  const inches = nominalInOf(seg.size);
  const need = leastSlopeFor(elements, system, inches);
  const has = slopeInPerFt(seg);
  // A later change to the system minimum must not erase the imported floor.
  const came = seg.provenance?.ifcSlopeAtImport;
  if (came !== undefined) {
    const plan = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
    return ((came - has) * plan) / 12 <= STORED_FALL_MM ? null
      : `The ${runLabel(elements, seg)} slopes ${inPerFtLabel(has)}; it came in from its file at ${inPerFtLabel(came)}, and an edit can't make it flatter than that. ${inches}" ${system.name} drains need at least ${inPerFtLabel(need)}`;
  }
  const grade = slopeAssessment(seg, need);
  // The routing command checks an explicit input before drawing. An ambiguous
  // pair of rounded endpoints is drawable, but sizing withholds the higher
  // table column and asks for verification.
  if (grade !== "below") return null;
  const name = runLabel(elements, seg);
  return has < 1e-3
    ? `The ${name} is level; ${inches}" ${system.name} drains need at least ${inPerFtLabel(need)}. Slope it (set_slope), or change the system's slope rule`
    : `The ${name} slopes ${inPerFtLabel(has)}; ${inches}" ${system.name} drains need at least ${inPerFtLabel(need)}`;
}

/** A drain of 8 in. or more (DN 200 included). */
export const isLargePipe = (el: BimElement | undefined): el is RunSegment =>
  el?.kind === "run_segment" && el.domain === "pipe" && el.size.shape === "pipe" && nominalInOf(el.size) > LARGE_DRAIN_OVER_IN;

/** The large pipes of each system, found once per model: the note is asked of every system. */
const LARGE_PIPES = new WeakMap<Elements, ReadonlyMap<string, readonly RunSegment[]>>();
function largePipesOf(elements: Elements, systemId: string): readonly RunSegment[] {
  let bySystem = LARGE_PIPES.get(elements);
  if (!bySystem) {
    const found = new Map<string, RunSegment[]>();
    for (const el of elementsOfKind(elements, "run_segment")) {
      if (!isLargePipe(el)) continue;
      const list = found.get(el.systemId);
      if (list) list.push(el);
      else found.set(el.systemId, [el]);
    }
    LARGE_PIPES.set(elements, (bySystem = found));
  }
  return bySystem.get(systemId) ?? [];
}

/**
 * What to tell the person about a system's drains of 8 in. or more laid flatter than 1/8 in. per ft where that is
 * allowed, or null: one note, with the drains flattest first. It says to check the local code, as not every code allows
 * it. The IPC is named only where the project is on it and its table covers every one of them. A drain the slope check
 * refuses has that message instead.
 */
export function largeDrainNote(model: Pick<ModelState, "elements" | "settings">, system: MepSystem): { readonly drains: readonly RunSegment[]; readonly message: string } | null {
  if (serviceOf(system.systemKind) !== "drainage") return null;
  const { elements } = model;
  const drains = largePipesOf(elements, system.id)
    .filter((seg) => isPitchedOrLevel(seg) && !isPumpedRunElement(elements, seg) && slopeAssessment(seg, LARGE_DRAIN_USUAL_IN_PER_FT) === "below" && !slopeIssue(elements, seg))
    .sort((a, b) => slopeInPerFt(a) - slopeInPerFt(b) || (a.id < b.id ? -1 : 1));
  const flattest = drains[0];
  if (!flattest) return null;
  const units = unitSystemOf(model);
  const usual = inPerFtLabel(LARGE_DRAIN_USUAL_IN_PER_FT, units);
  const eight = nominalSizeText({ shape: "pipe", nominalMm: 203.2, material: "pvc" }, units);
  const has = slopeInPerFt(flattest);
  const entry = projectPlumbingSettings(elements);
  const { codeBasis } = resolvePlumbingCodeRulesFromEntry(entry);
  const byTable = LARGE_DRAIN_KINDS.has(system.systemKind) && /\bIPC\b|international plumbing/i.test(codeBasis)
    && drains.every((seg) => slopeMeets(seg, bandFor(drainSlopeEditionDefaults(codeBasis), nominalInOf(seg.size)) ?? Infinity));
  const table = !byTable ? "" : entry.codeRules?.codeBasis
    ? ` The IPC allows it from ${eight} up (Table 704.1).`
    : ` No plumbing code is set, so the IPC's Table 704.1 is used, which allows it from ${eight} up.`;
  const what = drains.length === 1
    ? `The ${runLabel(elements, flattest, units)} ${has < 1e-3 ? "is level" : `falls ${inPerFtLabel(has, units)}`}, flatter than ${usual}`
    : `${drains.length} drains of ${eight} or larger in ${system.name} are flatter than ${usual}; the flattest ${has < 1e-3 ? "is level" : `falls ${inPerFtLabel(has, units)}`}`;
  return { drains, message: `${what}.${table} Check that the local code allows it` };
}

/** Drainage's pipe run checks (`PIPE_RUN_CHECK_POINT`): slope on a drain, direction and flow through its fittings. */
export const DRAINAGE_RUN_CHECK: PipeRunCheckDef = {
  id: "drainage",
  minSlope: drainMinSlope,
  segment(elements, seg) {
    const slope = slopeIssue(elements, seg);
    return slope ? [{ code: "invalid_value", message: slope, elementIds: [seg.id] }] : [];
  },
  fitting(elements, f) {
    const drain = drainageFittingIssue(elements, f);
    return drain ? [{ code: "profile_incompatible", message: drain, elementIds: [f.id] }] : [];
  },
};
