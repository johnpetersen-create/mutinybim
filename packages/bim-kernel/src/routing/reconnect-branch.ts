import { executeCommand, type Command } from "../commands";
import { openEndsOf } from "../connections/open-ends";
import { lengthText, unitSystemOf } from "../display-units";
import { asElementId, type ElementId, type ModelState } from "../types";
import { isPlumbRiserSegment } from "./geometry";
import { isDoubleBranch } from "./hosted-double";
import { collectHeightChange } from "./height-change";
import { frameShiftMm } from "./levels-across";
import { runLabel } from "./run-label";
import { collectBranchElements, isBranchTakeoff } from "./topology";
import type { RunSegment } from "./types";

export interface BranchReconnect {
  /** The branch's piece at the end being joined. */
  readonly branch: string;
  /** The stack or collector it joins. */
  readonly into: string;
  /** Upright `into`: how high the branch's centre meets it, above the branch's own level, mm. Absent: where it is now. */
  readonly heightMm?: number;
  /** Which end of the piece. Absent: the one on a takeoff, else the open one. */
  readonly end?: "start" | "end";
  readonly idPrefix: string;
}

/** What a reconnection does, worked out on a copy: run `commands` in order to do it. */
export interface BranchReconnectPlan {
  readonly commands: readonly Command[];
  /** How far the branch moves up (more than 0) or down, mm. */
  readonly byMm: number;
  /** Runs and fittings that move up or down whole, keeping their ids. */
  readonly movedIds: readonly ElementId[];
  /** Upright pieces that stay and stretch or shrink to meet the move. */
  readonly stretchedIds: readonly ElementId[];
  /** Taken out (the old takeoff), and drawn new. */
  readonly removedIds: readonly ElementId[];
  readonly addedIds: readonly ElementId[];
  /** The fitting that joins them now. */
  readonly takeoffId: ElementId;
  /** Ends this leaves open that were not open before. */
  readonly opens: readonly { readonly elementId: ElementId; readonly port: string; readonly label: string }[];
}

type Port = "start" | "end";

/** The end to join: the named one, the one on a takeoff, or the only open one. */
function joiningEnd(model: ModelState, seg: RunSegment, asked: Port | undefined): { readonly port: Port; readonly takeoff: ElementId | null } | string {
  const name = runLabel(model.elements, seg);
  const read = (port: Port) => {
    const link = seg.links[port];
    const f = link ? model.elements[link.elementId] : undefined;
    if (!link) return { port, takeoff: null };
    return f?.kind === "run_fitting" && isBranchTakeoff(f) && !seg.branches.includes(f.id) ? { port, takeoff: f.id } : null;
  };
  if (asked) return read(asked) ?? `That end of the ${name} is joined to something other than a takeoff. Disconnect it first, or name the piece next to the stack.`;
  const both = [read("start"), read("end")].filter((e) => e !== null);
  const [on, more] = both.filter((e) => e.takeoff);
  if (on && !more) return on;
  const [open, second] = both;
  if (open && !second) return open;
  return open ? `Either end of the ${name} could be joined. Say which with \`end\`: "start" or "end".` : `Neither end of the ${name} is open or on a takeoff. Name the piece next to the stack.`;
}

/**
 * Join a branch to a stack or collector, at a new height on a stack: the same
 * one it is on, or another. The branch keeps its pieces; only its takeoff
 * changes. A shared takeoff stays with the opposite arm and the freed port is reported.
 * The branch moves up or down as one, so
 * its fall is kept, and nothing off it moves: a part or a run it is joined
 * to refuses the move. Each step is an existing command run on a copy, so what
 * can't be done is refused in words before anything changes.
 */
