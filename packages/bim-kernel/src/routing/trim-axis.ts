import { carryCappedEnd } from "./trim-capped-end";
import { wouldTilt } from "./own-line";
import { moveTrimEnd } from "./trim-end";
import { finish, refuse, type CommandError, type ExecuteResult } from "../command-core";
import type { Command } from "../commands";
import { serviceById } from "../services/registry";
import { Chain, stepCode } from "./command-chain";
import { fittingFamily } from "./fittings/library";
import { lengthText, unitSystemOf, type UnitSystem } from "../display-units";
import { TrackedReader } from "../model";
import { draftElements } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState } from "../types";
import { chooseFitting, roomForFittings } from "./commands";
import { add3, angleBetween, dir3, dot3, len3, round3, scale3, segmentAxis, sub3, withLink } from "./geometry";
import { isGravity } from "./pipe/design";
import { shortestStraightMm } from "./pipe/geometry";
import { isPumpedSegment, turnOrientation } from "./pipe/gravity";
import { hostedPipeLayout, hostedSlidePlan } from "./pipe/run-checks";
import { pipeTurnAngles } from "./pipe/turn-angles";
import { anyAngleTurnLimit, elbowTurnFor } from "./route-angles";
import { fittingLabel, sameSize, sizeLabel, systemRules, transitionReason } from "./rules";
import { ELBOW_FITTING, type HostedOn, type MepSystem, type RunFitting, type RunPoint, type RunSegment, type RunSize } from "./types";
import { PIPE_TURN_TOLERANCE_DEG, branchClearance, runLabel } from "./validate";

/**
 * `trim_extend_runs` with `mode: "axis"`: one straight run grows or shrinks
 * along its own axis. It is the only trim/extend a riser or stack can take,
 * since a vertical run has no plan line to meet a boundary with.
 *
 * - The moved end is open or capped. A cap moves with it. A joined end stays fixed
 *   unless carryToCapId explicitly identifies a connected inline assembly.
 * - Takeoffs hosted on the run stay where they are. A trim that would cut
 *   through one refuses and names it, except the one named by `toFittingId`.
 * - `toFittingId` trims the run back to a takeoff hosted on it (a
 *   header tee on a riser, say). The run ends there, the cap that closed the trimmed
 *   leg goes, and the takeoff becomes the fitting the two remaining legs
 *   need: an elbow when the turn is one the system's elbows make, else
 *   (`closeWith: "cap"`, or `"auto"` when no elbow fits) the takeoff stays
 *   and the run is capped as close past it as its fittings allow.
 * - A branch smaller than the run turns on an elbow at the run's size with a
 *   reducer on the branch just past it (the branch's first stretch takes the
 *   run's size through `resize_stretch`, then the same-size elbow trim runs,
 *   in one edit), or on one reducing elbow where the system's elbow family
 *   is made reducing (`FittingFamily.reducing`). `closeWith` elbow does
 *   this; `"auto"` does it on systems whose service drains back by gravity
 *   (a capped leg below the takeoff can't drain), and caps past the takeoff
 *   elsewhere.
 * - `cap: true` (with `toHeightMm` or `byMm`) caps the moved end when it is
 *   open; a cap already there moves with it. `byMm: 0` caps an open end where
 *   it is, the way to close a run left open in place (#1345).
 * - Every cap past a takeoff is placed by measuring the result the way the
 *   run validator does (`branchClearance` for non-pipe runs, hosted
 *   fitting bodies for pipe), so a trim never refuses its own cap (#1345).
 */
export interface AxisTrimCommand {
  readonly primaryId: string;
  readonly end?: "start" | "end" | "top" | "bottom" | undefined;
  readonly toHeightMm?: number | undefined;
  readonly byMm?: number | undefined;
  readonly toFittingId?: string | undefined;
  readonly carryToCapId?: string | undefined;
  readonly closeWith?: "auto" | typeof ELBOW_FITTING | "cap" | undefined;
  /** With `toHeightMm` or `byMm`: cap the moved end when it is open. `byMm: 0` caps it where it is. */
  readonly cap?: boolean | undefined;
  readonly idPrefix: string;
}

type End = "start" | "end";
type Execute = (model: ModelState, command: Command) => ExecuteResult;

/** The fitting a takeoff can become: an elbow turning `deg`, reducing when the branch is smaller than the run; or why none. */
type ElbowPlan = { readonly deg: number; readonly reducing: boolean } | string;

/** Services that drain back by gravity: a capped leg below a takeoff holds water, so trim prefers an elbow there. */
function drainsBack(sys: MepSystem): boolean {
  return serviceById(sys.systemKind)?.regime === "gravity";
}

