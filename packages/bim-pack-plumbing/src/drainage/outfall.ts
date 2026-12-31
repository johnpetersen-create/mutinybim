import {
  builtinPartType,
  lengthText,
  outfallOf,
  partNode,
  pipeDims,
  runNeighbours,
  serviceOf,
  unitSystemOf,
  walkToOutfall,
  type BimElement,
  type Command,
  type ElementId,
  type GravityOutfall,
  type GravityOutfallRow,
  type ModelState,
  type PartInstance,
  type RunSegment,
  type UnitSystem,
} from "@permitzip/bim-kernel";
import { isCleanoutPart } from "./cleanouts";
import { drainageParam, drainageRoleOf, drainOutfallOf, sewerConnectionOf } from "./read";

type Elements = Readonly<Record<string, BimElement>>;

const MM_PER_FT = 304.8;
const MM_PER_IN = 25.4;

/**
 * Drains walked to the street sewer (round 13 P13, upgraded with O(N) multi-branch
 * reverse-BFS traversal and IPC 715.1 flood-level-rim + above-rim backwater checks).
 * Plumbing's sewer connection (a manhole on the public main, or a tap on it) is a
 * `kernel.gravity_outfall` row, so the kernel's walk ends there exactly as it
 * ends at a civil add-on's storm structure. The findings read every drawn gravity
 * drainage branch between a fixture/open end and the outfall: the inverts it reaches,
 * its slope, each branch's flood-level rim against the upstream manhole rim, and
 * whether an above-rim branch improperly discharges through a backwater valve.
 * Vent piping and non-fixture terminal accessories (cleanouts, VTRs, AAVs) are
 * excluded from gravity branch-head checks. Nothing is guessed: a missing invert
 * or rim says what to add.
 */

/** A sewer connection as an outfall: a public sewer can surcharge, so it always asks about backwater. */
export const SEWER_CONNECTION_OUTFALL: GravityOutfallRow = {
  id: "sewer_connection",
  label: "Sewer connection",
  kinds: ["part"],
  read: (el, elements) => {
    const c = sewerConnectionOf(elements, el.id);
    return c ? { elementId: c.id, label: c.label, invertMm: c.invertMm, rimMm: c.rimMm, backwater: true } : null;
  },
};

/** A point-of-connection / drain outfall terminal (to storm, to sewer, to approved receptor, or to existing). */
export const DRAIN_OUTFALL: GravityOutfallRow = {
  id: "drain_outfall",
  label: "Drain outfall",
  kinds: ["part"],
  read: (el, elements) => {
    const o = drainOutfallOf(elements, el.id);
    return o ? { elementId: o.id, label: o.label, invertMm: o.invertMm, rimMm: o.rimMm, backwater: o.destination === "to_sewer" } : null;
  },
};

export type OutfallWalkFindingCode =
  | "no_outfall"
  | "invert_missing"
  | "below_invert"
  | "runs_uphill"
  | "rim_missing"
  | "backwater_required"
  | "through_backwater_above_rim";

export interface OutfallWalkFinding {
  readonly code: OutfallWalkFindingCode;
  readonly message: string;
  /** What Select highlights (the low point, the uphill pipe, the branch). */
  readonly selectIds: readonly ElementId[];
  /** The fix the Checklist offers, in words, what it places, and on which pipe. */
  readonly fix?: { readonly label: string; readonly places: OutfallFixPart; readonly at: ElementId };
}

/** What a sewer walk fix places: the starter sewage ejector or backwater valve. */
export type OutfallFixPart = "ejector" | "backwater_valve";

/** The starter part types the fixes place (Plumbing's library). */
export const OUTFALL_FIX_TYPE_IDS: Readonly<Record<OutfallFixPart, string>> = {
  ejector: "builtin:plumbing-sewage-ejector@1",
  backwater_valve: "builtin:plumbing-backwater-valve@1",
};

/** One drawn pipe on the walk, in flow order: its invert where flow enters and where it leaves. */
export interface OutfallProfileRow {
  readonly segmentId: ElementId;
  readonly upstreamInvertMm: number;
  readonly downstreamInvertMm: number;
  /** Fall toward the outfall, in/ft; negative when it rises. */
  readonly slopeInPerFt: number;
}

export interface OutfallWalkReport {
  readonly outfall: GravityOutfall | null;
  readonly path: readonly ElementId[];
  readonly profile: readonly OutfallProfileRow[];
  readonly findings: readonly OutfallWalkFinding[];
}

