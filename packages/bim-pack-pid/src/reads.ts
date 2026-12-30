import { isLiveElement, recordsOfKinds } from "@permitzip/bim-kernel";
import type { PackReadDef, PackRefusal } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { PID_RECORD, PID_STATUS_READ, SHOWCASE_READ } from "./ids";
import { pidStatus } from "./pid";
import { fieldOf } from "./records";
import { pidShowcaseCommands } from "./showcase";

const STATUS_INPUT = z.strictObject({ pid: z.string().trim().min(1).optional() });
const SHOWCASE_INPUT = z.strictObject({ levelId: z.string().min(1) });
const KINDS_NEEDED = [...Object.values(PID_RECORD), "part", "run_segment", "view", "viewport", "sheet"];

const refusal = (what: string, error: z.ZodError): PackRefusal => ({ refused: `${what} input: ${error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}.` });

export const PID_READS: readonly PackReadDef[] = [
  {
    id: PID_STATUS_READ,
    label: "What on a P&ID doesn't match the model: devices not placed, tags with no device, lines with no pipe",
    run(model, input, scope) {
      const parsed = STATUS_INPUT.safeParse(input ?? {});
      if (!parsed.success) return refusal(PID_STATUS_READ, parsed.error);
      // A device this script didn't bring looks exactly like one that isn't in the model.
      const absent = KINDS_NEEDED.filter((kind) => scope?.holdsAll(kind) !== true);
      if (absent.length > 0) return { refused: `${PID_STATUS_READ} needs every record of these kinds. Add them to the script's reads: kinds: [${absent.map((k) => `"${k}"`).join(", ")}].` };
      const names = parsed.data.pid ? [parsed.data.pid] : [...new Set(recordsOfKinds(model.elements, Object.values(PID_RECORD)).filter(isLiveElement).map((r) => fieldOf(r, "diagram")))].sort();
      return { pids: names.map((name) => pidStatus(model.elements, name)) };
    },
  },
  {
    id: SHOWCASE_READ,
    label: "The edits that add a made-up example P&ID and the small pump skid it reads",
    run(_model, input) {
      const parsed = SHOWCASE_INPUT.safeParse(input);
      return parsed.success ? { commands: pidShowcaseCommands(parsed.data.levelId) } : refusal(SHOWCASE_READ, parsed.error);
    },
  },
];
