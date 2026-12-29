/**
 * Close a finished or abandoned hosted branch without deleting it.
 *
 * Step "inspect" (the default) reports the branches on this model and which
 * of them can be closed. It changes nothing, so it also runs on a model
 * server without branches.
 *
 * Step "close" closes the branch named in `target` (its id, composite
 * `<model>~<id>` or exact name) in its own script, with an optional reason.
 * A person approves every close. The branch keeps its history and becomes
 * read-only; nothing is deleted. Main, a merged or already-closed branch and
 * a branch you may not edit are refused.
 *
 * On Showcase (`npm run demo`), sheet G-707 walks through closing the
 * "MEP test branch (carried into unified set)" copy.
 *
 * Read-only start: npm run example -- branch-close
 */
import { defineScript, branches } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  notes: { publicNote: "Close a finished hosted branch; it keeps its history and becomes read-only." },
  parameters: {
    step: {
      type: "choice", label: "Step", default: "inspect",
      choices: [
        { value: "inspect", label: "List branches and which can be closed" },
        { value: "close", label: "Close the target branch" },
      ],
    },
    target: { type: "text", label: "Branch to close (id or exact name)", default: "", maxLength: 200 },
    reason: { type: "text", label: "Why it is closed (optional)", default: "", maxLength: 400 },
  },
  run(ctx, { step, target, reason }) {
    const all = branches.list(ctx);
    if (step === "close") {
      if (!target.trim()) throw new Error("Name the branch to close in target (its id or exact name).");
      branches.close(ctx, { target, ...(reason.trim() ? { reason } : {}) });
      ctx.label(`Close branch "${target.trim()}"${reason.trim() ? `: ${reason.trim()}` : ""}`);
      return;
    }
    if (step !== "inspect") throw new Error("Choose inspect or close.");
    ctx.report("Branches", {
      current: branches.current(ctx),
      myOpenBranches: all.filter(b => b.mine && (b.state === "open" || b.state === "merge_proposed")).map(b => b.name),
      closable: all.filter((b) => b.state === "open" || b.state === "merge_proposed").map((b) => ({ id: b.id, name: b.name, state: b.state })),
      notClosable: all.filter((b) => b.state !== "open" && b.state !== "merge_proposed").map((b) => ({ id: b.id, name: b.name, state: b.state })),
      note: all.length === 0 ? "No hosted branches on this model (or this server edits Main only)." : "Run again with step \"close\" and a target to close one.",
    });
  },
});
