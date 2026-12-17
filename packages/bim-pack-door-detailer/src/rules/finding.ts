/**
 * What the three model rules (egress_model, fire_reentry and forced_door_alarm) share: which rule owns a broken
 * property, and the one message shape all print. Each rule reports only the properties it owns, so one door can carry
 * more than one finding when its wiring breaks properties that different rules own (a strike released at rest and the
 * forced-door alarm, say). Design intent only, never an approval.
 */
import type { RuleContext } from "@permitzip/bim-pack/runtime";
import { clip, doorName, quoted, type Door } from "bim-pack-openings";
import { checkDoor, type DoorCheck, type ModelVerdict } from "../check-door";
import type { State, Violation } from "../explore";
import type { OpeningId } from "../ids";
import { meaningOf, stepWords } from "../words";

// On a catalog edit lint visits every opening once per reader. Reuse each door's result across those passes,
// even when more than 64 different verdicts evict one another. The changed set is fresh for each lint run
// and shared by severity overrides. A full check already runs all four rules together on each door.
const scopedChecks = new WeakMap<RuleContext["changed"], { elements: RuleContext["model"]["elements"]; doors: WeakMap<Door, DoorCheck> }>();

export function checkForRule(ctx: RuleContext, door: Door): DoorCheck {
  const { elements } = ctx.model;
  if (!ctx.changed.size) return checkDoor(elements, door);
  let scope = scopedChecks.get(ctx.changed);
  if (!scope || scope.elements !== elements) {
    scope = { elements, doors: new WeakMap() };
    scopedChecks.set(ctx.changed, scope);
  }
  const hit = scope.doors.get(door);
  if (hit) return hit;
  const result = checkDoor(elements, door);
  scope.doors.set(door, result);
  return result;
}

/** STA-1's re-entry properties: door_detailer.fire_reentry's claim. */
export const FIRE_REENTRY_PROPERTIES: readonly string[] = ["FireReentry", "PowerLossReentry"];

/** STR-1's and MOR-1's nuisance-alarm property: door_detailer.forced_door_alarm's claim (#338). */
export const FORCED_DOOR_ALARM_PROPERTIES: readonly string[] = ["NoFalseForcedDoorAlarm"];

export const isFireReentry = (v: Violation<State>): boolean => FIRE_REENTRY_PROPERTIES.includes(v.property);
export const isForcedDoorAlarm = (v: Violation<State>): boolean => FORCED_DOOR_ALARM_PROPERTIES.includes(v.property);
/** Every broken property no other model rule owns is egress_model's. */
export const isEgressModel = (v: Violation<State>): boolean => !isFireReentry(v) && !isForcedDoorAlarm(v);

export const at = (ctx: RuleContext, el: Door) => ({ level: ctx.levelNameOf(el), x_ft: el.position.x / 304.8, y_ft: el.position.y / 304.8, z_ft: 0 });

/** "in its starting state" or "in 2 steps: outside plate, controller releases strike". */
export function whereText(v: Violation<State>, opening: OpeningId = "STR-1"): string {
  const steps = v.trace.slice(1).map((s) => stepWords(s.action ?? "", opening));
  if (steps.length === 0) return "in its starting state";
  return `in ${steps.length} step${steps.length === 1 ? "" : "s"}: ${steps.join(", ")}`;
}

/** The finding's message for a rule's share of the verdict, or null when that share is empty. */
export function modelMessage(ctx: RuleContext, door: Door, setId: string, verdict: ModelVerdict, own: readonly Violation<State>[]): string | null {
  const [first, ...rest] = own;
  if (!first) return null;
  const more = rest.length > 0 ? ` (+${rest.length} more)` : "";
  // The outcome comes first, so a long mark or set id can only cut the explanation.
  return clip(`${doorName(ctx, door)}: ${verdict.opening} model fails ${first.property} (${meaningOf(verdict.opening, first.property)}) ${whereText(first, verdict.opening)}; set ${quoted(setId, 24)}${more}.`);
}

/**
 * The finding's subject: the set, the opening model and the broken properties this rule owns, sorted. It is part of
 * the finding id, so accepting one failure never covers a different one on the same door: rewiring that breaks
 * another property reopens the finding.
 */
export function modelSubject(setId: string, verdict: ModelVerdict, own: readonly Violation<State>[]): string {
  const properties = [...new Set(own.map((v) => v.property))].sort();
  return `${setId}/${verdict.opening}:${properties.join(",")}`;
}
