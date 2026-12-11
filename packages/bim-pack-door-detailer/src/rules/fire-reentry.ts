/**
 * door_detailer.fire_reentry, one claim: a stair door wired as STA-1 keeps its stair side locked in a fire alarm or
 * with power off, so someone in the stair can't get back onto the floor. It reports STA-1's FireReentry and
 * PowerLossReentry, with the shortest behaviour that breaks one, from the same verdict egress_model reads; it never
 * reports free egress (that stays egress_model's). For the configs in formal/openings/STA-1/ a mandatory test holds
 * the port's graph to TLC's, so there the steps are steps TLC reaches; for other timer settings the port is a literal
 * transcription TLC hasn't checked. Design intent only, never an approval.
 */
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { doorOf } from "bim-pack-openings";
import { checkDoor } from "../check-door";
import { PACK_ID, RULE_IDS } from "../ids";
import { at, isFireReentry, modelMessage, modelSubject } from "./finding";

const fireReentry: RuleDef = {
  id: RULE_IDS.fireReentry,
  version: 1,
  pack: PACK_ID,
  severity: "error",
  title: "Stair door's wired hardware keeps the stair side locked in a fire alarm or power loss",
  scope: "element",
  kinds: ["opening"],
  reads: ["element_type", "service_catalog"],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const check = checkDoor(ctx.model.elements, el);
    if (check.s !== "checked") return;
    const own = check.verdict.violations.filter(isFireReentry);
    const message = modelMessage(ctx, door, check.setId, check.verdict, own);
    if (message === null) return;
    ctx.emit({ rule: RULE_IDS.fireReentry, severity: "error", elementIds: [door.id], subject: modelSubject(check.setId, check.verdict, own), at: at(ctx, door), message });
  },
};

export const FIRE_REENTRY_RULES: readonly RuleDef[] = [fireReentry];
