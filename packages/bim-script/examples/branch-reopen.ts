// SPDX-License-Identifier: Apache-2.0
/**
 * Resume work on a closed branch from Main. Run inspect first, then use
 * the closed branch's exact id with step "reopen". On Showcase, sheet
 * G-707 uses the MEP copy from the branch-close walkthrough.
 *
 * Read-only start: npm run example -- branch-reopen
 */
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    step: {
      type: "choice", label: "Step", default: "inspect",
      choices: [
        { value: "inspect", label: "List closed branches" },
        { value: "reopen", label: "Reopen the selected branch" },
      ],
    },
    target: { type: "text", label: "Closed branch ID from inspect", default: "", maxLength: 200 },
  },
  run(ctx, { step, target }) {
    const closedBranches = branches.list(ctx).filter(b => b.state === "closed");
    if (step === "inspect") {
      ctx.report("Closed branches", closedBranches.map(b => ({ id: b.id, name: b.name, baseRevision: b.baseRevision })));
      return;
    }
    if (step !== "reopen") throw new Error("Choose inspect or reopen.");
    const closed = closedBranches.find(b => b.id === target.trim());
    if (!closed) throw new Error("Run inspect on Main and copy the ID of a closed branch.");
    branches.reopen(ctx, { target: closed.id });
    ctx.label(`Reopen "${closed.name}" (${closed.id})`);
  },
});
