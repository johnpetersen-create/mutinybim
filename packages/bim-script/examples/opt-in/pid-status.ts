import { defineScript } from "@permitzip/bim-script";

// Run on a model that pins the P&IDs add-on. It changes nothing: it says, for each P&ID, which devices
// still need a place on it, and which tags and lines on it have nothing behind them in the model.
interface PidStatus {
  readonly pid: string;
  readonly notPlaced: readonly string[];
  readonly notInModel: readonly string[];
  readonly sharedTags: readonly string[];
  readonly linesNotInModel: readonly string[];
  readonly missingSymbols: readonly string[];
  readonly sharedSymbols: readonly string[];
}

export default defineScript({
  kind: "layout",
  reads: { kinds: ["pid.sheet", "pid.tag", "pid.line", "pid.markup", "part", "run_segment", "view", "viewport", "sheet"] },
  parameters: {},
  run(ctx) {
    const { pids } = ctx.read<{ pids: PidStatus[] }>("pid.status", {});
    for (const { pid, ...lists } of pids) {
      const open = Object.entries(lists).filter(([, names]) => names.length > 0);
      ctx.report(`P&ID ${pid}`, open.length === 0 ? "matches the model" : Object.fromEntries(open));
    }
  },
});