/** Across a size, for comparing a branch with its run (null: shapes that don't compare). */
function across(size: RunSize): readonly number[] | null {
  switch (size.shape) {
    case "pipe":
      return [size.nominalMm];
    case "round":
      return [size.diameter];
    case "rect":
    case "oval":
      return [size.width, size.height];
    default:
      return [size.tradeSizeMm];
  }
}

/** True when `branch` is no larger than `run` every way across (and not the same size). */
function smallerThan(branch: RunSize, run: RunSize): boolean {
  const b = across(branch);
  const r = across(run);
  if (!b || !r || b.length !== r.length || sameSize(branch, run)) return false;
  return b.every((v, i) => {
    const w = r[i];
    return w !== undefined && v <= w + 1e-6;
  });
}

const other = (end: End): End => (end === "start" ? "end" : "start");

function systemOf(model: ModelState, seg: RunSegment): MepSystem {
  const sys = model.elements[seg.systemId];
  if (sys?.kind !== "mep_system") refuse("element_not_found", `The ${runLabel(model.elements, seg)} has no system`, [seg.id]);
  return sys;
}

/** The cap closing `end` of `seg`, `null` when the end is open, or the element that holds it otherwise. */
function endState(elements: Readonly<Record<string, BimElement>>, seg: RunSegment, end: End): { readonly kind: "open" } | { readonly kind: "cap"; readonly cap: RunFitting } | { readonly kind: "joined"; readonly to: BimElement | undefined } {
  const link = seg.links[end];
  if (!link) return { kind: "open" };
  const to = elements[link.elementId];
  if (to?.kind === "run_fitting" && to.fittingType === "cap" && !to.host && to.ports.length === 1) return { kind: "cap", cap: to };
  return { kind: "joined", to };
}

function endWords(seg: RunSegment, end: End): string {
  const vertical = Math.abs(segmentAxis(seg).z) > 1e-6;
  if (!vertical) return `${end} end`;
  const other = end === "start" ? seg.end : seg.start;
  const here = end === "start" ? seg.start : seg.end;
  return here.z > other.z ? "top" : "bottom";
}

/** Resolve `top` / `bottom` to a stored end; auto-pick when absent. */
function pickEnd(model: ModelState, seg: RunSegment, cmd: AxisTrimCommand, fitting: RunFitting | null): End {
  const name = runLabel(model.elements, seg);
  const axis = segmentAxis(seg);
  if (cmd.end === "top" || cmd.end === "bottom") {
    if (Math.abs(axis.z) < 1e-6) refuse("invalid_value", `The ${name} is level: it has no top or bottom end; say start or end`, [seg.id]);
    const startHigher = seg.start.z > seg.end.z;
    return (cmd.end === "top") === startHigher ? "start" : "end";
  }
  if (cmd.end) return cmd.end;
  // A height past one end extends that end.
  if (cmd.toHeightMm !== undefined && Math.abs(axis.z) > 1e-6) {
    const hi: End = seg.start.z >= seg.end.z ? "start" : "end";
    const lo = other(hi);
    if (cmd.toHeightMm > seg[hi].z) return hi;
    if (cmd.toHeightMm < seg[lo].z) return lo;
  }
  // Otherwise the free end: a capped end (a dead leg) before an open one (an open terminal, say).
  const score = (end: End): number => {
    const st = endState(model.elements, seg, end);
    return st.kind === "cap" ? 2 : st.kind === "open" ? 1 : 0;
  };
  const s = score("start");
  const e = score("end");
  if (s === 0 && e === 0) refuse("already_exists", `Both ends of the ${name} are connected; trim or extend moves an open or capped end. Disconnect one first`, [seg.id]);
  if (s === e) {
    const what = fitting ? `which side of the ${runLabel(model.elements, fitting)} to trim` : "which end to move";
    refuse("invalid_value", `Both ends of the ${name} are ${s === 2 ? "capped" : "open"}: say ${what} with end: ${Math.abs(axis.z) > 1e-6 ? '"top" or "bottom"' : '"start" or "end"'}`, [seg.id]);
  }
  return s > e ? "start" : "end";
}

/** Station (distance from `seg.start`) the moved end goes to. */
function targetStation(model: ModelState, seg: RunSegment, end: End, cmd: AxisTrimCommand, length: number): number {
  const name = runLabel(model.elements, seg);
  if (cmd.byMm !== undefined) return end === "end" ? length + cmd.byMm : -cmd.byMm;
  if (cmd.toHeightMm !== undefined) {
    const dz = seg.end.z - seg.start.z;
    if (Math.abs(dz) < 1e-6) refuse("invalid_value", `The ${name} is level: give byMm (how far) instead of a height`, [seg.id]);
    return ((cmd.toHeightMm - seg.start.z) / dz) * length;
  }
  refuse("invalid_value", "Axis trim/extend needs one of toHeightMm, byMm or toFittingId");
}