export type FloodRimSource = "fixture_rim" | "part_offset" | "floor";

/** Per-branch summary produced by `outfallAuditAt` for scripts, calcs, and checklists. */
export interface OutfallBranchSummary {
  readonly headSegmentId: ElementId;
  readonly fixtureId: ElementId | null;
  readonly fixtureMark: string | null;
  readonly levelId: ElementId | null;
  readonly levelName: string | null;
  readonly floodRimMm: number | null;
  readonly floodRimSource: FloodRimSource;
  readonly downstreamInvertMm: number | null;
  readonly protectedByValve: boolean;
  readonly findings: readonly OutfallWalkFinding[];
}

/** Aggregate audit of every gravity drainage branch reaching one outfall. */
export interface OutfallAuditReport {
  readonly outfall: GravityOutfall | null;
  readonly branches: readonly OutfallBranchSummary[];
  readonly findings: readonly OutfallWalkFinding[];
}

function levelFloorMm(elements: Elements, levelId: ElementId | undefined): number | null {
  const level = levelId ? elements[levelId] : undefined;
  return level?.kind === "level" ? level.elevationMm : null;
}

function levelName(elements: Elements, levelId: ElementId | undefined): string | null {
  const level = levelId ? elements[levelId] : undefined;
  return level?.kind === "level" ? level.name : null;
}

/** True when a run element belongs to a vent system (never walked as a gravity drain). */
function isVentRunElement(elements: Elements, el: BimElement): boolean {
  if (el.kind !== "run_segment" && el.kind !== "run_fitting") return false;
  const sys = elements[el.systemId];
  if (sys?.kind !== "mep_system") return false;
  return sys.systemKind === "vent" || serviceOf(sys.systemKind) === "vent";
}

/** True when a terminal part is a cleanout or vent terminal (not a drainage fixture). */
function isNonFixtureTerminal(elements: Elements, el: BimElement | undefined): boolean {
  if (el?.kind !== "part") return false;
  if (isCleanoutPart(elements, el)) return true;
  const type = elements[el.typeId];
  const label = type?.kind === "part_type" ? `${type.definition.familyName} ${type.definition.typeName}` : "";
  if (/vent\s*through\s*roof|air\s*admittance|vent\s*terminal|roof\s*vent\s*cap/i.test(label)) return true;
  if (type?.kind === "part_type") {
    const connType = type.definition.typeValues.default_connection_type;
    if (typeof connType === "string" && /^(VTR|AAV|FCO|WCO|GCO|CO)$/i.test(connType.trim())) return true;
  }
  return /^(VTR|AAV|GCO)(?:[-_\s]|\d|$)/i.test(el.mark.trim()) || /vent-through-roof|air-admittance/i.test(el.typeId);
}

/** A pipe's invert at a point on its centreline, mm above project zero. */
function invertAt(elements: Elements, seg: RunSegment, z: number): number | null {
  const floor = levelFloorMm(elements, seg.levelId);
  if (floor === null) return null;
  const inside = seg.size.shape === "pipe" ? pipeDims(seg.size).idMm : 0;
  return floor + z - inside / 2;
}

/** A pipe oriented toward the next record on its path to the outfall. */
function profileRow(elements: Elements, seg: RunSegment, next: ElementId | undefined): OutfallProfileRow | null {
  const endLeads = next !== undefined && seg.links.end?.elementId === next;
  const startLeads = next !== undefined && seg.links.start?.elementId === next;
  const down = startLeads && !endLeads ? seg.start : seg.end;
  const up = down === seg.start ? seg.end : seg.start;
  const upInvert = invertAt(elements, seg, up.z);
  const downInvert = invertAt(elements, seg, down.z);
  if (upInvert === null || downInvert === null) return null;
  const planFt = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y) / MM_PER_FT;
  return { segmentId: seg.id, upstreamInvertMm: upInvert, downstreamInvertMm: downInvert, slopeInPerFt: planFt > 1e-6 ? (upInvert - downInvert) / MM_PER_IN / planFt : 0 };
}

function startLevel(elements: Elements, start: BimElement | undefined, profile: readonly OutfallProfileRow[]): ElementId | undefined {
  if (start?.kind === "part" || start?.kind === "run_segment" || start?.kind === "run_fitting") return start.levelId;
  const first = profile[0] ? elements[profile[0].segmentId] : undefined;
  return first?.kind === "run_segment" ? first.levelId : undefined;
}

