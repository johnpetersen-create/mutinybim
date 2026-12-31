// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, copyPlainData, executeCommand, isLiveElement, isReadonlyArray, type ModelState, type PartInstance, type Vec2 } from "@permitzip/bim-kernel";
import type { MoveLink } from "./linked-bounds";
import { checkStraightMove, type MoveAnswer } from "./moves";

/** One candidate pose for an existing, free placed part, in native world mm.
 * A clear static placement never says the part can travel to that position. */
export interface PartPlacementSpec {
  readonly partId: string;
  readonly positionMm: Vec2;
  readonly rotationDeg: number;
  readonly offsetMm: number;
  readonly restsOn?: readonly string[];
}
export type PartPlacementAnswer =
  | { readonly state: "not-proven"; readonly reason: string }
  | { readonly state: MoveAnswer["state"]; readonly staticOnly: true; readonly candidate: Pick<PartInstance, "id" | "typeId" | "levelId" | "position" | "offsetMm" | "rotationDeg" | "values">; readonly check: MoveAnswer };

const invalid = (): never => { throw new Error("invalid placement request"); };
const refuse = (reason: string): PartPlacementAnswer => ({ state: "not-proven", reason });
const turn = (deg: number) => ((deg % 360) + 360) % 360;

/** Preserve the actual instance, including its authored level/height and
 * geometry-driving values. Only use ordinary native commands on an isolated
 * working model. No commands are committed, and no result approves a later edit. */
export function checkPartPlacement(model: ModelState, input: PartPlacementSpec, links: readonly MoveLink[]): PartPlacementAnswer {
  let spec: PartPlacementSpec;
  try {
    spec = copyPlainData(input, invalid, { depth: 8, entries: 1024, characters: 8192 });
    if (!spec || typeof spec !== "object" || Array.isArray(spec) ||
      Object.keys(spec).some(k => !["partId", "positionMm", "rotationDeg", "offsetMm", "restsOn"].includes(k)) ||
      typeof spec.partId !== "string" || !spec.partId.trim() || !spec.positionMm ||
      Object.keys(spec.positionMm).length !== 2 || !Object.hasOwn(spec.positionMm, "x") || !Object.hasOwn(spec.positionMm, "y") ||
      ![spec.positionMm.x, spec.positionMm.y, spec.rotationDeg, spec.offsetMm].every(Number.isFinite) ||
      ("restsOn" in spec && (!isReadonlyArray(spec.restsOn) || spec.restsOn.some(id => typeof id !== "string" || !id.trim() || id === spec.partId || !Object.hasOwn(model.elements, id) || !isLiveElement(model.elements[id]))))) return refuse("invalid-placement");
  } catch { return refuse("invalid-placement"); }
  const part = model.elements[spec.partId];
  if (!isLiveElement(part) || part.kind !== "part" || part.planned || part.host || part.planeId || part.straightSlider || part.supportedRunId ||
      Object.keys(part.links ?? {}).length || Object.keys(part.served ?? {}).length || part.feeds?.length)
    return refuse("not-a-free-placed-part");
  if (![part.position.x, part.position.y, part.offsetMm, part.rotationDeg].every(Number.isFinite)) return refuse("invalid-saved-pose");
  if (part.offsetMm !== spec.offsetMm) return refuse("height-change-not-checked");

  // The command engine keeps native placement constraints and refuses locked
  // parts. Treat changes to anything besides the candidate pose as unsupported.
  let draft = model;
  const delta = { x: spec.positionMm.x - part.position.x, y: spec.positionMm.y - part.position.y };
  const angleDeg = turn(spec.rotationDeg) - turn(part.rotationDeg);
  const commands = [
    ...(delta.x || delta.y ? [{ type: "move_elements" as const, ids: [part.id], delta }] : []),
    ...(angleDeg ? [{ type: "rotate_elements" as const, ids: [part.id], angleDeg }] : []),
  ];
  try {
    for (const command of commands) {
      const result = executeCommand(draft, command);
      if (!result.ok) return refuse("native-placement-refused");
      if (result.changedIds.some(id => id !== part.id) || result.removedIds.length ||
          result.addedConnections.length || result.removedConnections.length) return refuse("placement-would-change-other-records");
      draft = result.model;
    }
    const candidate = draft.elements[part.id];
    if (!isLiveElement(candidate) || candidate.kind !== "part" || candidate.position.x !== spec.positionMm.x || candidate.position.y !== spec.positionMm.y ||
      turn(candidate.rotationDeg) !== turn(spec.rotationDeg)) return refuse("requested-pose-not-realized");
    const { position: _beforePosition, rotationDeg: _beforeRotation, ...before } = part;
    const { position, rotationDeg, ...after } = candidate;
    if (canonicalJson(before) !== canonicalJson(after)) return refuse("part-identity-or-values-changed");

    // A zero-length native slide checks contact at exactly this pose. Named
    // underfoot support can be excused; other obstructions and unknowns remain.
    const check = checkStraightMove(draft, { partId: part.id, kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 0,
      ...(spec.restsOn === undefined ? {} : { restsOn: spec.restsOn }) }, links);
    const { id, typeId, levelId, offsetMm, values } = candidate;
    return { state: check.state, staticOnly: true, candidate: copyPlainData({ id, typeId, levelId, position, offsetMm, rotationDeg, values }, invalid), check };
  } catch { return refuse("native-placement-unresolved"); }
}
