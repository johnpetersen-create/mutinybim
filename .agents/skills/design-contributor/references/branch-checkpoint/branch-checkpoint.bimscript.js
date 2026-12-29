// Read-only hosted BIMScript. Supply the actual parent head from a separate, fresh read.
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    expectedBranch: { type: "text", label: "Current branch ID", default: "", maxLength: 120 },
    expectedParent: { type: "text", label: "Main or direct parent branch ID", default: "", maxLength: 120 },
    parentRevision: { type: "text", label: "Parent revision from a separate live summary", default: "", maxLength: 16 }
  },
  run(ctx, v) {
    const b = branches.current(ctx);
    const report = value => ctx.report("Branch checkpoint", value);
    const stop = reason => report({ drift: "unverified", reason, next: ["Verify the branch and parent in fresh summaries, then repeat."] });
    const open = state => state === "open" || state === "merge_proposed";
    const revision = n => Number.isSafeInteger(n) && n >= 0;
    if (!b || b.id !== v.expectedBranch.trim() || !open(b.state)) return stop("Select the expected open branch.");
    const target = v.expectedParent.trim();
    const parentId = target.toLowerCase() === "main" ? null : target;
    if (!target || b.parentId !== parentId || b.id === parentId) return stop("Parent ID is missing, mismatched or circular.");
    const raw = v.parentRevision.trim(), head = Number(raw);
    if (!/^\d+$/.test(raw) || !revision(head) || !revision(b.baseRevision) || !revision(b.revision))
      return stop("The parent head, branch base and source head must be nonnegative integer revisions.");
    if (head < b.baseRevision) return stop("The supplied parent revision predates the branch base. Check for a changed lineage.");

    const visible = branches.list(ctx);
    const parent = visible.find(x => x.id === parentId);
    if (parentId !== null && (!parent || !open(parent.state)))
      return stop("Parent is unavailable, closed or merged. Recheck the actual comparison target.");

    // Open descendants through merged copies can still pin this branch's history.
    const children = new Map();
    for (const x of visible) {
      if (!children.has(x.parentId)) children.set(x.parentId, []);
      children.get(x.parentId).push(x);
    }
    const parents = new Set([b.id]), blockers = new Set();
    for (const id of parents) {
      for (const child of children.get(id) || []) {
        if (child.state === "merged") parents.add(child.id);
        if (open(child.state)) blockers.add(child.id);
      }
    }

    const delta = head - b.baseRevision, p = b.proposal, c = p?.checks;
    const stale = [];
    if (p?.branchHead != null && p.branchHead !== b.revision) stale.push("submitted source");
    if (p?.mainHead != null && p.mainHead !== head) stale.push("submitted target");
    if (c && c.revision !== b.revision) stale.push("checked source");
    if (c?.scope && c.scope.baseRevision !== b.baseRevision) stale.push("comparison base");
    if (c?.scope && c.scope.targetRevision !== head) stale.push("comparison target");
    const next = [];
    if (blockers.size) next.push("Coordinate visible dependent copies with their owners before any rebase.");
    if (delta > 0) next.push("Preserve evidence. Once dependencies are clear, preview an authorized rebase onto the parent. Read back, reconcile and rerun affected QA.");
    if (p === undefined || (b.state === "merge_proposed" && !p))
      next.push("Verify pending reviews in the editor. The metadata is inconclusive.");
    if (p) {
      next.push("Inspect the open proposal, conflicts and reviewer requirements before acting.");
      if (delta || stale.length || !c?.scope || c.complete !== true || !revision(c.counts?.error))
        next.push("Verify the latest comparison and refresh the existing review and source checks when authorized.");
      if (c?.counts?.error > 0) next.push("Investigate reported errors and repeat affected checks.");
      if (c?.removed > 0) next.push("Review removals separately. Source checks cannot inspect deleted elements.");
    }
    if (!delta && !p && p !== undefined && b.state === "open")
      next.push("Base matches the supplied parent head. Continue QA and preview a proposal at the next review milestone.");

    report({
      branch: b.id, sourceRevision: b.revision, parent: parentId ?? "Main",
      baseRevision: b.baseRevision, suppliedParentRevision: head, parentRevisionsBehind: delta,
      drift: delta ? "behind" : "current",
      visibleOpenDependents: blockers.size, exampleDependent: [...blockers][0] ?? null,
      proposal: p ? { id: p.id, state: p.state, stale } :
        p === null && b.state === "open" ? "none" : "unknown",
      sourceChecks: c ? {
        revision: c.revision, complete: c.complete === true, errors: c.counts?.error ?? null,
        warnings: c.counts?.warning ?? null, removed: c.removed ?? null,
        comparison: c.scope ?? null
      } : null,
      next
    });
  }
});
