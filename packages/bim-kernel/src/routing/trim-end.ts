import { commandWriterReads } from "../schema-version/registry";
import { KernelError, type TrackedReader } from "../model";
import { asElementId, type BimElement, type ElementId, type ModelState } from "../types";
import { isGravity } from "./pipe/design";
import { pipeSlopeRule } from "./pipe/run-checks";
import { isPitchedOrLevel, isPumpedSegment, nominalInOf } from "./pipe/gravity";
import { wouldTilt } from "./own-line";
import { runLabel } from "./validate";
import { RUN_POINT_UNITS_PER_MM, dot3, round3, segmentAxis, sub3 } from "./geometry";
import type { RunPoint, RunSegment } from "./types";

export const ROUTING_DRAG_GRADE_FEATURE = "routing:drag_grade";

export function gradeAwareDrag(): boolean {
  return commandWriterReads(ROUTING_DRAG_GRADE_FEATURE);
}

/** A legacy drag already uses the exact delta, and its strict schema omits this key. */
export function exactDrag() {
  return gradeAwareDrag() ? { exactDelta: true } : {};
}

/**
 * Moving a straight run's start changes the origin of every hosted station,
 * not the physical takeoff. Always measure from the original run and hosts:
 * trial placements (for example, allowing space for a cap) must not add up.
 * Every trim ends a run here, so this is where an air run that would tilt is refused.
 */
export function moveTrimEnd(
  reader: TrackedReader,
  working: Record<string, BimElement>,
  touched: Set<ElementId>,
  seg: RunSegment,
  end: "start" | "end",
  at: RunPoint,
): RunSegment {
  if (wouldTilt(seg, end === "end" ? seg.start : seg.end, at)) {
    throw new KernelError("unsupported_geometry", `Ending the ${runLabel(working, seg)} there would tilt it: that point is off the line it runs on. Line the two runs up first`, [seg.id]);
  }
  if (end === "end") return { ...seg, end: at };
  const along = dot3(sub3(at, seg.start), segmentAxis(seg));
  for (const id of seg.branches) {
    const b = reader.find(id);
    if (b?.kind !== "run_fitting" || !b.host) continue;
    const s = Math.round((b.host.s - along) * 1000) / 1000;
    working[b.id] = { ...b, host: { ...b.host, s } };
    touched.add(b.id);
  }
  return { ...seg, start: at };
}

/**
 * A level pull on the free end of a sloped pipe, with the height that keeps the
 * pipe's grade. Only travel along the pipe changes its fall. Keep the command for any
 * other drag: one that gives a height, a level or steep piece, or an end
 * joined to more than a cap, where what it joins decides the height.
 */
export function dragAtGrade<T extends { readonly exactDelta?: boolean | undefined; readonly elementId: string; readonly delta: RunPoint; readonly grip?: "start" | "end" | undefined }>(model: ModelState, cmd: T, reader?: TrackedReader): T {
  const el = model.elements[asElementId(cmd.elementId)];
  if (cmd.exactDelta || !cmd.grip || cmd.delta.z !== 0 || el?.kind !== "run_segment" || el.domain !== "pipe" || el.flex) return cmd;
  if (el.start.z === el.end.z || !isPitchedOrLevel(el) || !gradeAwareDrag()) return cmd;
  const link = el.links[cmd.grip];
  const joined = link ? model.elements[link.elementId] : undefined;
  if (link && !(joined?.kind === "run_fitting" && joined.fittingType === "cap")) return cmd;
  const from = el[cmd.grip];
  const held = el[cmd.grip === "start" ? "end" : "start"];
  const dx = from.x - held.x, dy = from.y - held.y;
  const was = Math.hypot(dx, dy);
  const d = round3(cmd.delta);
  // RunPropagator carries the far end sideways too. Only the projection
  // along the original plan axis extends or shortens the pipe.
  const along = (d.x * dx + d.y * dy) / was;
  if (along === 0 || was + along <= 0) return cmd;
  const rise = from.z - held.z;
  const units = RUN_POINT_UNITS_PER_MM;
  let pitch = Math.abs(rise) / was;
  const read = (id: ElementId) => reader ? reader.find(id) : model.elements[id];
  const system = read(el.systemId);
  if (system?.kind === "mep_system" && isGravity(system.systemKind) && !isPumpedSegment(el)) {
    // Both the minimum and the usual grade can round by half a grid
    // unit on a short piece. Recover only a matching grade, never impose
    // the current minimum on a pipe that was drawn at another slope.
    const { least, usual } = pipeSlopeRule(read, system, nominalInOf(el.size));
    const stored = Math.abs(Math.round(from.z * units) - Math.round(held.z * units));
    for (const slope of [least, usual]) {
      const nominal = slope / 12 * was * units;
      if (slope > 0 && Math.abs(nominal - stored) <= 0.5 + Number.EPSILON * nominal * 4) {
        pitch = slope / 12;
        break;
      }
    }
  }
  const next = Math.sign(rise) * Math.round(pitch * (was + along) * units) / units;
  return { ...cmd, delta: round3({ ...d, z: next - rise }) };
}
