/**
 * OP-4: the hardware rules. Every door names a readable hardware set (once the model has any), a handed set
 * matches the door's resolved handing, and pair hardware goes on pairs only.
 *
 * Batch 13 (P5): the handing and operation findings name the set's record as well as the door (F1), and a door whose
 * operation doesn't say how many leaves it has says so instead of dropping the leaf checks silently (F4). Batch 14:
 * the pair check is two rules, one per claim.
 */
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { doorName, doorOf, doorOperation, readHanding, resolveSet, withRecord, type Door } from "../door-facts";
import { hasRecordOf } from "../catalog-index";
import { HARDWARE_SET_TYPE, PACK_ID, RULE_IDS } from "../ids";
import { clip, quoted } from "../text";
import { feetOf } from "../units";

function emit(ctx: RuleContext, rule: string, el: Door, message: string, ids: readonly string[] = [el.id], severity: RuleDef["severity"] = "warning"): void {
  ctx.emit({ rule, severity, elementIds: ids, at: { level: ctx.levelNameOf(el), x_ft: feetOf(el.position.x), y_ft: feetOf(el.position.y), z_ft: 0 }, message: clip(message) });
}

const hardwareSetMissing: RuleDef = {
  id: RULE_IDS.hardwareSetMissing,
  version: 1,
  pack: PACK_ID,
  severity: "warning",
  title: "Door without a readable hardware set",
  scope: "element",
  kinds: ["opening"],
  reads: ["service_catalog"],
  available: (ctx) => (!hasRecordOf(ctx.model.elements, HARDWARE_SET_TYPE) ? "No hardware sets in this model yet" : null),
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const s = resolveSet(ctx.model.elements, door);
    const name = doorName(ctx, door);
    const say = (m: string) => emit(ctx, RULE_IDS.hardwareSetMissing, door, `${name}: ${m}`);
    if (s.s === "unset") say("no hardware set assigned (Hardware set (Openings)).");
    else if (s.s === "not_text") say(`hardware set value ${quoted(s.raw)} isn't text; enter a hardware set id.`);
    else if (s.s === "dangling") say(`hardware set "${quoted(s.id)}" isn't saved in this model.`);
    else if (s.s === "padded") say(`hardware set "${quoted(s.raw)}" has spaces at its ends, so it matches no saved set as written.`);
    else if (s.s === "spelled") say(`hardware set "${quoted(s.raw, 24)}" matches no saved set as written (saved as "${quoted(s.savedAs, 24)}").`);
    else if (s.s === "unreadable") say(`hardware set "${quoted(s.id)}" has fields this add-on can't read; save it again.`);
  },
};

const REVERSE: Readonly<Record<string, string>> = { LH: "LHR", LHR: "LH", RH: "RHR", RHR: "RH" };

const handingMismatch: RuleDef = {
  id: RULE_IDS.handingMismatch,
  // Batch 13: the finding names the set's record (P5 F1). 3: a stored handing that isn't text, or is no handing, says
  // it can't be read; one that isn't text used to give way to the operation's handing and could pass.
  version: 3,
  pack: PACK_ID,
  severity: "warning",
  title: "Door handing doesn't match its handed hardware set",
  scope: "element",
  kinds: ["opening"],
  reads: ["element_type", "service_catalog"],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const elements = ctx.model.elements;
    const s = resolveSet(elements, door);
    if (s.s !== "ok" || s.entry.handed === "non_handed") return;
    const want = s.entry.handed;
    const h = readHanding(elements, door);
    const name = doorName(ctx, door);
    const ids = withRecord(elements, door, HARDWARE_SET_TYPE, s.id);
    if (h.s === "error") return emit(ctx, RULE_IDS.handingMismatch, door, `${name}: the door's handing can't be read (its field failed); hardware set ${s.id} is ${want}.`, ids);
    if (h.s === "none") return emit(ctx, RULE_IDS.handingMismatch, door, `${name}: no handing on the door; hardware set ${s.id} is ${want}.`, ids);
    if (h.s === "unreadable") return emit(ctx, RULE_IDS.handingMismatch, door, `${name}: handing not checked; the stored handing "${quoted(h.raw, 24)}" can't be read. Set it to LH, RH, LHR or RHR; hardware set ${s.id} is ${want}.`, ids);
    const have = h.handing;
    if (have === want) return;
    if (REVERSE[have] === want) return emit(ctx, RULE_IDS.handingMismatch, door, `${name}: handing ${quoted(have)} is the reverse bevel of hardware set ${s.id} (${want}).`, ids);
    emit(ctx, RULE_IDS.handingMismatch, door, `${name}: handing ${quoted(have, 24)} doesn't match hardware set ${s.id} (${want}).`, ids);
  },
};