export function planBranchReconnect(model: ModelState, spec: BranchReconnect): { readonly refusal: string } | BranchReconnectPlan {
  const units = unitSystemOf(model);
  const length = (value: number) => lengthText(value, units);
  const seg = model.elements[asElementId(spec.branch)];
  const host = model.elements[asElementId(spec.into)];
  if (seg?.kind !== "run_segment") return { refusal: `"${spec.branch}" isn't a straight run piece. Name the branch's piece next to the stack.` };
  if (host?.kind !== "run_segment") return { refusal: `"${spec.into}" isn't a straight run piece. Name the stack or collector to join.` };
  const name = runLabel(model.elements, seg), stack = runLabel(model.elements, host);
  if (seg.id === host.id) return { refusal: `"${spec.branch}" can't join itself.` };
  if (seg.domain !== host.domain || seg.systemId !== host.systemId) return { refusal: `The ${name} and the ${stack} are on different systems.` };
  const found = joiningEnd(model, seg, spec.end);
  if (typeof found === "string") return { refusal: found };
  const { port, takeoff } = found;
  const upright = isPlumbRiserSegment(host);

  let current = model;
  const touched = new Set<ElementId>();
  const commands: Command[] = [];
  const run = (command: Command, what?: string): string | null => {
    const r = executeCommand(current, command);
    if (!r.ok) return what ? `${what}: ${r.error.message}` : r.error.message;
    commands.push(command);
    current = r.model;
    for (const id of [...r.changedIds, ...r.removedIds]) touched.add(id);
    return null;
  };

  const fitting = takeoff ? model.elements[takeoff] : undefined;
  // Moving or deleting a shared takeoff would also move or disconnect its
  // opposite arm. Leave it on the original stack and report the freed port.
  const shared = fitting?.kind === "run_fitting" && isDoubleBranch(fitting);
  const sameHost = fitting?.kind === "run_fitting" && fitting.host?.segmentId === host.id;
  const stays = sameHost && !shared;
  if (sameHost && !upright) return { refusal: `The ${name} is already on the ${stack}, which sets its height. Move the ${stack}, or name a stack.` };
  const branch = collectBranchElements(model.elements, seg.id, { keepTakeoffs: true });
  if (branch.segmentIds.includes(host.id)) return { refusal: `The ${stack} is part of the branch being moved.` };
  if (takeoff && !stays) {
    const refused = run(shared ? { type: "disconnect_run", elementId: seg.id, port } : { type: "delete_elements", ids: [takeoff], policy: "disconnect", openEnds: "leave" }, `Taking the ${name} off its old takeoff`);
    if (refused) return { refusal: refused };
  }

  // Where the branch's own line meets the host, before any move, above its level.
  const end = seg[port], far = seg[port === "start" ? "end" : "start"];
  const dx = end.x - far.x, dy = end.y - far.y, plan2 = dx * dx + dy * dy;
  if (plan2 < 1) return { refusal: `The ${name} runs straight up and down. Name the branch's level or sloped piece next to the stack.` };
  let t: number, hostZ: number | null = null;
  if (upright) t = ((host.start.x - far.x) * dx + (host.start.y - far.y) * dy) / plan2;
  else {
    const hx = host.end.x - host.start.x, hy = host.end.y - host.start.y, across = dx * hy - dy * hx;
    if (Math.abs(across) < 1e-3) return { refusal: `The ${name} runs alongside the ${stack}, so it never meets it.` };
    t = ((host.start.x - far.x) * hy - (host.start.y - far.y) * hx) / across;
    const s = ((far.x + dx * t - host.start.x) * hx + (far.y + dy * t - host.start.y) * hy) / (hx * hx + hy * hy);
    hostZ = host.start.z + (host.end.z - host.start.z) * s + frameShiftMm(model.elements, host.levelId, seg.levelId);
  }
  const meets = far.z + (end.z - far.z) * t;
  if (hostZ !== null && spec.heightMm !== undefined && Math.abs(spec.heightMm - hostZ) > 1) {
    return { refusal: `The ${stack} is at ${length(hostZ)} where the ${name} meets it, not ${length(spec.heightMm)}. Leave the height out: only a stack takes a branch at any height.` };
  }
  const byMm = Math.round(((hostZ ?? spec.heightMm ?? meets) - meets) * 1000) / 1000;
  if (sameHost && Math.abs(byMm) < 0.001) return { refusal: `The ${name} already joins the ${stack} at ${length(meets)}.` };

  let movedIds: readonly ElementId[] = [], stretchedIds: readonly ElementId[] = [];
  if (Math.abs(byMm) >= 0.001) {
    const held = new Set<string>([...branch.takeoffIds, host.id]);
    const set = collectHeightChange(current.elements, branch.elementIds.filter((id) => !held.has(id) && current.elements[id]));
    const [part] = set.partIds;
    if (part) return { refusal: `Moving the ${name} would move ${set.partIds.length === 1 ? `part "${part}"` : `${set.partIds.length} parts (${set.partIds.join(", ")})`} on its other end, which this doesn't do. Disconnect it first, give the branch an upright piece that can stretch, or use routes.changeHeight to move both.` };
    if (set.elementIds.length === 0) return { refusal: `Every piece of the ${name} is held by something that stays.` };
    const refused = run({ type: "move_elements", ids: [...set.elementIds], delta: { x: 0, y: 0 }, dzMm: byMm }, `Moving the ${name} ${byMm > 0 ? "up" : "down"} ${length(Math.abs(byMm))}`);
    if (refused) return { refusal: refused };
    movedIds = set.elementIds;
    stretchedIds = set.stretchIds;
  }
  if (!stays) {
    const refused = run({ type: "stretch_to_side", from: { elementId: seg.id, port }, onto: host.id, idPrefix: spec.idPrefix });
    if (refused) return { refusal: refused };
  }

  const after = current.elements;
  const joined = [...(after[host.id]?.kind === "run_segment" ? (after[host.id] as RunSegment).branches : [])].find((id) => !host.branches.includes(id)) ?? (stays ? takeoff : null);
  if (!joined) return { refusal: `The ${name} didn't join the ${stack}.` };
  const ids = [...touched].filter((id) => after[id]);
  const wasOpen = new Set(openEndsOf(model.elements, { ids }).map((e) => `${e.elementId} ${e.port}`));
  return {
    commands, byMm, movedIds, stretchedIds, takeoffId: joined,
    removedIds: [...touched].filter((id) => model.elements[id] && !after[id]),
    addedIds: ids.filter((id) => !model.elements[id]),
    opens: openEndsOf(after, { ids }).filter((e) => !wasOpen.has(`${e.elementId} ${e.port}`)).map((e) => ({ elementId: e.elementId, port: e.port, label: e.label })),
  };
}
