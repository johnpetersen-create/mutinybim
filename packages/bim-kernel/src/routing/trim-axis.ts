import { moveTrimEnd } from "./trim-end";
import { finish, refuse, type ExecuteResult } from "../command-core";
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
import { fittingLabel, sameSize, sizeLabel, systemRules } from "./rules";
import { ELBOW_FITTING, type MepSystem, type RunFitting, type RunPoint, type RunSegment } from "./types";
import { PIPE_TURN_TOLERANCE_DEG, branchClearance, runLabel } from "./validate";

/**
 * `trim_extend_runs` with `mode: "axis"`: one straight run grows or shrinks
 * along its own axis. It is the only trim/extend a riser or stack can take,
 * since a vertical run has no plan line to meet a boundary with.
 *
 * - The moved end is open or capped. A cap moves with it. Any other link
 *   (an elbow, a part) refuses: disconnect it first.
 * - Takeoffs hosted on the run stay where they are. A trim that would cut
 *   through one refuses and names it, except the one named by `toFittingId`.
 * - `toFittingId` trims the run back to a takeoff hosted on it (a
 *   header tee on a riser, say). The run ends there, the cap that closed the trimmed
 *   leg goes, and the takeoff becomes the fitting the two remaining legs
 *   need: an elbow when the branch is the run's size and the turn is one
 *   the system's elbows make, else (`closeWith: "cap"`, or `"auto"` when
 *   no elbow fits) the takeoff stays and the run is capped as close past it
 *   as its fittings allow.
 */
export interface AxisTrimCommand {
  readonly primaryId: string;
  readonly end?: "start" | "end" | "top" | "bottom" | undefined;
  readonly toHeightMm?: number | undefined;
  readonly byMm?: number | undefined;
  readonly toFittingId?: string | undefined;
  readonly closeWith?: "auto" | typeof ELBOW_FITTING | "cap" | undefined;
  readonly idPrefix: string;
}

type End = "start" | "end";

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
  const first = now.slides[0]!;
  refuse("min_straight_length", `Trimming the ${name} there leaves no room for the ${first.name} (${first.id}) at its end; trim back to it with toFittingId, or stop further from it`, [before.id, asElementId(first.id)]);
}