/**
 * Flood-level rim elevation (mm above project zero) for IPC 715.1 backwater evaluation.
 * Uses the terminal fixture's `rim_height` parameter (`levelFloor + offsetMm + rim_height`)
 * when available, then `levelFloor + offsetMm` for elevated wall-hung parts, and falls back
 * to floor slab elevation for floor drains (`rim_height: 0`) or open pipe ends.
 */
function floodRimForPart(
  elements: Elements,
  part: PartInstance,
  fallbackLevelId: ElementId | undefined,
): { readonly elevationMm: number | null; readonly source: FloodRimSource; readonly levelId: ElementId | undefined } {
  const levelId = part.levelId ?? fallbackLevelId;
  const floor = levelFloorMm(elements, levelId);
  if (floor === null) return { elevationMm: null, source: "floor", levelId };
  const rimHeight = drainageParam(elements, part, "rim_height");
  if (typeof rimHeight === "number" && Number.isFinite(rimHeight)) {
    return { elevationMm: floor + part.offsetMm + rimHeight, source: "fixture_rim", levelId };
  }
  if (Number.isFinite(part.offsetMm) && part.offsetMm > 0) {
    return { elevationMm: floor + part.offsetMm, source: "part_offset", levelId };
  }
  return { elevationMm: floor, source: "floor", levelId };
}

type LinkTerminal =
  | { readonly kind: "open" }
  | { readonly kind: "fixture"; readonly part: PartInstance }
  | { readonly kind: "interior" };

/**
 * Inspects one end of a drainage segment, stepping across inline 2-port
 * transition fittings (e.g. 1-1/2" -> 2" fixture reducers or couplings)
 * so fixtures connected through a reducer are still recognised as branch heads.
 */
function terminalAtLink(
  elements: Elements,
  segId: ElementId,
  link: { readonly elementId: ElementId; readonly port: string } | undefined,
  graph?: Map<string, DrainNode>,
): LinkTerminal {
  if (!link) return { kind: "open" };
  let prevKey: string = segId;
  const firstEl = elements[link.elementId];
  if (!firstEl) return { kind: "open" };
  let currKey = firstEl.kind === "part" ? partNode(link.elementId, link.port) : link.elementId;
  const seen = new Set<string>([prevKey]);
  for (let hop = 0; hop < 6; hop++) {
    if (seen.has(currKey)) return { kind: "interior" };
    seen.add(currKey);
    const sep = currKey.indexOf("#");
    const currEl = elements[sep < 0 ? currKey : currKey.slice(0, sep)];
    if (!currEl) return { kind: "interior" };
    if (currEl.kind === "part") {
      if (outfallOf(currEl, elements) !== null) return { kind: "interior" };
      if (isNonFixtureTerminal(elements, currEl)) return { kind: "interior" };
      const neighbours = graph ? graph.get(currKey)?.neighbours : runNeighbours(elements, currKey);
      if (neighbours && neighbours.length === 1) return { kind: "fixture", part: currEl };
      return { kind: "interior" };
    }
    if (currEl.kind === "run_fitting") {
      // Pure 2-port inline transition (reducer / adapter / coupling): step through to check the far side.
      const neighbours = graph ? graph.get(currKey)?.neighbours : runNeighbours(elements, currKey);
      if (!neighbours || neighbours.length !== 2) return { kind: "interior" };
      const [first, second] = neighbours;
      if (first === undefined || second === undefined) throw new Error(`Drain fitting ${currKey} has a connection that doesn't say what it joins.`);
      const nextKey = first === prevKey ? second : first;
      prevKey = currKey;
      currKey = nextKey;
      continue;
    }
    return { kind: "interior" };
  }
  return { kind: "interior" };
}

function terminalFixtureOnSegment(
  elements: Elements,
  seg: RunSegment,
  downstreamId: ElementId | undefined,
  graph?: Map<string, DrainNode>,
): PartInstance | null {
  for (const link of [seg.links.start, seg.links.end]) {
    if (!link) continue;
    if (downstreamId !== undefined && link.elementId === downstreamId) continue;
    const term = terminalAtLink(elements, seg.id, link, graph);
    if (term.kind === "fixture") return term.part;
  }
  return null;
}