/**
 * Pair hardware goes on pairs only. Batch 14 (Dot's batch 13 check, F1): one claim per rule, so the two directions are
 * two rules. They were one, `openings.hardware_operation_mismatch`, and an acceptance of one direction covered the
 * other when a set was edited in place.
 */
function pairRule(id: string, title: string, want: "pair" | "single"): RuleDef {
  return {
    id,
    version: 1,
    pack: PACK_ID,
    severity: "warning",
    title,
    scope: "element",
    kinds: ["opening"],
    reads: ["element_type", "service_catalog"],
    run(ctx, el) {
      const door = doorOf(el);
      if (!door) return;
      const elements = ctx.model.elements;
      const s = resolveSet(elements, door);
      if (s.s !== "ok") return;
      const { op, leaves } = doorOperation(elements, door);
      const pair = s.entry.pairHardware;
      const name = doorName(ctx, door);
      // Batch 11: what the set lacks or adds first, then the set and the door's operation, so a 40-character mark, set id
      // and the longest operation name can only cut the operation at the end.
      const ids = withRecord(elements, door, HARDWARE_SET_TYPE, s.id);
      if (want === "pair" && leaves === "pair" && pair === "none") emit(ctx, id, door, `${name}: no pair hardware (hardware set ${s.id}) on a pair door (${op}).`, ids);
      else if (want === "single" && leaves === "single" && pair !== "none") emit(ctx, id, door, `${name}: pair hardware ${pair} (hardware set ${s.id}) on a single-leaf door (${op ?? "no operation"}).`, ids);
    },
  };
}

const pairHardwareMissing = pairRule(RULE_IDS.pairHardwareMissing, "Pair door without pair hardware", "pair");
const pairHardwareOnSingle = pairRule(RULE_IDS.pairHardwareOnSingle, "Pair hardware on a single-leaf door", "single");

/**
 * Batch 13 (P5 F4): the leaf checks (pair hardware, and a closer on each leaf of a rated pair) need to know whether the
 * door is one leaf or two. When its stored operation isn't text, or is text that doesn't say, the door says so. A door
 * with no readable hardware set has nothing to check against, so it is left to hardware_set_missing.
 */
const operationNotChecked: RuleDef = {
  id: RULE_IDS.operationNotChecked,
  // Batch 14 (F4): an operation that only starts like a pair (DOUBLE_DOOR_ and a name IFC doesn't list) fires it too.
  version: 2,
  pack: PACK_ID,
  severity: "info",
  title: "Door's operation doesn't say how many leaves it has, so leaf checks don't run",
  scope: "element",
  kinds: ["opening"],
  reads: ["element_type", "service_catalog"],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const elements = ctx.model.elements;
    if (resolveSet(elements, door).s !== "ok") return;
    const o = doorOperation(elements, door);
    const say = (why: string) => emit(ctx, RULE_IDS.operationNotChecked, door, `${doorName(ctx, door)}: pair hardware and leaf closing not checked; ${why}`, [door.id], "info");
    if (o.leaves === "unreadable") say(`operation "${quoted(o.raw ?? "", 32)}" isn't text.`);
    else if (o.leaves === "not_checked") say(`operation "${quoted(o.op ?? "", 32)}" doesn't say how many leaves the door has.`);
  },
};

export const HARDWARE_RULES: readonly RuleDef[] = [hardwareSetMissing, handingMismatch, pairHardwareMissing, pairHardwareOnSingle, operationNotChecked];
