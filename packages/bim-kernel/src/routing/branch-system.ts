// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { finish, refuse, type AuthoredWrite, type ExecuteResult } from "../command-core";
import { ELEMENT_ID_MAX_LENGTH, REGISTRY_ID_MAX_LENGTH, REGISTRY_ID_PATTERN } from "../ids";
import { TrackedReader, requireKind } from "../model";
import type { SystemKind } from "../parts";
import { GLOBAL_PARTITION } from "../partition";
import { draftElements, elementsOfKind } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState } from "../types";
import { runNeighbours, runNodeElementId } from "./derive";
import { linksOf } from "./geometry";
import { systemRules } from "./rules";
import { serviceBranchesFrom } from "./service-branch";
import type { MepSystem, RunFitting, RunSegment } from "./types";
import { linkProblem, runLabel } from "./validate";

/**
 * set_branch_system: put everything past a takeoff on a system of its own, so
 * a branch drawn on its trunk's system prints, sizes and schedules as what it
 * is, and stays joined at the takeoff. The other way round, back onto the
 * trunk's system, too.
 *
 * Only where that service may leave the trunk's by a takeoff: the same
 * `SERVICE_BRANCH_POINT` rows route_run reads, so this makes no joint that
 * routing the branch on its own system would refuse. Nothing moves, and every
 * other joint of the branch is checked again against the new system.
 */

const idSchema = z.string().min(1).max(ELEMENT_ID_MAX_LENGTH);

export const setBranchSystemSchema = z
  .object({
    type: z.literal("set_branch_system"),
    /** The fitting the branch leaves its trunk by. */
    takeoffId: idSchema,
    /** The branch's system. Made when the model has none by this id, like route_run's. */
    system: z.object({ id: idSchema, kind: z.string().max(REGISTRY_ID_MAX_LENGTH).regex(REGISTRY_ID_PATTERN, "a service id"), name: z.string().trim().min(1).max(80).optional() }).strict(),
  })
  .strict();
export type SetBranchSystem = z.infer<typeof setBranchSystemSchema>;

type Piece = RunSegment | RunFitting;
type Elements = Readonly<Record<string, BimElement>>;
const isPiece = (el: BimElement | undefined): el is Piece => el?.kind === "run_segment" || el?.kind === "run_fitting";