function uphillFinding(row: OutfallProfileRow, outfall: GravityOutfall): OutfallWalkFinding {
  return { code: "runs_uphill", message: `${row.segmentId} runs uphill toward ${outfall.label}: slope it down toward ${outfall.label}`, selectIds: [row.segmentId] };
}

function branchFindings(
  elements: Elements,
  outfall: GravityOutfall,
  last: OutfallProfileRow | undefined,
  low: OutfallProfileRow | undefined,
  levelId: ElementId | undefined,
  floodRimMm: number | null,
  branch: ElementId,
  protectedByValve: boolean,
  units: UnitSystem,
): OutfallWalkFinding[] {
  const findings: OutfallWalkFinding[] = [];
  if (outfall.invertMm === null) {
    findings.push({ code: "invert_missing", message: `Can't check the fall to ${outfall.label} yet: add its invert`, selectIds: [outfall.elementId] });
  } else if (low && last && last.downstreamInvertMm < outfall.invertMm - 0.5) {
    findings.push({
      code: "below_invert",
      message: `Building sewer reaches ${outfall.label} ${lengthText(outfall.invertMm - last.downstreamInvertMm, units)} below its invert: it can't drain by gravity`,
      selectIds: [low.segmentId],
      fix: { label: "Add an ejector here", places: "ejector", at: low.segmentId },
    });
  }

  if (outfall.backwater) {
    if (outfall.rimMm === null) {
      findings.push({ code: "rim_missing", message: `Can't check for backwater yet: add ${outfall.label}'s rim`, selectIds: [outfall.elementId] });
    } else if (floodRimMm !== null) {
      if (floodRimMm < outfall.rimMm - 0.5 && !protectedByValve) {
        findings.push({
          code: "backwater_required",
          message: `Fixtures on ${levelName(elements, levelId) ?? "this level"} sit below ${outfall.label}'s rim: a backwater valve is required on their branch`,
          selectIds: [branch],
          fix: { label: "Place a backwater valve", places: "backwater_valve", at: branch },
        });
      } else if (floodRimMm >= outfall.rimMm - 0.5 && protectedByValve) {
        findings.push({
          code: "through_backwater_above_rim",
          message: `Fixtures on ${levelName(elements, levelId) ?? "this level"} sit above ${outfall.label}'s rim and should not drain through a backwater valve`,
          selectIds: [branch],
        });
      }
    }
  }
  return findings;
}

/** The drawn drain from `fromId` to its outfall, with what is wrong on the way, in words. */
export function outfallWalk(model: ModelState, fromId: ElementId): OutfallWalkReport {
  const elements = model.elements;
  const walk = walkToOutfall(model, fromId);
  if ("refused" in walk) return { outfall: null, path: [], profile: [], findings: [{ code: "no_outfall", message: walk.refused, selectIds: [fromId] }] };
  const { outfall, path } = walk;
  const profile: OutfallProfileRow[] = [];
  path.forEach((id, index) => {
    const seg = elements[id];
    const row = seg?.kind === "run_segment" && seg.domain === "pipe" ? profileRow(elements, seg, path[index + 1]) : null;
    if (row) profile.push(row);
  });
  const findings: OutfallWalkFinding[] = [];

  for (const row of profile) {
    if (row.slopeInPerFt < -1e-3) {
      findings.push(uphillFinding(row, outfall));
    }
  }

  const last = profile[profile.length - 1];
  const low = last && profile.reduce((a, b) => (b.downstreamInvertMm < a.downstreamInvertMm ? b : a), last);
  const startEl = elements[fromId];
  let levelId = startLevel(elements, startEl, profile);
  let floodRimMm = levelFloorMm(elements, levelId);
  if (startEl?.kind === "part" && outfallOf(startEl, elements) === null && !isNonFixtureTerminal(elements, startEl)) {
    const rim = floodRimForPart(elements, startEl, levelId);
    levelId = rim.levelId;
    floodRimMm = rim.elevationMm;
  } else if (startEl?.kind === "run_segment") {
    const firstDown = path[1];
    const fixture = terminalFixtureOnSegment(elements, startEl, firstDown);
    if (fixture) {
      const rim = floodRimForPart(elements, fixture, startEl.levelId);
      levelId = rim.levelId;
      floodRimMm = rim.elevationMm;
    }
  }
  const protectedByValve = path.some((id) => drainageRoleOf(elements, elements[id]) === "backwater_valve");
  findings.push(...branchFindings(elements, outfall, last, low, levelId, floodRimMm, profile[0]?.segmentId ?? fromId, protectedByValve, unitSystemOf(model)));
  return { outfall, path, profile, findings };
}

