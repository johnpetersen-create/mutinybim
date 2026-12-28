/** @jest-environment node */
import { buildSheetSceneFor } from "@permitzip/bim-kernel";
import { RISK_CHANGES_BUCKETS, RISK_CHANGES_ELEMENTS, RISK_CHANGES_ISSUES, RISK_CHANGES_PLAN, RISK_CHANGES_SHEET, RISK_REPORT_LEVEL, RISK_REPORT_PLAN, RISK_REPORT_QUESTIONS, RISK_REPORT_ROOMS, RISK_REPORT_SHADING, RISK_REPORT_SHEET } from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { evaluateClashes, evaluateRiskReport } from "../src";
import { openQuestionsOf } from "../src/risk-report";

const showcase = withShowcaseFixture();

it("G-940 hatches each room as the risk report counts it, and lists the same buckets (#2282)", () => {
  const model = showcase();
  const ducts = Object.keys(model.elements).filter((id) => id.startsWith("g940-") && model.elements[id]?.kind === "run_segment");
  expect(ducts).toHaveLength(6);
  const clashes = evaluateClashes(model, { ids: ducts, involving: true, types: ["hard"] });
  const ours = new Set<string>(Object.values(RISK_REPORT_QUESTIONS));
  const r = evaluateRiskReport(model, [{ source: "clashes", findings: clashes }], openQuestionsOf(model).filter((q) => ours.has(q.id)), { levels: [RISK_REPORT_LEVEL] });
  expect(r.totals).toEqual({ clashes: 3, "questions:open": 2 });
  expect(r.buckets.map((b) => [b.roomId ?? b.key, b.counts.clashes, b.counts["questions:open"], b.density?.total ?? null])).toEqual([
    [RISK_REPORT_ROOMS.plant, 2, 1, RISK_REPORT_SHADING[RISK_REPORT_ROOMS.plant].density],
    ["level:L2", 1, 0, null],
    [RISK_REPORT_ROOMS.store, 0, 1, RISK_REPORT_SHADING[RISK_REPORT_ROOMS.store].density],
  ]);

  // The hatches on the plan: crosshatch for the densest, none for the office.
  const fills = Object.values(model.elements).filter((el) => el.kind === "drawing_item" && "ownerId" in el && el.ownerId === RISK_REPORT_PLAN && "shape" in el && el.shape === "region");
  expect(fills.map((f) => ("fill" in f ? (f.fill as { pattern?: string }).pattern : undefined)).sort()).toEqual(["crosshatch", "dots"]);
  // A general-discipline view can retain every hatch and hide all three
  // crossings. Each 1:144 plan must draw the six 20-inch by 6-foot ducts.
  const scene = buildSheetSceneFor(model, RISK_REPORT_SHEET, { projectName: "Risk" });
  const visible = scene.primitives.filter(p => {
    if (p.kind !== "fill" || p.points.length !== 4) return false;
    const xs = p.points.map(q => q.x), ys = p.points.map(q => q.y);
    const w = (Math.max(...xs) - Math.min(...xs)) * 144;
    const h = (Math.max(...ys) - Math.min(...ys)) * 144;
    return Math.abs(Math.min(w, h) - 508) < 1 && Math.abs(Math.max(w, h) - 1828.8) < 1;
  });
  expect(visible).toHaveLength(ducts.length * 2);
  const sheet = model.elements[RISK_REPORT_SHEET];
  expect(sheet && "number" in sheet ? sheet.number : undefined).toBe("G-940");
}, 600_000);

it("G-947 boxes each room the stated change landed in and lists findings and changes as the risk report counts them (#2282)", () => {
  const model = showcase();
  const ducts = Object.keys(model.elements).filter((id) => id.startsWith("g940-") && model.elements[id]?.kind === "run_segment");
  for (const id of RISK_CHANGES_ELEMENTS) expect(model.elements[id]).toBeDefined();
  const clashes = evaluateClashes(model, { ids: ducts, involving: true, types: ["hard"] });
  const ours = new Set<string>(Object.values(RISK_REPORT_QUESTIONS));
  const r = evaluateRiskReport(model, [{ source: "clashes", findings: clashes }], openQuestionsOf(model).filter((q) => ours.has(q.id)), {
    levels: [RISK_REPORT_LEVEL], changes: { label: `${RISK_CHANGES_ISSUES.from} to ${RISK_CHANGES_ISSUES.to}`, elementIds: RISK_CHANGES_ELEMENTS },
  });
  expect(r.buckets.map((b) => ({ key: b.key, findings: b.total, changed: b.changed }))).toEqual(RISK_CHANGES_BUCKETS.map(({ key, findings, changed }) => ({ key, findings, changed })));
  expect(r.changes).toMatchObject({ given: 5, located: 5, unlocated: 0, removed: 0 });

  // A heavy dashed box round each room that took a change, and one round the crossing in no room.
  const heavy = Object.values(model.elements).filter((el) => el.kind === "drawing_item" && "ownerId" in el && el.ownerId === RISK_CHANGES_PLAN
    && "lineStyle" in el && (el.lineStyle as { pattern?: string } | undefined)?.pattern === "dashed");
  expect(heavy.map((el) => el.id).sort()).toEqual(["g947-changed-0", "g947-changed-2", "g947-changed-level"]);
  const scene = buildSheetSceneFor(model, RISK_CHANGES_SHEET, { projectName: "Risk" });
  expect(scene.primitives.length).toBeGreaterThan(0);
  const sheet = model.elements[RISK_CHANGES_SHEET];
  expect(sheet && "number" in sheet ? sheet.number : undefined).toBe("G-947");
}, 600_000);
