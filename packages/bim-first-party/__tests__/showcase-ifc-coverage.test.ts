/**
 * @jest-environment node
 *
 * Showcase sheet G-932 (#2155): verifies the "IFC EXPORT COVERAGE" sheet exists once,
 * passes `sheetProof` with zero overlaps or print findings, renders both tables and
 * explanatory note citing `ifc-export-report` and `ifc-qto-coverage-check`, and derives
 * the Qto gate verdicts consistently from `RECORDED_IFC_EXPORT_COVERAGE` (which
 * `packages/bim-script/__tests__/ifc-export-report.test.ts` verifies class-for-class
 * against live `ifc.exportReport` and `exportTo("ifc")` on Showcase).
 */
import {
  buildSheetSceneFor,
  drawingCaps,
  sceneToSvg,
  sheetProof,
  validateModel,
  type ModelState,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  coverageShare,
  IFC_APPROXIMATION_KINDS,
  IFC_EXPORT_APPROXIMATED_SHOWCASE_TABLE,
  IFC_EXPORT_COVERAGE_CLASSES,
  IFC_EXPORT_COVERAGE_SHOWCASE_SHEET,
  IFC_EXPORT_COVERAGE_SHOWCASE_TABLE,
  IFC_QTO_CHECK_CLASSES,
  showcaseIfcExportApproximatedRows,
  showcaseIfcExportCoverageRows,
} from "../src/seed/showcase-ifc-export-coverage";
import { RECORDED_IFC_EXPORT_COVERAGE } from "../src/seed/showcase-ifc-export-coverage.recorded";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-ifc-coverage");
}, 300_000);

describe("Showcase sheet G-932 IFC Export Coverage (#2155)", () => {
  it("exists once with zero sheetProof findings, zero model issues, and renders both tables and examples", () => {
    const sheets = Object.values(model.elements).filter(
      (el) => el.kind === "sheet" && Reflect.get(el, "number") === "G-932",
    );
    expect(sheets).toHaveLength(1);
    expect(model.elements[IFC_EXPORT_COVERAGE_SHOWCASE_SHEET]).toMatchObject({
      kind: "sheet",
      number: "G-932",
      title: "IFC EXPORT COVERAGE",
    });

    expect(sheetProof(model, IFC_EXPORT_COVERAGE_SHOWCASE_SHEET).findings).toEqual([]);
    expect(
      validateModel(model).filter((issue) => issue.elementIds?.some((id) => id.includes("g932"))),
    ).toEqual([]);

    const scene = buildSheetSceneFor(model, IFC_EXPORT_COVERAGE_SHOWCASE_SHEET, { projectName: "Showcase" });
    expect(scene.textBlocks?.some((b) => b.itemId === "note-g932-ifc-export-coverage")).toBe(true);
    const svg = sceneToSvg(scene).replace(/\u00a0/g, " ");
    expect(svg).toContain("IFC4X3_ADD2");
    expect(svg).toContain("HAS A PROPERTY SET OF ITS OWN");
    expect(svg).toContain("HAS A QUANTITY SET OF ITS OWN");
    expect(svg).toContain("TAKEOFF QTO CHECK");
    expect(svg).toContain(drawingCaps("ifc-export-report"));
    expect(svg).toContain(drawingCaps("ifc-qto-coverage-check"));
    for (const ifcClass of IFC_EXPORT_COVERAGE_CLASSES) {
      expect(svg).toContain(drawingCaps(ifcClass));
    }

    const coverageView = model.elements[IFC_EXPORT_COVERAGE_SHOWCASE_TABLE] as
      | { props?: { scheduleV2?: { source?: { rows?: unknown } } } }
      | undefined;
    expect(coverageView?.props?.scheduleV2?.source?.rows).toEqual(showcaseIfcExportCoverageRows());
    const approxView = model.elements[IFC_EXPORT_APPROXIMATED_SHOWCASE_TABLE] as
      | { props?: { scheduleV2?: { source?: { rows?: unknown } } } }
      | undefined;
    expect(approxView?.props?.scheduleV2?.source?.rows).toEqual(showcaseIfcExportApproximatedRows());
  });

  it("derives the four-class Qto takeoff gate and approximation rows cleanly from the recorded Showcase report", () => {
    expect(RECORDED_IFC_EXPORT_COVERAGE.schema).toBe("IFC4X3_ADD2");
    expect(RECORDED_IFC_EXPORT_COVERAGE.rows.map((r) => r.ifcClass)).toEqual([...IFC_EXPORT_COVERAGE_CLASSES]);
    expect(RECORDED_IFC_EXPORT_COVERAGE.approximated.map((r) => r.kind)).toEqual([...IFC_APPROXIMATION_KINDS]);
    expect(coverageShare(0, 5)).toBe("none");
    expect(coverageShare(2, 5)).toBe("some");
    expect(coverageShare(5, 5)).toBe("every one");

    const qtoClassSet = new Set<string>(IFC_QTO_CHECK_CLASSES);
    const sheetRows = showcaseIfcExportCoverageRows();
    expect(sheetRows).toHaveLength(IFC_EXPORT_COVERAGE_CLASSES.length);
    for (const row of sheetRows) {
      const recorded = RECORDED_IFC_EXPORT_COVERAGE.rows.find((r) => r.ifcClass === row.ifcClass);
      expect(recorded).toBeDefined();
      if (!qtoClassSet.has(row.ifcClass)) {
        expect(row.qtoCheck).toBe("—");
      } else {
        expect(row.qtoCheck).toBe(recorded?.quantitySet === "every one" ? "PASS" : "FAIL — missing Qto");
      }
    }
  });
});