/**
 * The command a fix runs: the starter ejector at the low point's downstream
 * end, or the starter backwater valve halfway along the branch, on that
 * pipe's level at its height. The part arrives placed and unconnected; the
 * person connects it on the pipe. Refuses in words when Plumbing's starter
 * library isn't here.
 */
export function outfallFixCommand(model: ModelState, fix: NonNullable<OutfallWalkFinding["fix"]>, partId: string): Command | { readonly refused: string } {
  const seg = model.elements[fix.at];
  if (seg?.kind !== "run_segment") return { refused: `${fix.at} isn't a drawn pipe any more: walk the drain again` };
  const typeId = OUTFALL_FIX_TYPE_IDS[fix.places];
  const pinned = model.elements[typeId]?.kind === "part_type";
  const entry = pinned ? undefined : builtinPartType(typeId);
  if (!pinned && !entry) return { refused: `${fix.places === "ejector" ? "A sewage ejector" : "A backwater valve"} comes from Plumbing and gas's starter library, which isn't on here: turn on Plumbing and gas` };
  const at = fix.places === "ejector" ? seg.end : { x: (seg.start.x + seg.end.x) / 2, y: (seg.start.y + seg.end.y) / 2, z: (seg.start.z + seg.end.z) / 2 };
  return { type: "place_part", partId, typeId, ...(entry ? { partType: entry.definition } : {}), levelId: seg.levelId, position: { x: at.x, y: at.y }, offsetMm: at.z };
}

interface DrainNode {
  readonly element: BimElement;
  readonly neighbours: string[];
  readonly upstream: string[];
  readonly outfall: GravityOutfall | null;
  distance?: number;
  downstream?: DrainNode;
  row?: OutfallProfileRow;
  first?: OutfallProfileRow;
  last?: OutfallProfileRow;
  low?: OutfallProfileRow;
  protectedByValve?: boolean;
  destination?: ElementId;
}

/** Index just the connected gravity drainage run (excluding vent runs). A part's connectors remain distinct graph nodes. */
function connectedDrains(elements: Elements, starts: string[]): Map<string, DrainNode> {
  const graph = new Map<string, DrainNode>();
  const queue = new Set(starts);
  for (const node of queue) {
    const separator = node.indexOf("#");
    const element = elements[separator < 0 ? node : node.slice(0, separator)];
    if (!element || isVentRunElement(elements, element)) continue;
    const rawNeighbours = runNeighbours(elements, node);
    const neighbours: string[] = [];
    for (const next of rawNeighbours) {
      const nextSep = next.indexOf("#");
      const nextEl = elements[nextSep < 0 ? next : next.slice(0, nextSep)];
      if (!nextEl || isVentRunElement(elements, nextEl)) continue;
      neighbours.push(next);
      queue.add(next);
    }
    graph.set(node, { element, neighbours, upstream: [], outfall: outfallOf(element, elements) });
  }
  for (const [node, drain] of graph) {
    for (const next of drain.neighbours) graph.get(next)?.upstream.push(node);
  }
  return graph;
}

/**
 * Distances to the nearest outfall let each pipe pick the same shortest path as
 * `walkToOutfall`, including its neighbour-order tie break in a loop or between outfalls.
 */
function routeToOutfalls(elements: Elements, graph: Map<string, DrainNode>): void {
  const queue: DrainNode[] = [];
  for (const node of graph.values()) {
    if (node.outfall) {
      node.distance = 0;
      node.destination = node.outfall.elementId;
      queue.push(node);
    }
  }
  for (const node of queue) {
    const distance = node.distance as number;
    for (const key of node.upstream) {
      const upstream = graph.get(key);
      if (upstream && upstream.distance === undefined) {
        upstream.distance = distance + 1;
        queue.push(upstream);
      }
    }
    if (distance === 0) continue;
    for (const key of node.neighbours) {
      const next = graph.get(key);
      if (next?.distance === distance - 1) {
        node.downstream = next;
        node.destination = next.destination;
        summariseDrain(elements, node, next);
        break;
      }
    }
  }
}

