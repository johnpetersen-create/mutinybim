/**
 * The modelled-opening rules. One claim each:
 * - egress_model: a door's hardware set, wired as its detailing says, breaks a property of the modelled opening other
 *   than STA-1's fire re-entry (fire_reentry's claim) and the forced-door alarm on a normal exit (forced_door_alarm's
 *   claim, a warning). The finding names the property and the shortest behaviour that breaks it, as the explorer
 *   found it from the TypeScript port. For the configs committed in
 *   formal/openings/, a mandatory test holds the port's graph to TLC's, so there the steps are steps TLC reaches; for
 *   other timer settings the port is a literal transcription that TLC hasn't checked.
 * - model_not_checked: a door's set has a detailing, but the set can't be read as that opening, so nothing was checked
 *   (silence there would read as a pass). It also flags a detailing whose id names no saved hardware set: a set rename
 *   moves the set's record and its doors but not this add-on's detailing, so the doors fall silent; the finding sits on
 *   the detailing record, since which doors used it is no longer in the model.
 *
 * A door with no readable hardware set is the Openings add-on's claim (hardware_set_missing), and a set with no
 * detailing isn't this add-on's door. Design intent only, never an approval.
 */
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { clip, doorName, doorOf, quoted } from "bim-pack-openings";
import { orphanedDetailingId } from "../check-door";
import { PACK_ID, RULE_IDS } from "../ids";
import { at, checkForRule, isEgressModel, modelMessage, modelSubject } from "./finding";

const egressModel: RuleDef = {
  id: RULE_IDS.egressModel,
  // 2 (#877 review): a fail-safe set on STR-1, and a sliding, folding or double-acting leaf, are no longer checked.
  version: 2,
  pack: PACK_ID,
  severity: "error",
  title: "Door's wired hardware breaks a property of its modelled opening",
  scope: "element",
  kinds: ["opening"],
  reads: ["element_type", "service_catalog"],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const check = checkForRule(ctx, door);
    if (check.s !== "checked") return;
    const own = check.verdict.violations.filter(isEgressModel);
    const message = modelMessage(ctx, door, check.setId, check.verdict, own);
    if (message === null) return;
    ctx.emit({ rule: RULE_IDS.egressModel, severity: "error", elementIds: [door.id], subject: modelSubject(check.setId, check.verdict, own), at: at(ctx, door), message });
  },
};

const modelNotChecked: RuleDef = {
  id: RULE_IDS.modelNotChecked,
  // 2 (#877 review): also a fail-safe set on STR-1, and a leaf that doesn't swing against a stop.
  version: 2,
  pack: PACK_ID,
  severity: "warning",
  title: "Door's detailing names a modelled opening its hardware set can't be checked as, or names no saved set",
  scope: "element",
  kinds: ["opening", "service_catalog"],
  reads: ["element_type", "service_catalog"],
  run(ctx, el) {
    const orphan = orphanedDetailingId(ctx.model.elements, el);
    if (orphan !== null) {
      ctx.emit({
        rule: RULE_IDS.modelNotChecked,
        severity: "warning",
        elementIds: [el.id],
        at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0 },
        message: clip(`Detailing ${quoted(orphan, 24)}: no hardware set ${quoted(orphan, 24)} is saved, so no door is checked against it (set renamed or deleted?); save it under the set's id.`),
      });
      return;
    }
    const door = doorOf(el);
    if (!door) return;
    const check = checkForRule(ctx, door);
    if (check.s !== "not_checked") return;
    ctx.emit({
      rule: RULE_IDS.modelNotChecked,
      severity: "warning",
      elementIds: [door.id],
      at: at(ctx, door),
      message: clip(`${doorName(ctx, door)}: modelled opening not checked: ${check.reason} (set ${quoted(check.setId, 24)}).`),
    });
  },
};

export const EGRESS_MODEL_RULES: readonly RuleDef[] = [egressModel, modelNotChecked];
