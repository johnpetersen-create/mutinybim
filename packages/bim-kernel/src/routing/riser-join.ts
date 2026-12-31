import { finish, refuse, type ExecuteResult } from "../command-core";
import type { Command } from "../commands";
import { lengthText, unitSystemOf } from "../display-units";
import { TrackedReader } from "../model";
import { draftElements } from "../store";
import type { ElementId, ModelState } from "../types";
import { Chain } from "./command-chain";
import { angleBetween, len3, portInfo, scale3, segmentAxis, sub3 } from "./geometry";
import { takesSlope } from "./pipe/design";
import { isPumpedSegment, slopeInPerFt } from "./pipe/gravity";
import { takesInsulation } from "./trim-align-commands";
import { exactDrag, moveTrimEnd } from "./trim-end";
import type { RunSegment } from "./types";
import { runLabel } from "./validate";

type Execute = (model: ModelState, command: Command) => ExecuteResult;
const r3 = (v: number): number => Math.round(v * 1000) / 1000;

/** How far off a stack's centre an end may aim and still be taken as pointing at it, mm. */
const AIM_TOL_MM = 1;

/**
 * A run's open end onto an upright run (a stack or riser): the end is trimmed
 * or extended along its own line to the stack, and one takeoff joins them, so
 * the run keeps its id, its other end, its fall and everything on it. The
 * router makes the takeoff, by its usual rules, on a short piece past the end
 * pulled back; that piece is then folded into the run it continues. Refused,
 * with nothing changed, when the end doesn't point at the stack, when it would
 * drain away from it, or when the takeoff doesn't fit there.
 */
export function joinRiser(model: ModelState, piece: RunSegment, port: "start" | "end", riser: RunSegment, idPrefix: string, exec: Execute): ExecuteResult {
  const units = unitSystemOf(model);
  const name = runLabel(model.elements, piece);
  const stack = runLabel(model.elements, riser);
  const system = model.elements[piece.systemId];
  const info = portInfo(model.elements, { elementId: piece.id, port });
  if (!info || system?.kind !== "mep_system") refuse("element_not_found", "That end isn't on a run", [piece.id]);
  if (piece.domain !== riser.domain || piece.systemId !== riser.systemId) refuse("profile_incompatible", `The ${name} and the ${stack} are on different systems, so one can't branch off the other`, [piece.id, riser.id]);
  const plan = Math.hypot(piece.end.x - piece.start.x, piece.end.y - piece.start.y);
  if (plan < 1) refuse("unsupported_geometry", `The ${name} runs up and down too; a branch joins a stack from the side`, [piece.id, riser.id]);

  const end = port === "start" ? piece.start : piece.end;
  const far = port === "start" ? piece.end : piece.start;
  const out = { x: (end.x - far.x) / plan, y: (end.y - far.y) / plan };
  const to = { x: riser.start.x - end.x, y: riser.start.y - end.y };
  const along = to.x * out.x + to.y * out.y;
  const aside = Math.abs(to.x * out.y - to.y * out.x);
  if (aside > Math.max(AIM_TOL_MM, model.settings.connectorToleranceMm)) {
    refuse("unsupported_geometry", `The ${name} points ${lengthText(aside, units)} to one side of the ${stack}. Move it into line with the stack, or join them with a drawn path (connect_into)`, [piece.id, riser.id]);
  }
  const graded = piece.domain === "pipe" && takesSlope(system.systemKind) && !isPumpedSegment(piece);
  if (graded && end.z - far.z > 0.01) {
    refuse("unsupported_geometry", `The ${name} falls away from the ${stack}, so it would drain into its own far end. Reverse its slope first (set_slope)`, [piece.id, riser.id]);
  }

  // Leave the router one short straight piece to put the takeoff on.
  const minStraight = model.settings.minStraightMm;
  const across = riser.size.shape === "rect" || riser.size.shape === "oval" ? Math.max(riser.size.width, riser.size.height) : riser.size.shape === "round" ? riser.size.diameter : riser.size.shape === "pipe" ? riser.size.nominalMm : riser.size.tradeSizeMm;
  const lead = across / 2 + minStraight + 12;
  const reach = plan + along;
  if (reach - lead < minStraight) refuse("min_straight_length", `The ${name} has ${lengthText(Math.max(0, reach), units)} between its far end and the ${stack}; it needs ${lengthText(lead + minStraight, units)} to take a branch fitting there`, [piece.id, riser.id]);

  const chain = new Chain(model, exec);
  const back = along - lead;
  if (Math.abs(back) >= model.settings.connectorToleranceMm) {
    const rise = (end.z - far.z) / plan;
    chain.run({ type: "drag_run", ...exactDrag(), elementId: piece.id, grip: port, delta: { x: r3(out.x * back), y: r3(out.y * back), z: r3(rise * back) } }, `Bringing the ${name} to the ${stack}`);
  }
  const before = chain.current;
  const slope = drawnSlope(piece, plan);
  chain.run({
    type: "route_run", idPrefix, levelId: piece.levelId, domain: piece.domain, size: piece.size,
    system: { id: system.id, kind: system.systemKind },
    points: [{ x: riser.start.x, y: riser.start.y }],
    from: { kind: "run_end", elementId: piece.id, port },
    to: { kind: "run_branch", segmentId: riser.id },
    ...(graded ? { slopeInPerFt: slope } : {}),
    ...(isPumpedSegment(piece) ? { pumped: true } : {}),
    ...(takesInsulation(piece.size) ? { insulation: piece.insulation ?? null } : {}),
  }, `Joining the ${name} to the ${stack}`);
  chain.step((m) => foldLead(before, m, piece.id, port), `Joining the ${name} to the ${stack}`);
  return chain.result(`Joined the ${name} to the ${stack}`);
}