/** Downstream summaries are ready in distance order, including paths shared by many heads. */
function summariseDrain(elements: Elements, node: DrainNode, next: DrainNode): void {
  const el = node.element;
  const row = el.kind === "run_segment" && el.domain === "pipe" ? profileRow(elements, el, next.element.id) : null;
  if (row) node.row = row;
  node.first = row ?? next.first;
  node.last = next.last ?? node.first;
  node.low = next.low;
  // The single-head report starts its minimum at the last pipe, then takes
  // the first strictly lower point in flow order. Preserve that fix target on ties.
  if (
    row &&
    (!node.low ||
      row.downstreamInvertMm < node.low.downstreamInvertMm ||
      (row.downstreamInvertMm === node.low.downstreamInvertMm && node.low !== node.last))
  ) {
    node.low = row;
  }
  node.protectedByValve = next.protectedByValve || drainageRoleOf(elements, el) === "backwater_valve";
}

function isBranchHead(elements: Elements, graph: Map<string, DrainNode>, seg: RunSegment): boolean {
  return [seg.links.start, seg.links.end].some((link) => {
    const term = terminalAtLink(elements, seg.id, link, graph);
    return term.kind === "open" || term.kind === "fixture";
  });
}

/**
 * Full structured audit of every fixture and open-ended gravity drainage branch
 * reaching `outfallId` (O(N) reverse-BFS; shares downstream suffix checks across siblings).
 */
export function outfallAuditAt(model: ModelState, outfallId: ElementId): OutfallAuditReport {
  const elements = model.elements;
  const part = elements[outfallId];
  if (part?.kind !== "part") return { outfall: null, branches: [], findings: [] };
  const outfall = outfallOf(part, elements);
  if (!outfall) return { outfall: null, branches: [], findings: [] };
  const graph = connectedDrains(
    elements,
    Object.keys(part.links ?? {}).map((port) => partNode(part.id, port)),
  );
  routeToOutfalls(elements, graph);
  const findings: OutfallWalkFinding[] = [];
  const branches: OutfallBranchSummary[] = [];
  const checked = new Set<DrainNode>();
  const seen = new Set<string>();

  for (const head of graph.values()) {
    const seg = head.element;
    if (head.destination !== outfallId || seg.kind !== "run_segment" || seg.domain !== "pipe" || !isBranchHead(elements, graph, seg)) continue;
    const branchOwnFindings: OutfallWalkFinding[] = [];
    // Only check paths actually serving a head. Siblings share the checked suffix.
    for (let at: DrainNode | undefined = head; at && !checked.has(at); at = at.downstream) {
      checked.add(at);
      if (at.row && at.row.slopeInPerFt < -1e-3) {
        const up = uphillFinding(at.row, outfall);
        findings.push(up);
        branchOwnFindings.push(up);
      }
    }
    const fixture = terminalFixtureOnSegment(elements, seg, head.downstream?.element.id, graph);
    const rim = fixture
      ? floodRimForPart(elements, fixture, seg.levelId)
      : { elevationMm: levelFloorMm(elements, seg.levelId), source: "floor" as const, levelId: seg.levelId };
    const localFindings = branchFindings(
      elements,
      outfall,
      head.last,
      head.low,
      rim.levelId,
      rim.elevationMm,
      head.first?.segmentId ?? seg.id,
      head.protectedByValve === true,
      unitSystemOf(model),
    );
    for (const finding of localFindings) {
      branchOwnFindings.push(finding);
      const key = JSON.stringify([finding.code, finding.message, finding.selectIds]);
      if (!seen.has(key)) findings.push(finding);
      seen.add(key);
    }
    branches.push({
      headSegmentId: seg.id,
      fixtureId: fixture ? fixture.id : null,
      fixtureMark: fixture ? fixture.mark.trim() || fixture.id : null,
      levelId: rim.levelId ?? null,
      levelName: levelName(elements, rim.levelId),
      floodRimMm: rim.elevationMm,
      floodRimSource: rim.source,
      downstreamInvertMm: head.last?.downstreamInvertMm ?? null,
      protectedByValve: head.protectedByValve === true,
      findings: branchOwnFindings,
    });
  }
  return { outfall, branches, findings };
}

/** Findings for the fixture and open-ended branches that drain to this outfall. */
export function outfallWalkFindingsAt(model: ModelState, outfallId: ElementId): OutfallWalkFinding[] {
  return [...outfallAuditAt(model, outfallId).findings];
}
