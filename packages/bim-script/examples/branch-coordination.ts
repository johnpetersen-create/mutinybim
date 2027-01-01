/**
 * Coordinate work between agents across model branches (#2793):
 *   - Read active assignments, dependencies, unread notices, and decisions.
 *   - Claim scoped responsibility before drawing (first claimant takes lead).
 *   - Record an assumption & dependency on an element/field so later changes
 *     emit structured change notices with previous and new values.
 *   - Acknowledge notices to advance your durable catch-up cursor.
 *   - Propose resolving an open question citing a project document or transcript.
 *
 * Run:
 *   npm run example -- branch-coordination
 */
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, coordination: true },
  parameters: {
    step: {
      type: "choice",
      label: "Step",
      default: "status",
      choices: [
        { value: "status", label: "Read assignments, notices, and decisions" },
        { value: "claim", label: "Claim scoped work on this branch" },
        { value: "depend", label: "Record a dependency and assumption" },
        { value: "ack", label: "Acknowledge unread notices" },
        { value: "propose", label: "Propose a source-cited question resolution" },
      ],
    },
    discipline: { type: "text", label: "Discipline tag", default: "mechanical", maxLength: 60 },
    zoneTag: { type: "text", label: "Zone/scope divider tag (optional)", default: "", maxLength: 60 },
    summary: { type: "text", label: "Work summary or assumption", default: "Laying out rooftop mechanical equipment", maxLength: 300 },
    elementId: { type: "text", label: "Depended-on element id", default: "dc-crah-1", maxLength: 200 },
    questionId: { type: "text", label: "Open question id", default: "", maxLength: 200 },
    sourceTitle: { type: "text", label: "Cited source document title", default: "Weekly Coordination Transcript", maxLength: 200 },
    sourceRef: { type: "text", label: "Cited source reference", default: "meeting-2026-12-10#00:18:40", maxLength: 400 },
  },
  run(ctx, p) {
    const state = branches.coordination(ctx);
    const firstLevel = ctx.model.levels()[0]?.id;

    if (p.step === "claim") {
      branches.claimWork(ctx, {
        summary: p.summary,
        scope: {
          disciplines: [p.discipline],
          ...(firstLevel ? { levelIds: [firstLevel] } : {}),
          ...(p.zoneTag.trim() ? { zoneTags: [p.zoneTag.trim()] } : {}),
        },
      });
      ctx.report("Claim staged", { summary: p.summary, discipline: p.discipline, levelId: firstLevel ?? null });
      return;
    }

    if (p.step === "depend") {
      branches.dependOn(ctx, {
        elementId: p.elementId,
        fields: ["values.weight", "values.serves", "position"],
        assumption: p.summary,
      });
      ctx.report("Dependency staged", { elementId: p.elementId, assumption: p.summary });
      return;
    }

    if (p.step === "ack") {
      if (!state || state.latestSeq <= state.cursorSeq) {
        ctx.report("Coordination", "No unread notices to acknowledge.");
        return;
      }
      branches.acknowledgeNotices(ctx, { upToSeq: state.latestSeq });
      ctx.report("Acknowledged", { upToSeq: state.latestSeq });
      return;
    }

    if (p.step === "propose") {
      if (!p.questionId.trim()) {
        ctx.report("Question required", "Pass questionId to propose a source-cited resolution.");
        return;
      }
      branches.proposeQuestionResolution(ctx, {
        questionId: p.questionId.trim(),
        proposedAnswer: p.summary,
        sources: [{ kind: "transcript", title: p.sourceTitle, reference: p.sourceRef }],
      });
      ctx.report("Resolution proposal staged", { questionId: p.questionId.trim(), sourceTitle: p.sourceTitle });
      return;
    }

    if (!state) {
      ctx.report("Coordination", "Cross-branch coordination is not served by this host.");
      return;
    }
    const unread = state.notices.filter((n) => n.seq > state.cursorSeq);
    ctx.report("Coordination", {
      policy: state.policy,
      cursorSeq: state.cursorSeq,
      latestSeq: state.latestSeq,
      assignments: state.assignments.map((a) => ({
        id: a.id,
        branch: a.branchName,
        role: a.role,
        status: a.status,
        summary: a.summary,
        scope: a.scope,
      })),
      dependencies: state.dependencies.map((d) => ({
        id: d.id,
        branch: d.branchName,
        branchId: d.branchId, // Run updates to this dependency on this branch.
        elementId: d.target.elementId,
        status: d.status,
        assumption: d.assumption,
        differences: d.differences ?? [],
        unchecked: d.unchecked ?? false,
      })),
      unreadNotices: unread.map((n) => ({
        seq: n.seq,
        kind: n.kind,
        from: n.sourceBranchName,
        inferred: Boolean(n.inferred),
        summary: n.summary,
        changes: n.changes,
      })),
      pendingProposals: state.proposals.map((pr) => ({
        id: pr.id,
        questionId: pr.questionId,
        proposedAnswer: pr.proposedAnswer,
        sources: pr.sources.map((s) => `${s.kind}: ${s.title} (${s.reference})`),
      })),
      confirmedDecisions: state.decisions.length,
    });
  },
});
