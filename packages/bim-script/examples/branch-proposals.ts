/**
 * Where is every hosted branch? Open, merge proposed and awaiting approval,
 * merged, or closed.
 *
 * A branch whose merge into Main is proposed stays `state: "open"` until a
 * person approves the merge: its changes are not on Main yet, and it has
 * not been lost. `branches.list(ctx)` gives each branch its `proposal`
 * (`{ id, state }` while the merge waits for approval, `null` when there is
 * none, absent when this host can't tell: a standalone server knows only the
 * proposals made through it), so the report below says which branches wait
 * on a reviewer instead of reading them all as "open".
 *
 * It changes nothing, so it also runs on a model server without branches.
 *
 * On Showcase (`npm run demo`), sheet G-709 walks through it, and the
 * Branch menu marks the seeded "Mechanical · West hall · Condensate and
 * chilled water coordination" branch "Merge proposed, awaiting approval".
 *
 * Read-only: npm run example -- branch-proposals
 */
import { defineScript, branches } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  notes: { publicNote: "Report every hosted branch with its state and any merge waiting for approval." },
  run(ctx) {
    const all = branches.list(ctx);
    const current = branches.current(ctx);
    const ended = (state: string) => state === "merged" || state === "closed";
    const waits = (b: (typeof all)[number]) => !ended(b.state) && (!!b.proposal || b.state === "merge_proposed");
    // proposal: { id, state } waiting; null: none; absent (undefined): this host can't tell for that branch.
    const approval = (b: (typeof all)[number]) => (waits(b) ? "awaiting approval" : b.proposal === undefined && !ended(b.state) ? "not known here" : "none waiting");
    const row = (b: (typeof all)[number]) => ({ id: b.id, name: b.name, state: b.state, baseRevision: b.baseRevision, merge: approval(b) });
    ctx.report("Branches", {
      current: current ? row(current) : "Main",
      awaitingApproval: all.filter(waits).map((b) => ({ ...row(b), proposal: b.proposal ?? null, note: "Not on Main yet: a person approves the merge." })),
      open: all.filter((b) => !ended(b.state) && !waits(b)).map(row),
      merged: all.filter((b) => b.state === "merged").map(row),
      closed: all.filter((b) => b.state === "closed").map(row),
      note: all.length === 0 ? "No hosted branches on this model (or this server edits Main only)." : `${all.length} branches; none is hidden.`,
    });
  },
});