function checkHosted(model: ModelState, working: Record<string, BimElement>, before: RunSegment, after: RunSegment, units: UnitSystem): void {
  if (after.domain !== "pipe" || after.branches.length === 0) return;
  const was = hostedSlidePlan(hostedPipeLayout(model.elements, before));
  const now = hostedSlidePlan(hostedPipeLayout(working, after));
  const wasClear = was.ok && was.slides.length === 0;
  if (!wasClear || (now.ok && now.slides.length === 0)) return;
  const name = runLabel(model.elements, before);
  if (!now.ok) {
    refuse("min_straight_length", `The ${name} would be too short for its takeoffs: they need ${lengthText(now.needMm, units, { round: "up" })} of straight pipe and it would have ${lengthText(now.haveMm, units)}`, [before.id, ...before.branches]);
  }
  const [first] = now.slides;
  if (!first) throw new Error(`The slide plan for the ${name} names no fitting to move.`);
  // What the takeoff's body needs past its centre, and the straight pipe the trim leaves there.
  const layout = hostedPipeLayout(working, after);
  const span = layout.spans.find((sp) => sp.id === first.id);
  const room = span ? `: it needs ${lengthText(span.half, units, { round: "up" })} of straight pipe past its centre and the trim leaves ${lengthText(Math.max(0, Math.min(span.s - layout.lo, layout.hi - span.s)), units)}` : "";
  refuse("min_straight_length", `Trimming the ${name} there leaves no room for the ${first.name} (${first.id}) at its end${room}; trim back to it with toFittingId, or stop further from it`, [before.id, asElementId(first.id)]);
}

