/**
 * @jest-environment node
 *
 * Showcase sheet E-154 (#2285, second step): the Building B long-lead
 * timeline. The switchboards (40 weeks) and CRAH units (26 weeks) carry the
 * lead times E-153 stored; every data hall part is in the Phase 2B stage,
 * which starts 1 December 2026. So the switchboards must be ordered by
 * 24 February 2026 and the CRAH units by 2 June 2026. The UPS (10 weeks) is
 * not long-lead and is not listed. The sheet prints the live schedule.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, longLeadTimeline, sceneToSvg } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { commit } from "../../bim-kernel/__tests__/q7-fixtures";
import { BILL_OF_MATERIALS_FAMILIES, BILL_OF_MATERIALS_LONG_LEAD_WEEKS } from "../src/seed/showcase-bill-of-materials";
import { LONG_LEAD_TIMELINE_SHEET, LONG_LEAD_TIMELINE_VIEW } from "../src/seed/showcase-long-lead-timeline";

describe("Showcase E-154: long-lead timeline against the 4D stages", () => {
  const m = createShowcaseDemoModel();

  it("reads each long-lead type against the Phase 2B stage with its order-by date", () => {
    const timeline = longLeadTimeline(m.elements, { longLeadOverWeeks: BILL_OF_MATERIALS_LONG_LEAD_WEEKS, families: BILL_OF_MATERIALS_FAMILIES });
    expect(timeline.rows.map((r) => [r.label.split(":")[0], r.leadTime.weeks, r.stage?.id, r.needBy, r.orderBy, r.undated])).toEqual([
      ["Main distribution switchboard", 40, "stage-campus-b-mep", "2026-12-01", "2026-02-24", null],
      ["Computer room air handler (CRAH)", 26, "stage-campus-b-mep", "2026-12-01", "2026-06-02", null],
    ]);
    expect(timeline.rows.every((r) => r.partsWithoutDate.length === 0)).toBe(true);
  });

  it("E-154 prints the live schedule with the stage, need-by and order-by dates", () => {
    expect(m.elements[LONG_LEAD_TIMELINE_SHEET]).toMatchObject({ kind: "sheet", number: "E-154" });
    expect(m.elements[LONG_LEAD_TIMELINE_VIEW]).toMatchObject({ kind: "view", viewType: "schedule" });
    const scene = buildSheetSceneFor(m, LONG_LEAD_TIMELINE_SHEET, { projectName: "Showcase" });
    const words = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
    expect(words).toContain("2026-02-24");
    expect(words).toContain("2026-06-02");
    expect(words).toContain("2026-12-01");
    expect(words).toContain("ORDER BY");
    // The UPS is under the threshold: not on the timeline.
    expect(words).not.toContain("Uninterruptible");
    expect(sceneToSvg(scene).replace(/\u00a0/g, " ")).toContain("BUILDING B — LONG-LEAD TIMELINE AGAINST THE 4D STAGES");
  });

  it("replaces the printed dates everywhere when Phase 2B moves one week", () => {
    const next = withModelStatePacks(m, () => commit(m, {
      type: "edit_construction_stage", stageId: "stage-campus-b-mep", plannedStart: "2026-12-08",
    }));
    const svg = sceneToSvg(buildSheetSceneFor(next, LONG_LEAD_TIMELINE_SHEET, { projectName: "Showcase" }));
    for (const date of ["2026-03-03", "2026-06-09", "2026-12-08"]) expect(svg).toContain(date);
    for (const date of ["2026-02-24", "2026-06-02", "2026-12-01"]) expect(svg).not.toContain(date);
  });
});