export function executeAxisTrimExtend(model: ModelState, cmd: AxisTrimCommand): ExecuteResult {
  const given = [cmd.toHeightMm, cmd.byMm, cmd.toFittingId].filter((v) => v !== undefined).length;
  if (given !== 1) refuse("invalid_value", "Axis trim/extend takes exactly one of toHeightMm, byMm or toFittingId");
  if (cmd.closeWith !== undefined && cmd.toFittingId === undefined) refuse("invalid_value", "closeWith applies only when trimming back to a takeoff (toFittingId)");

  const seg0 = model.elements[asElementId(cmd.primaryId)];
  if (!seg0) refuse("element_not_found", `Run ${cmd.primaryId} does not exist`, [asElementId(cmd.primaryId)]);
  if (seg0.kind !== "run_segment") refuse("wrong_kind", `${cmd.primaryId} is not a straight run segment`, [seg0.id]);
  const seg: RunSegment = seg0;
  const name = runLabel(model.elements, seg);
  if (seg.flex) refuse("unsupported_geometry", `Cannot trim or extend flexible run ${name}`, [seg.id]);

  let fitting: RunFitting | null = null;
  if (cmd.toFittingId !== undefined) {
    const f = model.elements[asElementId(cmd.toFittingId)];
    if (!f) refuse("element_not_found", `Fitting ${cmd.toFittingId} does not exist`, [asElementId(cmd.toFittingId)]);
    if (f.kind !== "run_fitting" || !f.host || f.host.segmentId !== seg.id || f.fittingType === "accessory") {
      refuse("invalid_value", `${cmd.toFittingId} is not a takeoff (tap, tee or wye) on the ${name}`, [f.id, seg.id]);
    }
    fitting = f;
  }

  const units = unitSystemOf(model);
  const tol = model.settings.connectorToleranceMm;
  const length = len3(sub3(seg.end, seg.start));
  const axis = segmentAxis(seg);
  const end = pickEnd(model, seg, cmd, fitting);
  const fixed = other(end);
  const state = endState(model.elements, seg, end);
  const endName = endWords(seg, end);
  if (state.kind === "joined") {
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
  const station = fitting ? fitting.host!.s : targetStation(model, seg, end, cmd, length);
  const keptLength = end === "end" ? station : length - station;
  if (keptLength <= tol) {
    refuse("invalid_value", `That ${cmd.byMm !== undefined && cmd.byMm < 0 ? "trim" : "height"} passes the other end of the ${name}; delete the run instead`, [seg.id]);
  }
  if (keptLength < shortestStraightMm(model.settings, seg.size) - 1e-3) {
    refuse("min_straight_length", `Trimming the ${name} there leaves ${lengthText(keptLength, units)}, less than the shortest straight piece`, [seg.id]);
  }
  if (Math.abs(keptLength - length) < tol && !fitting) {
    return finish(reader, working, [], [], () => [], { summary: [`The ${name} already ends there`] });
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

  if (!fitting) {
    const next = moved(station);
    working[next.id] = next;
    if (state.kind === "cap") moveCap(state.cap, end === "start" ? next.start : next.end);
    const room = roomForFittings(working, next, units);
    if (room) refuse("min_straight_length", `No room on the ${name}: it ${room}`, [seg.id]);
    checkHosted(model, working, seg, next, units);
    const delta = keptLength - length;
    summary.push(`${delta > 0 ? "Extended" : "Trimmed"} the ${endName} of the ${name} ${lengthText(Math.abs(delta), units)}${state.kind === "cap" ? "; its cap moved with it" : ""}`);
    return finish(reader, working, touched, [], () => [], { summary });
  }

  // ---- Trim back to a takeoff.
  const f = fitting;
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

  const elbowWhyNot = ((): string | number => {
    if (branchEl?.kind !== "run_segment") return `the ${runLabel(model.elements, f)}'s branch joins the ${anyLabel(model, branchEl)}, not a straight piece`;
    if (!sameSize(seg.size, branchPort.size)) return `its branch is ${sizeLabel(branchPort.size)} and the run ${sizeLabel(seg.size)}, and trim/extend places no reducing elbow`;
    if (f.host!.t !== undefined && Math.abs(f.host!.t) > 0.5) return "its branch leaves off the run's centreline";
    const turn = Math.round((180 - angleBetween(dirIntoRun, dirIntoBranch)) * 100) / 100;
    const isPipe = seg.domain === "pipe";
    const pipeAngles = isPipe && seg.size.shape === "pipe" ? pipeTurnAngles(sys.systemKind, seg.size) : undefined;
    const maxTurn = anyAngleTurnLimit(seg.domain) ?? undefined;
    const elbow = elbowTurnFor(isPipe, turn, isPipe ? PIPE_TURN_TOLERANCE_DEG : 0.5, 1, pipeAngles, maxTurn);
    return elbow;
  })();

  if (closeWith === ELBOW_FITTING && typeof elbowWhyNot === "string") {
    refuse("unsupported_geometry", `The ${runLabel(model.elements, f)} can't become an elbow: ${elbowWhyNot}. Trim with closeWith: "cap" to plug the run past it`, [seg.id, f.id]);
  }

  const removeTrimmedCap = (): void => {
    if (state.kind !== "cap") return;
    delete working[state.cap.id];
    removed.push(state.cap.id);
  };

  if (closeWith !== "cap" && typeof elbowWhyNot === "number" && branchEl?.kind === "run_segment") {
    const elbowDeg = elbowWhyNot;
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

    const gravity = seg.domain === "pipe" && isGravity(sys.systemKind) && !isPumpedSegment(seg) && !isPumpedSegment(branch);
    const orientation = gravity ? turnOrientation(dirIntoRun, dirIntoBranch) : undefined;
    const choice = chooseFitting(sys, ELBOW_FITTING, seg.domain, [seg.size, branch.size], elbowDeg, undefined, orientation);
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
    summary.push(`The ${runLabel(model.elements, f)} is now a ${elbowDeg}° elbow (${elbowId})${state.kind === "cap" ? "; the trimmed leg's cap is gone" : ""}`);
    return finish(reader, working, touched, [], () => [], { removedIds: removed, summary });
  }

  // ---- Keep the takeoff; plug the run as close past it as its fittings allow.
  const outward = end === "end" ? 1 : -1;
  const newCapId = state.kind === "cap" ? state.cap.id : uniqueId(working, `${cmd.idPrefix}-cap`);
  const capAt = (stub: number): RunSegment => {
    const s = station + outward * stub;
    const next = moved(s);
    working[next.id] = next;
    const at = end === "start" ? next.start : next.end;
    if (state.kind === "cap") {
      moveCap(state.cap, at);
      return next;
    }
    // An open end gets a new cap.
    const capId = newCapId;
    const into = dir3(sub3(next[fixed], at));
    const cap: RunFitting = {
      id: capId,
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
    working[capId] = cap;
    touched.add(capId);
    const linked = withLink(next, end, { elementId: capId, port: "a" }) as RunSegment;
    working[linked.id] = linked;
    return linked;
  };
  const across = seg.size.shape === "pipe" ? seg.size.nominalMm : branchPort.size.shape === "pipe" ? branchPort.size.nominalMm : 0;
  // Non-pipe hosts use the same end clearance as the segment validator.
  const endClearance = seg.domain === "pipe" ? 0 : branchClearance(seg.domain, model.settings).end;
  let stub = Math.max(shortestStraightMm(model.settings, seg.size) / 2, across / 2, endClearance);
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
  const why = typeof elbowWhyNot === "string" ? ` (no elbow: ${elbowWhyNot})` : "";
  summary.push(`Trimmed the ${endName} of the ${name} back to ${lengthText(stub, units)} past the ${runLabel(model.elements, f)} and capped it${why}`);
  return finish(reader, working, touched, [], () => [], { removedIds: removed, summary });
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
