/**
 * Change the implementation anchor on a synthetic proposal, not on the
 * approved plan. The optional G-712 notes sheet is only a demonstration.
 * Set preview_sample_sheet to false to see the report without model edits.
 */
import { defineScript, documents, drafting, units } from "@permitzip/bim-script";

const anchor = { id: "notice-to-proceed", date: "2026-01-01" };
const main = { id: "main", label: "Main monthly plan", unit: "month", offset: 1, bands: [
  { id: "review", label: "Prepare scope", phase: "pre_implementation", start: -1, endExclusive: 0 },
  { id: "assembly", label: "Building assembly", phase: "implementation", start: 0, endExclusive: 1 },
] };
const supplier = { id: "supplier", label: "Supplier weekly plan", parentId: "main", unit: "week", offset: -1, bands: [
  { id: "handoff", label: "Supply handoff", phase: "pre_implementation", start: -2, endExclusive: -1 },
  { id: "install", label: "Equipment installation", phase: "implementation", start: 1, endExclusive: 3 },
] };
const approved = { id: "sample-program", revision: "approved-1", status: "approved", anchor, lanes: [{ ...main, offset: 0 }] };

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: {
    requested_anchor: { type: "text", label: "Requested implementation anchor (YYYY-MM-DD)", default: "2026-03-01", maxLength: 10 },
    preview_sample_sheet: { type: "boolean", label: "Preview a synthetic rebase notes sheet", default: true },
  },
  run(ctx, v) {
    const proposed = { id: approved.id, revision: "working-2", status: "proposed", anchor, basedOn: documents.pinApprovedSchedule(approved), lanes: [main, supplier] };
    const input = { approved, proposed, targetAnchor: v.requested_anchor };
    const exact = documents.previewScheduleRebase(input);
    const report = documents.previewScheduleRebase({ ...input, logic: { proposal: exact.proposed.pin, dependencies: [{
      id: "assembly-before-install", from: { laneId: "main", bandId: "assembly" }, to: { laneId: "supplier", bandId: "install" },
      relation: "FS", lag: { days: 0, calendar: "calendar_days" },
    }] } });
    ctx.report("Planned-only schedule rebase", report);
    if (!v.preview_sample_sheet) return;
    ctx.note({ publicNote: "Add a synthetic note illustrating a schedule rebase preview. No approved or planned dates are changed." });
    ctx.label("Preview synthetic schedule rebase notes only");
    const sheet = documents.sheet(ctx, { number: "G-712", name: "Synthetic schedule rebase preview" });
    const when = (window: (typeof report.proposed.lanes)[number]["bands"][number]["after"]) => window.kind === "dated"
      ? `${window.start} to ${window.endExclusive}` : "unresolved";
    const lines = report.proposed.lanes.flatMap((lane) => lane.bands.map((range) =>
      `${range.label}: ${when(range.before)} → ${when(range.after)}${range.phase === "pre_implementation" ? " (held fixed)" : range.dependencyDelayPeriods ? " (waits for its prerequisite)" : ""}`));
    drafting.note(ctx, { view: sheet, at: { x: units.mm(90), y: units.mm(120) }, width: units.mm(380), textHeight: units.mm(4),
      text: ["SYNTHETIC REBASE  /  PLANNED ONLY", `Baseline: ${report.approved.pin.revision}; working: ${report.proposed.pin.revision}`,
        `Requested implementation anchor: ${report.proposed.requestedAnchor}; period ends are exclusive.`, ...lines].join("\n") });
  },
});
