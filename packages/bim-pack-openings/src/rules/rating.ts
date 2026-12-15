/**
 * OP-2: the rating rules. A door's rating is checked against the one rating table saved in the model for
 * its host wall's rating; when that check can't run, the door says why (info), and a door rating that doesn't
 * read as a time warns on its own.
 */
import type { BimElement } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { doorName, doorOf, type Door } from "../door-facts";
import { PACK_ID, RULE_IDS } from "../ids";
import { minDoorRating } from "../rating-table";
import { fireResistanceRow, ratingState } from "../ratings";
import { clip, hoursText, quoted, tableName } from "../text";
import { STAGE_PLAN_READ } from "./reads";
import { feetOf } from "../units";

type Severity = RuleDef["severity"];

function emit(ctx: RuleContext, rule: string, severity: Severity, el: Door, ids: readonly string[], message: string): void {
  ctx.emit({ rule, severity, elementIds: ids, at: { level: ctx.levelNameOf(el), x_ft: feetOf(el.position.x), y_ft: feetOf(el.position.y), z_ft: 0 }, message: clip(message) });
}

function hostOf(ctx: RuleContext, door: Door): BimElement | undefined {
  return ctx.model.elements[door.hostId];
}

const NOT_CHECKED = "fire rating not checked";

const ratingNotChecked: RuleDef = {
  id: RULE_IDS.ratingNotChecked,
  // Batch 13: a stage that can't be read (P5 F2) and rows read in any order (F3) change when it fires.
  version: 3, // Batch 14: a damaged stage plan (F2), or rows that disagree anywhere in the table (F8), stop it.
  pack: PACK_ID,
  severity: "info",
  title: "Door fire rating can't be checked against a rating table",
  scope: "element",
  kinds: ["opening"],
  reads: ["wall", "element_type", "service_catalog", STAGE_PLAN_READ],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const name = doorName(ctx, door);
    const say = (ids: readonly string[], why: string) => emit(ctx, RULE_IDS.ratingNotChecked, "info", door, ids, `${name}: ${NOT_CHECKED}; ${why}`);
    const row = fireResistanceRow();
    if (!row) return say([door.id], 'no "fire_resistance" rating kind is loaded (the Architecture add-on adds it).');
    const host = hostOf(ctx, door);
    if (!host) return say([door.id], `its host ${door.hostId} is missing.`);
    const elements = ctx.model.elements;
    const hs = ratingState(elements, host);
    // Lint names a wall "wall <type>", which repeats the word and doesn't tell walls apart; name it by its id.
    const wall = host.id;
    const ids = [door.id, host.id];
    if (hs.s === "unreadable") return say(ids, `wall ${wall} rating "${quoted(hs.raw)}" (${hs.key}) doesn't read as a time.`);
    if (hs.s === "implausible") return say(ids, `wall ${wall} rating "${quoted(hs.raw)}" reads as ${hs.hours} hours.`);
    if (hs.s !== "rated") return;
    const wallH = hoursText(row, hs.hours);
    const t = minDoorRating(elements, hs.hours);
    if (t.s === "none") return say(ids, `no rating table is saved in this model for the ${wallH} wall ${wall}.`);
    if (t.s === "off_stage") return say(ids, `no rating table applies at stage ${quoted(t.stage, 24)} (${t.saved} saved for other stages).`);
    if (t.s === "stage_unreadable") return say(ids, "the model's current stage can't be read, and a saved rating table names its stages.");
    if (t.s === "duplicates") return say(ids, `${t.ids.length} ${t.scope} rating tables apply (${t.ids.join(", ")}); keep one.`);
    if (t.s === "no_row") return say(ids, `rating table ${tableName(t.name)} has no row for a ${wallH} wall.`);
    if (t.s === "bad") return say(ids, `rating table ${tableName(t.name)}: ${t.problem}.`);
  },
};

const doorRatingMismatch: RuleDef = {
  id: RULE_IDS.doorRatingMismatch,
  // Batch 13: the requirement is the largest of agreeing rows (P5 F3), and the finding names the table's record (F1).
  version: 3, // Batch 14: a damaged stage plan (F2), or rows that disagree anywhere in the table (F8), stop it.
  pack: PACK_ID,
  severity: "error",
  title: "Door fire rating below what its wall needs (rating table saved in the model)",
  scope: "element",
  kinds: ["opening"],
  reads: ["wall", "element_type", "service_catalog", STAGE_PLAN_READ],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const row = fireResistanceRow();
    const host = hostOf(ctx, door);
    if (!row || !host) return;
    const elements = ctx.model.elements;
    const hs = ratingState(elements, host);
    if (hs.s !== "rated") return;
    const t = minDoorRating(elements, hs.hours);
    if (t.s !== "ok") return;
    const ds = ratingState(elements, door);
    const name = doorName(ctx, door);
    // Lint names a wall "wall <type>", which repeats the word and doesn't tell walls apart; name it by its id.
    const wall = host.id;
    const wallH = hoursText(row, hs.hours);
    const minH = hoursText(row, t.minHours);
    // Batch 13 (P5 F1): the door, its wall and the table it was checked against, so another table gives a new id.
    const ids = [door.id, host.id, t.recordId];
    if (ds.s === "unrated" && t.minHours > 0) {
      // Idea 229: an explicit "not rated" and a door nobody annotated lead to different actions; say which.
      const said = ds.marked ? `marked not rated ("${quoted(ds.marked.raw, 12)}")` : "no fire rating written";
      emit(ctx, RULE_IDS.doorRatingMismatch, "error", door, ids, `${name}: ${said}, but wall ${wall} (${wallH}) needs a door rated at least ${minH} (${tableName(t.name)}).`);
    } else if (ds.s === "rated" && ds.hours + 1e-6 < t.minHours) {
      emit(ctx, RULE_IDS.doorRatingMismatch, "error", door, ids, `${name}: rated ${hoursText(row, ds.hours)}, below the ${minH} that wall ${wall} (${wallH}) needs (${tableName(t.name)}).`);
    }
  },
};

const doorRatingUnreadable: RuleDef = {
  id: RULE_IDS.doorRatingUnreadable,
  version: 1,
  pack: PACK_ID,
  severity: "warning",
  title: "Door fire rating doesn't read as a time",
  scope: "element",
  kinds: ["opening"],
  reads: ["element_type"],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const ds = ratingState(ctx.model.elements, door);
    const name = doorName(ctx, door);
    if (ds.s === "unreadable") emit(ctx, RULE_IDS.doorRatingUnreadable, "warning", door, [door.id], `${name}: fire rating "${quoted(ds.raw)}" (${ds.key}) doesn't read as a time; write it like 45 min or 1-1/2 hr.`);
    else if (ds.s === "implausible") emit(ctx, RULE_IDS.doorRatingUnreadable, "warning", door, [door.id], `${name}: fire rating "${quoted(ds.raw)}" (${ds.key}) reads as ${ds.hours} hours; did you mean minutes, like 90 min?`);
  },
};

export const RATING_RULES: readonly RuleDef[] = [ratingNotChecked, doorRatingMismatch, doorRatingUnreadable];
