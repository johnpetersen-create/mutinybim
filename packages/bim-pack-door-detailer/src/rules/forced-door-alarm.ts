/**
 * door_detailer.forced_door_alarm, one claim (#338): a door wired as STR-1 or MOR-1 raises the controller's forced-door
 * alarm on a normal exit: for example the inside exit switch wired to an input other than exit request, so the panel
 * sees the door open with no exit request. It reports NoFalseForcedDoorAlarm, with the shortest behaviour that breaks it, from
 * the same verdict egress_model reads. A warning, not an error: the person still gets out, and the alarm is a nuisance
 * that trains staff to ignore real ones. Free egress stays egress_model's claim. For the configs in formal/openings/ a
 * mandatory test holds the port's graph to TLC's, so there the steps are steps TLC reaches. Design intent only, never
 * an approval.
 */
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { doorOf } from "bim-pack-openings";
import { PACK_ID, RULE_IDS } from "../ids";
import { at, checkForRule, isForcedDoorAlarm, modelMessage, modelSubject } from "./finding";

const forcedDoorAlarm: RuleDef = {
  id: RULE_IDS.forcedDoorAlarm,
  version: 1,
  pack: PACK_ID,
  severity: "warning",
  title: "Door's wired hardware raises a forced-door alarm on a normal exit",
  scope: "element",
  kinds: ["opening"],
  reads: ["element_type", "service_catalog"],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const check = checkForRule(ctx, door);
    if (check.s !== "checked") return;
    const own = check.verdict.violations.filter(isForcedDoorAlarm);
    const message = modelMessage(ctx, door, check.setId, check.verdict, own);
    if (message === null) return;
    ctx.emit({ rule: RULE_IDS.forcedDoorAlarm, severity: "warning", elementIds: [door.id], subject: modelSubject(check.setId, check.verdict, own), at: at(ctx, door), message });
  },
};

export const FORCED_DOOR_ALARM_RULES: readonly RuleDef[] = [forcedDoorAlarm];
