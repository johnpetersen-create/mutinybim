import { asElementId } from "@permitzip/bim-kernel";
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { PACK_ID, PID_RECORD, PID_RULE } from "./ids";
import { pidStatus, type PidStatus } from "./pid";
import { fieldOf } from "./records";

const SAID: readonly (readonly [keyof Omit<PidStatus, "pid">, string])[] = [
  ["notPlaced", "in the model but not placed on it"],
  ["notInModel", "drawn on it but not in the model"],
  ["sharedTags", "tags that several devices in the model share"],
  ["linesNotInModel", "lines no pipe in the model carries"],
  ["missingSymbols", "symbols a line or note follows that aren't on it"],
  ["sharedSymbols", "names a line or note follows that several symbols on it share"],
];
const SHOWN = 8;
const few = (names: readonly string[]): string => (names.length > SHOWN ? `${names.slice(0, SHOWN).join(", ")} and ${names.length - SHOWN} more` : names.join(", "));

/** One finding for each P&ID that doesn't match the model, so a big plant's list stays short. */
export const PID_RULES: readonly RuleDef[] = [
  {
    id: PID_RULE,
    version: 1,
    pack: PACK_ID,
    severity: "warning",
    title: "A P&ID that doesn't match the devices and pipes in the model",
    scope: "element",
    kinds: [PID_RECORD.sheet],
    reads: [PID_RECORD.tag, PID_RECORD.line, PID_RECORD.markup, "part", "run_segment", "view", "viewport", "sheet"],
    run(ctx, el) {
      const name = fieldOf(el, "diagram");
      const status = pidStatus(ctx.model.elements, name);
      const problems = SAID.flatMap(([key, words]) => (status[key].length > 0 ? [`${words}: ${few(status[key])}`] : []));
      if (problems.length === 0) return;
      ctx.emit({ rule: PID_RULE, severity: "warning", elementIds: [asElementId(el.id)], at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0 }, message: `P&ID ${name} doesn't match the model. ${problems.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(". ")}.` });
    },
  },
];