export function executeAxisTrimExtend(model: ModelState, cmd: AxisTrimCommand, exec?: Execute): ExecuteResult {
  const given = [cmd.toHeightMm, cmd.byMm, cmd.toFittingId].filter((v) => v !== undefined).length;
  if (given !== 1) refuse("invalid_value", "Axis trim/extend takes exactly one of toHeightMm, byMm or toFittingId");
  if (cmd.closeWith !== undefined && cmd.toFittingId === undefined) refuse("invalid_value", "closeWith applies only when trimming back to a takeoff (toFittingId)");
  if (cmd.cap !== undefined && cmd.toFittingId !== undefined) refuse("invalid_value", 'cap goes with toHeightMm or byMm; to cap the run past a takeoff, use closeWith: "cap"');

  const seg0 = model.elements[asElementId(cmd.primaryId)];
  if (!seg0) refuse("element_not_found", `Run ${cmd.primaryId} does not exist`, [asElementId(cmd.primaryId)]);
  if (seg0.kind !== "run_segment") refuse("wrong_kind", `${cmd.primaryId} is not a straight run segment`, [seg0.id]);
  const seg: RunSegment = seg0;
  const name = runLabel(model.elements, seg);
  if (seg.flex) refuse("unsupported_geometry", `Cannot trim or extend flexible run ${name}`, [seg.id]);

  let fitting: RunFitting | null = null;
  let takeoffAt: HostedOn | null = null;
  if (cmd.toFittingId !== undefined) {
    const f = model.elements[asElementId(cmd.toFittingId)];
    if (!f) refuse("element_not_found", `Fitting ${cmd.toFittingId} does not exist`, [asElementId(cmd.toFittingId)]);
    if (f.kind !== "run_fitting" || !f.host || f.host.segmentId !== seg.id || f.fittingType === "accessory") {
      refuse("invalid_value", `${cmd.toFittingId} is not a takeoff (tap, tee or wye) on the ${name}`, [f.id, seg.id]);
    }
    fitting = f;
    takeoffAt = f.host;
  }

  const units = unitSystemOf(model);
  const tol = model.settings.connectorToleranceMm;
  const length = len3(sub3(seg.end, seg.start));
  const axis = segmentAxis(seg);
  const end = pickEnd(model, seg, cmd, fitting);
  const fixed = other(end);
  const state = endState(model.elements, seg, end);
  const endName = endWords(seg, end);
  if (cmd.carryToCapId !== undefined && (cmd.byMm === undefined || !cmd.end || cmd.cap !== undefined || state.kind !== "joined")) {
    refuse("invalid_value", "carryToCapId requires an explicit joined end and byMm, without cap", [seg.id]);
  }
  if (state.kind === "joined" && cmd.carryToCapId === undefined) {
    const to = anyLabel(model, state.to);
    refuse("already_exists", `The ${endName} of the ${name} joins the ${to}; trim or extend moves an open or capped end. Disconnect it first`, [seg.id, ...(state.to ? [state.to.id] : [])]);
  }

  const reader = new TrackedReader(model);
  reader.get(seg.id);
  reader.get(seg.systemId);
  if (state.kind === "cap") reader.get(state.cap.id);
  for (const bid of seg.branches) reader.get(bid);
  const working = draftElements(model.elements);
  const touched = new Set<ElementId>([seg.id]);
  const removed: ElementId[] = [];
  const summary: string[] = [];

  // Where the moved end goes, as a station from seg.start.
  const station = takeoffAt ? takeoffAt.s : targetStation(model, seg, end, cmd, length);
  const keptLength = end === "end" ? station : length - station;
  if (keptLength <= tol) {
    refuse("invalid_value", `That ${cmd.byMm !== undefined && cmd.byMm < 0 ? "trim" : "height"} passes the other end of the ${name}; delete the run instead`, [seg.id]);
  }
  const inPlace = Math.abs(keptLength - length) < tol && !fitting;
  if (!inPlace && keptLength < shortestStraightMm(model.settings, seg.size) - 1e-3) {
    refuse("min_straight_length", `Trimming the ${name} there leaves ${lengthText(keptLength, units)}, less than the shortest straight piece`, [seg.id]);
  }
  if (inPlace && cmd.carryToCapId !== undefined) refuse("invalid_value", "The requested change is within connection tolerance", [seg.id]);
  if (inPlace && !(cmd.cap && state.kind === "open")) {
    const already = cmd.cap && state.kind === "cap" ? `The ${endName} of the ${name} is already capped` : `The ${name} already ends there`;
    return finish(reader, working, [], [], () => [], { summary: [already] });
  }

  // Takeoffs the trim passes refuse, all but the one it trims back to.
  if (keptLength < length) {
    for (const bid of seg.branches) {
      if (fitting && bid === fitting.id) continue;
      const b = model.elements[bid];
      if (b?.kind !== "run_fitting" || !b.host) continue;
      const s = b.host.s;
      const cut = end === "end" ? s >= station - tol : s <= station + tol;
      if (cut) {
        refuse("unsupported_geometry", `Trimming the ${endName} of the ${name} cuts through the ${runLabel(model.elements, b)} (${b.id}); remove that branch first, or trim back to it with toFittingId`, [seg.id, b.id]);
      }
    }
  }

  const point = (s: number): RunPoint => round3(add3(seg.start, scale3(axis, s)));
  const moved = (s: number): RunSegment => moveTrimEnd(reader, working, touched, seg, end, point(s));
  const moveCap = (cap: RunFitting, at: RunPoint): void => {
    working[cap.id] = { ...cap, position: at, ports: cap.ports.map((p) => ({ ...p, position: at })) };
    touched.add(cap.id);
  };
  const newCapId = state.kind === "cap" ? state.cap.id : uniqueId(working, `${cmd.idPrefix}-cap`);
  /** Close the open `end` of `next` with a new cap (the system's cap fitting), linked both ways. */
  const addCap = (next: RunSegment): RunSegment => {
    const sys = systemOf(model, seg);
    const at = end === "start" ? next.start : next.end;
    const into = dir3(sub3(next[fixed], at));
    const cap: RunFitting = {
      id: newCapId,
      kind: "run_fitting",
      version: 0,
      authoredRev: {},
      ...(seg.partition ? { partition: seg.partition } : {}),
      fittingType: "cap",
      label: fittingLabel("cap", systemRules(sys.systemKind), null),
      domain: seg.domain,
      systemId: seg.systemId,
      levelId: seg.levelId,
      position: at,
      ports: [{ id: "a", position: at, direction: into, size: seg.size, link: { elementId: seg.id, port: end } }],
      ...chooseFitting(sys, "cap", seg.domain, [seg.size], undefined, undefined).fields,
    };
    working[cap.id] = cap;
    touched.add(cap.id);
    const linked = withLink(next, end, { elementId: cap.id, port: "a" }) as RunSegment;
    working[linked.id] = linked;
    return linked;
  };

  if (!fitting || !takeoffAt) {
    if (inPlace) {
      // An open end capped where it is: the run keeps its length and its takeoffs.
      addCap(seg);
      summary.push(`Capped the ${endName} of the ${name} where it is (${newCapId})`);
      return finish(reader, working, touched, [], () => [], { summary });
    }
    let next = moved(station);
    working[next.id] = next;
    if (state.kind === "cap") moveCap(state.cap, end === "start" ? next.start : next.end);
    else if (cmd.cap) next = addCap(next);
    const room = roomForFittings(working, next, units);
    if (room) refuse("min_straight_length", `No room on the ${name}: it ${room}`, [seg.id]);
    checkHosted(model, working, seg, next, units);
    checkTakeoffClearance(model, working, seg, next, units);
    if (cmd.carryToCapId !== undefined) {
      const authored = carryCappedEnd(reader, working, touched, seg, end, cmd.carryToCapId, round3(sub3(next[end], seg[end])));
      summary.push(`Moved the inline part and cap ${cmd.carryToCapId} with the ${endName} of the ${name}`);
      return finish(reader, working, touched, authored,
        () => authored.map(a => ({ kind: "field_equals" as const, elementId: a.elementId, field: a.field, value: a.value })), { summary });
    }
    const delta = keptLength - length;
    const capped = state.kind === "cap" ? "; its cap moved with it" : cmd.cap ? ` and capped it (${newCapId})` : "";
    summary.push(`${delta > 0 ? "Extended" : "Trimmed"} the ${endName} of the ${name} ${lengthText(Math.abs(delta), units)}${capped}`);
    return finish(reader, working, touched, [], () => [], { summary });
  }

  // ---- Trim back to a takeoff.
  const f = fitting;
  const offset = takeoffAt.t;
  const branchPort = f.ports[0];
  if (!branchPort?.link) refuse("unsupported_geometry", `Nothing joins the ${runLabel(model.elements, f)}; trim to a height instead`, [f.id]);
  const branchLink = branchPort.link;
  const branchEl = model.elements[branchLink.elementId];
  reader.get(branchLink.elementId);
  const sys = systemOf(model, seg);
  const closeWith = cmd.closeWith ?? "auto";
  const corner = point(station);
  const dirIntoRun = dir3(sub3(seg[fixed], corner));
  const dirIntoBranch = branchPort.direction;

  const plan = ((): ElbowPlan => {
    if (branchEl?.kind !== "run_segment") return `the ${runLabel(model.elements, f)}'s branch joins the ${anyLabel(model, branchEl)}, not a straight piece`;
    const sizes = `its branch is ${sizeLabel(branchPort.size)} and the run ${sizeLabel(seg.size)}`;
    const same = sameSize(seg.size, branchPort.size);
    if (!same && !smallerThan(branchPort.size, seg.size)) return `${sizes}, and a branch larger than its run takes no elbow here`;
    if (!same) {
      const why = transitionReason(branchPort.size, seg.size);
      if (why) return `${sizes}: ${why.charAt(0).toLowerCase()}${why.slice(1)}`;
      if (!exec) return `${sizes}, and this caller can't place a reducer`;
    }
    if (offset !== undefined && Math.abs(offset) > 0.5) return "its branch leaves off the run's centreline";
    if (wouldTilt(branchEl, branchEl[other(branchLink.port as End)], corner)) return "its branch leaves a little above or below the run's centreline, and meeting it there would tilt the branch";
    const turn = Math.round((180 - angleBetween(dirIntoRun, dirIntoBranch)) * 100) / 100;
    const isPipe = seg.domain === "pipe";
    const pipeAngles = isPipe && seg.size.shape === "pipe" ? pipeTurnAngles(sys.systemKind, seg.size) : undefined;
    const maxTurn = anyAngleTurnLimit(seg.domain) ?? undefined;
    const elbow = elbowTurnFor(isPipe, turn, isPipe ? PIPE_TURN_TOLERANCE_DEG : 0.5, 1, pipeAngles, maxTurn);
    return typeof elbow === "string" ? elbow : { deg: elbow, reducing: !same };
  })();

  if (closeWith === ELBOW_FITTING && typeof plan === "string") {
    refuse("unsupported_geometry", `The ${runLabel(model.elements, f)} can't become an elbow: ${plan}. Trim with closeWith: "cap" to plug the run past it`, [seg.id, f.id]);
  }
  // A smaller branch: "auto" turns it with a reducer only where a capped leg would fail to drain back.
  const elbowWanted = typeof plan !== "string" && closeWith !== "cap" && (!plan.reducing || closeWith === ELBOW_FITTING || drainsBack(sys));

  const removeTrimmedCap = (): void => {
    if (state.kind !== "cap") return;
    delete working[state.cap.id];
    removed.push(state.cap.id);
  };

  if (elbowWanted && typeof plan !== "string" && branchEl?.kind === "run_segment") {
    const elbowDeg = plan.deg;
    const gravity = seg.domain === "pipe" && isGravity(sys.systemKind) && !isPumpedSegment(seg) && !isPumpedSegment(branchEl);
    const orientation = gravity ? turnOrientation(dirIntoRun, dirIntoBranch) : undefined;
    const choice = chooseFitting(sys, ELBOW_FITTING, seg.domain, [seg.size, branchEl.size], elbowDeg, undefined, orientation);
    // No reducing elbow in the system's library: the branch's first stretch takes the run's size, then the takeoff becomes a plain elbow.
    if (plan.reducing && fittingFamily(choice.fields.family ?? "")?.reducing !== true) {
      if (!exec) refuse("unsupported_geometry", `The ${runLabel(model.elements, f)} can't become an elbow: this caller can't place a reducer. Trim with closeWith: "cap" to plug the run past it`, [seg.id, f.id]);
      return reduceBranchThenElbow(model, cmd, exec, seg, f, branchEl, branchLink.port as End, units);
    }
    const next0 = moved(station);
    const elbowId = uniqueId(working, `${cmd.idPrefix}-f1`);
    // The branch piece now ends on the elbow; bring its end onto the run's centreline if the takeoff set it off.
    const bEnd = branchLink.port as End;
    let branch: RunSegment = branchEl;
    const bAt = branch[bEnd];
    const off = sub3(corner, bAt);
    if (len3(off) > 1e-3) {
      const bAxis = segmentAxis(branch);
      if (len3(sub3(off, scale3(bAxis, dot3(off, bAxis)))) > Math.max(tol, 1)) {
        refuse("unsupported_geometry", `The ${runLabel(model.elements, branch)} doesn't meet the ${name}'s centreline; trim with closeWith: "cap" instead`, [seg.id, f.id, branch.id]);
      }
      branch = moveTrimEnd(reader, working, touched, branch, bEnd, corner);
    }
    branch = withLink(branch, bEnd, { elementId: elbowId, port: "b" }) as RunSegment;
    const next = withLink({ ...next0, branches: next0.branches.filter((b) => b !== f.id) }, end, { elementId: elbowId, port: "a" }) as RunSegment;

    const insulation = seg.insulation ?? branch.insulation;
    const elbow: RunFitting = {
      id: elbowId,
      kind: "run_fitting",
      version: 0,
      authoredRev: {},
      ...(seg.partition ? { partition: seg.partition } : {}),
      fittingType: ELBOW_FITTING,
      label: fittingLabel(ELBOW_FITTING, systemRules(sys.systemKind), null, elbowDeg),
      domain: seg.domain,
      systemId: seg.systemId,
      levelId: seg.levelId,
      position: corner,
      angleDeg: elbowDeg,
      ports: [
        { id: "a", position: corner, direction: dirIntoRun, size: seg.size, link: { elementId: seg.id, port: end } },
        { id: "b", position: corner, direction: dir3(dirIntoBranch), size: branch.size, link: { elementId: branch.id, port: bEnd } },
      ],
      ...choice.fields,
      ...(insulation && takesInsulation(seg.size) ? { insulation } : {}),
    };
    working[next.id] = next;
    working[branch.id] = branch;
    working[elbow.id] = elbow;
    delete working[f.id];
    removed.push(f.id);
    removeTrimmedCap();
    touched.add(branch.id).add(elbow.id);

    for (const piece of [next, branch]) {
      const room = roomForFittings(working, piece, units);
      if (room) refuse("min_straight_length", `No room for the elbow on the ${runLabel(working, piece)}: it ${room}`, [piece.id]);
    }
    checkHosted(model, working, seg, next, units);
    checkHosted(model, working, branchEl, branch, units);
    summary.push(`Trimmed the ${endName} of the ${name} back to the ${runLabel(model.elements, f)} (${lengthText(length - keptLength, units)} removed)`);
    summary.push(`The ${runLabel(model.elements, f)} is now a ${elbowDeg}° ${plan.reducing ? `reducing elbow, ${sizeLabel(seg.size)} by ${sizeLabel(branch.size)}` : ELBOW_FITTING} (${elbowId})${state.kind === "cap" ? "; the trimmed leg's cap is gone" : ""}`);
    return finish(reader, working, touched, [], () => [], { removedIds: removed, summary });
  }

  // ---- Keep the takeoff; plug the run as close past it as its fittings allow.
  const outward = end === "end" ? 1 : -1;
  const capAt = (stub: number): RunSegment => {
    const next = moved(station + outward * stub);
    working[next.id] = next;
    if (state.kind === "cap") {
      moveCap(state.cap, end === "start" ? next.start : next.end);
      return next;
    }
    // An open end gets a new cap.
    return addCap(next);
  };
  // Just past the takeoff's body: a pipe fitting by its nominal size, any other takeoff by its larger side.
  const body = seg.size.shape === "pipe" ? seg.size.nominalMm : branchPort.size.shape === "pipe" ? branchPort.size.nominalMm : Math.max(0, ...(across(branchPort.size) ?? []));
  // Non-pipe hosts use the same end clearance as the segment validator.
  const endClearance = seg.domain === "pipe" ? 0 : branchClearance(seg.domain, model.settings).end;
  let stub = Math.max(shortestStraightMm(model.settings, seg.size) / 2, body / 2, endClearance);
  let placed: RunSegment | null = null;
  for (let i = 0; i < 8; i++) {
    const next = capAt(stub);
    if (seg.domain === "pipe") {
      const layout = hostedPipeLayout(working, next);
      const span = layout.spans.find((sp) => sp.id === f.id);
      if (!span) refuse("unsupported_geometry", "The takeoff is missing from the trimmed pipe", [seg.id, f.id]);
      const short = end === "start" ? layout.lo - (span.s - span.half) : span.s + span.half - layout.hi;
      if (short > 0.5) {
        stub = Math.ceil(stub + short + 0.5);
        continue;
      }
    } else {
      // Measure the placed run as the validator will: rounding the new end can leave the takeoff a hair inside the clearance.
      const short = takeoffClearanceShort(working, next, f.id, endClearance, end);
      if (short > 0) {
        stub += short + 0.01;
        continue;
      }
    }
    placed = next;
    break;
  }
  if (!placed) {
    refuse("min_straight_length", `No room to plug the ${name} past the ${runLabel(model.elements, f)}`, [seg.id, f.id]);
  }
  if (end === "end" ? station + stub >= length - tol : station - stub <= tol) {
    refuse("invalid_value", `The ${endName} of the ${name} is already as close to the ${runLabel(model.elements, f)} as its cap allows`, [seg.id, f.id]);
  }
  const room = roomForFittings(working, placed, units);
  if (room) refuse("min_straight_length", `No room to plug the ${name}: it ${room}`, [seg.id]);
  checkHosted(model, working, seg, placed, units);
  const why =
    typeof plan === "string"
      ? ` (no elbow: ${plan})`
      : plan.reducing && closeWith !== "cap"
        ? ` (its branch is ${sizeLabel(branchPort.size)}; closeWith: "${ELBOW_FITTING}" turns it on a ${sizeLabel(seg.size)} elbow with a reducer on the branch instead)`
        : "";
  summary.push(`Trimmed the ${endName} of the ${name} back to ${lengthText(stub, units)} past the ${runLabel(model.elements, f)} and capped it${why}`);
  return finish(reader, working, touched, [], () => [], { removedIds: removed, summary });
}