/** The takeoff and every run piece joined past it on its own system, never through its trunk or through equipment. `returnsAt` is where the branch comes back to that trunk, if it does. */
export function collectBranch(elements: Elements, takeoff: RunFitting): { readonly ids: readonly ElementId[]; readonly returnsAt: ElementId | null } {
  const trunk = takeoff.host?.segmentId;
  const seen = new Set<string>([takeoff.id]);
  const queue: string[] = [takeoff.id];
  let returnsAt: ElementId | null = null;
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    for (const next of runNeighbours(elements, at)) {
      if (next === trunk) {
        if (at !== takeoff.id) returnsAt ??= asElementId(runNodeElementId(at));
        continue;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return { ids: [...seen].map(runNodeElementId).filter((id) => isPiece(elements[id])).map(asElementId), returnsAt };
}

export function setBranchSystem(model: ModelState, command: SetBranchSystem): ExecuteResult {
  const reader = new TrackedReader(model);
  const takeoff = requireKind(reader.get(asElementId(command.takeoffId)), "run_fitting");
  const named = runLabel(model.elements, takeoff);
  if (!takeoff.host) refuse("wrong_kind", `${named} isn't a takeoff. Name the fitting the branch leaves its trunk by`, [takeoff.id]);
  const trunk = requireKind(reader.get(asElementId(takeoff.host.segmentId)), "run_segment");
  const trunkSystem = requireKind(reader.get(trunk.systemId), "mep_system");
  const own = requireKind(reader.get(takeoff.systemId), "mep_system");
  const kind = command.system.kind as SystemKind;
  const rules = systemRules(kind);
  const wanted = rules.label.toLowerCase();

  const existing = reader.find(asElementId(command.system.id));
  const target: MepSystem = existing
    ? requireKind(existing, "mep_system")
    : { id: asElementId(command.system.id), kind: "mep_system", version: 0, authoredRev: {}, partition: GLOBAL_PARTITION, name: command.system.name ?? `${rules.label} ${command.system.id.slice(-4)}`, systemKind: kind, domain: takeoff.domain };
  if (target.systemKind !== kind) refuse("invalid_value", `${target.name} is ${systemRules(target.systemKind).label.toLowerCase()}, not ${wanted}`, [target.id]);
  if (target.id === own.id) refuse("invalid_value", `That branch is already on ${target.name}`, [takeoff.id, target.id]);
  if (rules.domain !== takeoff.domain || (target.id !== trunkSystem.id && (kind === trunkSystem.systemKind || !serviceBranchesFrom(kind, trunkSystem.systemKind)))) {
    refuse(
      "profile_incompatible",
      kind === trunkSystem.systemKind
        ? `${target.name} carries the same thing as ${trunkSystem.name}, which the branch leaves. Keep the branch on ${trunkSystem.name}`
        : `A branch off ${trunkSystem.name} can't be ${wanted}: that would join ${wanted} to ${systemRules(trunkSystem.systemKind).label.toLowerCase()}`,
      [takeoff.id, trunkSystem.id],
    );
  }

  const { ids, returnsAt } = collectBranch(model.elements, takeoff);
  if (returnsAt !== null) refuse("anchored_would_move", `The branch comes back to its own trunk at ${returnsAt}, so it has no far end to call ${wanted}. Disconnect it there first`, [takeoff.id, returnsAt]);

  const working = draftElements(model.elements);
  const touched: ElementId[] = [];
  if (!existing) {
    working[target.id] = target;
    touched.push(target.id);
  }
  const authored: AuthoredWrite[] = [];
  const moved = new Set<string>(ids);
  for (const id of ids) {
    const el = reader.get(id);
    if (!isPiece(el)) continue;
    working[id] = { ...el, systemId: target.id };
    touched.push(id);
    authored.push({ elementId: id, field: "systemId", value: target.id });
  }
  // What was sound must stay sound: a pump, heater or run at the far end that doesn't take the new service refuses it.
  for (const id of ids) {
    const before = model.elements[id];
    const after = working[id];
    if (!before || !after) continue;
    for (const [port, link] of linksOf(after)) {
      reader.find(link.elementId);
      const problem = linkProblem(working, after, port, model.settings);
      if (problem && !linkProblem(model.elements, before, port, model.settings)) refuse("profile_incompatible", `${problem.message}. The branch stays on ${own.name}`, problem.elementIds.length > 0 ? problem.elementIds : [id]);
    }
    // A takeoff on the branch itself goes with it. One already on another system must still be allowed to leave the new one.
    if (before.kind !== "run_segment") continue;
    for (const hosted of before.branches) {
      const other = reader.find(asElementId(hosted));
      if (moved.has(hosted) || !isPiece(other)) continue;
      const theirs = reader.find(other.systemId);
      if (theirs?.kind === "mep_system" && theirs.id !== target.id && (theirs.systemKind === kind || !serviceBranchesFrom(theirs.systemKind, kind))) {
        refuse("profile_incompatible", `${runLabel(model.elements, other)} on ${theirs.name} leaves this branch, and can't leave ${wanted}`, [other.id]);
      }
    }
  }
  // A system remembers a piece to start reading from. One that went over is replaced by one that stayed.
  const reseat = (system: MepSystem, entryId: ElementId | undefined) => {
    const { entryId: _was, ...rest } = system;
    working[system.id] = entryId ? { ...rest, entryId } : rest;
    if (!touched.includes(system.id)) touched.push(system.id);
  };
  if (own.entryId !== undefined && moved.has(own.entryId)) reseat(own, elementsOfKind(model.elements, "run_segment").find((s) => s.systemId === own.id && !moved.has(s.id))?.id);
  if (target.entryId === undefined || !model.elements[target.entryId]) {
    const first = ids.find((id) => model.elements[id]?.kind === "run_segment");
    if (first) reseat(target, first);
  }
  return finish(reader, working, touched, authored, () => authored.map((a) => ({ kind: "field_equals" as const, elementId: a.elementId, field: a.field, value: a.value })), {
    summary: [`Put the branch at ${named} on ${target.name}: ${authored.length} run piece${authored.length === 1 ? "" : "s"}, still joined to ${trunkSystem.name}`],
  });
}
