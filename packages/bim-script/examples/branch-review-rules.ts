/**
 * Automatic branch review submissions and updates (#4417).
 *
 * By default every `branches.proposeMerge` asks a person for confirmation,
 * including under `none`. The separate `none_including_merges` mode permits
 * authorized explicit proposals and approvals into Main. On Main
 * a model manager can set an independent rule listing source branch names or
 * glob patterns (`*` and `?`) that may submit and update merge reviews
 * automatically.
 *
 * Matching open development branches can submit a review without a separate
 * confirmation and keep their open review fresh when later source commits
 * land — preserving the same discussion, expiring outdated decisions, and
 * refreshing automated checks. Private copies, access to both source and
 * target branches, explicit confirmation requests (`confirm: true` or
 * `ask_first: true`), and the separate decision to approve or land a merge on
 * Main all stay strictly enforced.
 *
 * Step "inspect" (the default) reports Main's rule. Step "set" configures
 * `patterns` (comma-separated, or blank to clear patterns) on Main.
 *
 * Read-only start: npm run example -- branch-review-rules
 */
import { defineScript, branches } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  notes: { publicNote: "Inspect or configure which model branches may submit and update reviews automatically." },
  parameters: {
    step: {
      type: "choice",
      label: "Step",
      default: "inspect",
      choices: [
        { value: "inspect", label: "Report the branch review submission rule" },
        { value: "set", label: "Set automatic review branch patterns (manager on Main)" },
      ],
    },
    patterns: {
      type: "text",
      label: "Branch names or patterns (comma-separated; blank clears patterns)",
      default: "agent/*, option-*",
    },
  },
  run(ctx, { step, patterns }) {
    const parsed = String(patterns ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (step === "set") {
      branches.setReviewRules(ctx, { autoSubmitBranches: parsed });
      ctx.label(
        parsed.length > 0
          ? `Allow automatic review submissions for ${parsed.join(", ")}`
          : "Clear automatic review submission patterns",
      );
      return;
    }
    const rules = branches.reviewRules(ctx);
    ctx.report("Branch review submission rules", {
      autoSubmitBranches: rules.autoSubmitBranches,
      on: branches.current(ctx)?.name ?? "Main",
      scope: branches.current(ctx) ? "Branch snapshot only. Inspect Main for the current rule." : "Current model policy",
      independentOfUnattendedEdits: true,
      editApprovals: branches.approvals(ctx),
      meaning: rules.autoSubmitBranches.length > 0
        ? `Matching open development branches (${rules.autoSubmitBranches.join(", ")}) may submit and update reviews automatically. Approving or landing a merge still requires a separate decision.`
        : "No automatic submissions by branch name. Check the branch approval rule for explicit proposals into Main.",
    });
  },
});