/** Refusals a longer reducer stub can't cure: stop trying lengths. */
const FINAL_CODES: ReadonlySet<CommandError["code"]> = new Set(["profile_incompatible", "invalid_value", "element_not_found", "wrong_kind", "already_exists", "forbidden"]);

/**
 * A takeoff whose branch is smaller than its run, with no reducing elbow in the
 * system's library: the branch's first stretch past the takeoff takes the run's
 * size (`resize_stretch` places the system's reducer and refits the takeoff),
 * then the same-size takeoff becomes a plain elbow. One edit, one undo step.
 * The stretch is the shortest whole inch (25 mm) that fits the elbow, the
 * reducer and the straight pipe between.
 */
function reduceBranchThenElbow(model: ModelState, cmd: AxisTrimCommand, exec: Execute, seg: RunSegment, f: RunFitting, branch: RunSegment, branchEnd: End, units: UnitSystem): ExecuteResult {
  const tee = runLabel(model.elements, f);
  const total = len3(sub3(branch.end, branch.start));
  const step = units === "imperial" ? 25.4 : 25;
  const rest = shortestStraightMm(model.settings, branch.size);
  const first = Math.max(step, Math.ceil(shortestStraightMm(model.settings, seg.size) / step - 1e-6) * step);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  let last: CommandError | null = null;
  for (let stub = first, tries = 0; stub <= total - rest + 1e-6 && tries < 48; stub += step, tries++) {
    const chain = new Chain(model, exec);
    const resize: Command = {
      type: "resize_stretch",
      idPrefix: `${cmd.idPrefix}-r`,
      segmentIds: [branch.id],
      ...(branchEnd === "start" ? { toMm: r3(stub) } : { fromMm: r3(total - stub) }),
      size: seg.size,
    };
    const resized = chain.attempt(resize);
    if (!resized.ok) {
      last = resized.error;
      if (FINAL_CODES.has(last.code)) break;
      continue;
    }
    const trim: Command = { type: "trim_extend_runs", mode: "axis", primaryId: seg.id, ...(cmd.end ? { end: cmd.end } : {}), toFittingId: f.id, closeWith: ELBOW_FITTING, idPrefix: cmd.idPrefix };
    const trimmed = chain.attempt(trim);
    if (!trimmed.ok) {
      last = trimmed.error;
      if (FINAL_CODES.has(last.code)) break;
      continue;
    }
    // The trim step names the takeoff as the reducer step refit it (at the run's size): say the one the person picked.
    const refitTee = resized.model.elements[f.id];
    const refit = refitTee?.kind === "run_fitting" ? runLabel(resized.model.elements, refitTee) : tee;
    const named = (line: string) => line.split(refit).join(tee);
    const done = chain.result("");
    const reducer = resized.changedIds.find((id) => {
      const el = done.model.elements[id];
      return el?.kind === "run_fitting" && el.fittingType === "transition";
    });
    return {
      ...done,
      summary: [
        ...(trimmed.summary ?? []).map(named),
        `The ${sizeLabel(branch.size)} branch takes ${sizeLabel(seg.size)} for its first ${lengthText(stub, units)}, through a ${sizeLabel(seg.size)} by ${sizeLabel(branch.size)} reducer${reducer ? ` (${reducer})` : ""}, so the ${tee} becomes a plain ${sizeLabel(seg.size)} elbow`,
      ],
    };
  }
  const why = last ? last.message : `the ${runLabel(model.elements, branch)} is ${lengthText(total, units)} long, too short for an elbow, a reducer and the straight pipe between`;
  refuse(last ? stepCode(last.code) : "min_straight_length", `The ${tee} can't become a ${sizeLabel(seg.size)} elbow with a reducer on its ${sizeLabel(branch.size)} branch: ${why}`, [seg.id, f.id, branch.id]);
}