/** A run's slope, in inches per foot: the sixteenth it was drawn at when its stored ends (0.001 mm) can't tell the two apart. */
function drawnSlope(seg: RunSegment, planMm: number): number {
  const slope = slopeInPerFt(seg);
  const nominal = Math.round(slope * 16) / 16;
  return (Math.abs(slope - nominal) * planMm) / 12 <= 0.002 ? nominal : slope;
}

/** The lead piece the router drew on from `id`, folded into it when it only carries the same line on to one fitting. */
function foldLead(before: ModelState, model: ModelState, id: ElementId, port: "start" | "end"): ExecuteResult {
  const reader = new TrackedReader(model);
  const run = reader.get(id);
  const working = draftElements(model.elements);
  const same = () => finish(reader, working, [], [], () => []);
  const link = run?.kind === "run_segment" ? run.links[port] : undefined;
  const lead = link ? reader.get(link.elementId) : undefined;
  if (run?.kind !== "run_segment" || !link || lead?.kind !== "run_segment" || before.elements[lead.id] || lead.branches.length > 0) return same();
  const outer = link.port === "start" ? "end" : "start";
  const next = lead.links[outer];
  const fitting = next ? reader.get(next.elementId) : undefined;
  const axis = segmentAxis(run), on = segmentAxis(lead);
  const turn = Math.min(angleBetween(axis, on), angleBetween(axis, scale3(on, -1)));
  if (!next || fitting?.kind !== "run_fitting" || turn > 0.05 || len3(sub3(lead.end, lead.start)) < 1) return same();
  const touched = new Set<ElementId>([run.id, fitting.id, lead.id]);
  working[run.id] = { ...moveTrimEnd(reader, working, touched, run, port, lead[outer]), links: { ...run.links, [port]: next } };
  working[fitting.id] = { ...fitting, ports: fitting.ports.map((p) => (p.id === next.port ? { ...p, link: { elementId: run.id, port } } : p)) };
  delete working[lead.id];
  return finish(reader, working, touched, [], () => [], { removedIds: [lead.id] });
}
