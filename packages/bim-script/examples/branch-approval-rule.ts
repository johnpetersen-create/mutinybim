/**
 * The branch approval rule (#1402), like a protected-branch setting.
 *
 * By default a person approves every step. On Main a model manager may
 * enable unattended agent work for all authorized editors on all verified
 * development branches. This includes edits of any size, deletes, merges
 * into the active development branch and rebases. Only `none_including_merges`
 * also permits explicit merge proposals and approvals from the current open
 * development branch into Main. Agents still need merge access and must
 * satisfy required reviews, protections and revision checks. The hosted
 * preview reports `lands_without_approval`. Direct edits to Main always ask.
 *
 * Step "inspect" (the default) reports the rule. Step "set" is for the model's
 * owner, on Main: it previews setting the rule to `approvals`, a person
 * approves it, and it lands as one revision in Main's history. The model
 * server refuses it from anyone who doesn't manage the model, and on a branch.
 *
 * On Showcase (`npm run demo`), sheet G-708 step 8 explains it.
 *
 * Read-only start: npm run example -- branch-approval-rule
 */
import { defineScript, branches } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  notes: { publicNote: "Set whether agent work on this model's branches asks a person at each step." },
  parameters: {
    step: {
      type: "choice", label: "Step", default: "inspect",
      choices: [
        { value: "inspect", label: "Report the branch approval rule" },
        { value: "set", label: "Set the rule (the model's owner, on Main)" },
      ],
    },
    approvals: {
      type: "choice", label: "Branches", default: "each_step",
      choices: [
        { value: "each_step", label: "Ask a person at each step (default)" },
        { value: "none", label: "Allow unattended work on eligible development branches" },
        { value: "none_including_merges", label: "Also allow unattended merge proposals and approvals into Main" },
      ],
    },
  },
  run(ctx, { step, approvals }) {
    const meanings = {
      each_step: "Ask for approval at each step",
      none: "Allow unattended work on eligible development branches",
      none_including_merges: "Allow unattended development branch work and authorized merge proposals and approvals into Main",
    };
    if (step === "set") {
      const rule = approvals === "none" || approvals === "none_including_merges" ? approvals : "each_step";
      branches.setApprovals(ctx, { approvals: rule });
      ctx.label(meanings[rule]);
      return;
    }
    const current = branches.approvals(ctx);
    ctx.report("Branch approval rule", {
      approvals: current,
      on: branches.current(ctx)?.name ?? "Main",
      scope: branches.current(ctx) ? "Branch snapshot only. Inspect Main for the current rule." : "Current model policy",
      meaning: meanings[current],
    });
  },
});