/** How far inside the end clearance the takeoff `fid` sits from the `end` of the placed run (≤ 0: clear). Same test as the run validator. */
function takeoffClearanceShort(working: Readonly<Record<string, BimElement>>, next: RunSegment, fid: string, clearance: number, end: End): number {
  const b = working[fid];
  if (b?.kind !== "run_fitting" || !b.host) return 0;
  const len = len3(sub3(next.end, next.start));
  return end === "start" ? clearance - b.host.s : b.host.s - (len - clearance);
}

/** A trim by height or length must not leave a non-pipe takeoff inside its end clearance: refuse with the room it needs. */
function checkTakeoffClearance(model: ModelState, working: Readonly<Record<string, BimElement>>, before: RunSegment, after: RunSegment, units: UnitSystem): void {
  if (after.domain === "pipe" || after.branches.length === 0) return;
  const clear = branchClearance(after.domain, model.settings).end;
  const len = len3(sub3(after.end, after.start));
  for (const id of after.branches) {
    const b = working[id];
    if (b?.kind !== "run_fitting" || !b.host) continue;
    const was = model.elements[id];
    const wasLen = len3(sub3(before.end, before.start));
    const wasIn = was?.kind === "run_fitting" && was.host ? was.host.s < clear || was.host.s > wasLen - clear : false;
    if (wasIn || (b.host.s >= clear && b.host.s <= len - clear)) continue;
    refuse(
      "outside_host",
      `Trimming the ${runLabel(model.elements, before)} there leaves the ${runLabel(model.elements, b)} (${b.id}) within ${lengthText(clear, units, { round: "up" })} of its end; stop ${lengthText(clear, units, { round: "up" })} past it, or trim back to it with toFittingId and closeWith: "cap"`,
      [before.id, b.id],
    );
  }
}

function anyLabel(model: ModelState, el: BimElement | undefined): string {
  if (!el) return "nothing";
  return el.kind === "run_segment" || el.kind === "run_fitting" ? runLabel(model.elements, el) : `${el.kind.replace(/_/g, " ")} ${el.id}`;
}

function takesInsulation(size: RunSegment["size"]): boolean {
  return size.shape === "pipe" || size.shape === "rect" || size.shape === "round" || size.shape === "oval";
}

function uniqueId(elements: Readonly<Record<string, BimElement>>, base: string): ElementId {
  let candidate = asElementId(base);
  for (let n = 2; elements[candidate]; n++) candidate = asElementId(`${base}-${n}`);
  return candidate;
}
