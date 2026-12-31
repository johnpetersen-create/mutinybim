// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Issue #319 Scope Item 3: Multi-Sheet Synthetic Commercial Site Plan Showcase
 * (`npm run demo:civil` -> `BIM_DEV_MODEL=civil-site` -> `createCivilSiteDemoModel`).
 *
 * Verifies:
 * 1. All 11 Arch D sheets (`C-001` through `C-401`) exist with live schedules,
 *    parametric civil standard details & narratives (`#4694`), differential-scale
 *    profiles (`1"=50' H, 1"=5' V`), live HEC-22 inlet curve chart, earthwork,
 *    HGL, photometrics, and fire-truck swept-path envelopes.
 * 2. `sheetProof` reports ZERO print-proof findings (zero overlaps, zero overhangs,
 *    zero collisions, zero tight notes, zero title-block overflows, zero value mismatches)
 *    on every single Arch D sheet.
 * 3. Multi-sheet Arch D PDF export via `@permitzip/bim-sheets` `renderDrawingSet`
 *    produces valid non-empty PDF bytes with all 11 pages at Arch D (2592 x 1728 pt).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  buildSheetSceneFor,
  elementsOfKind,
  evaluateFormSchedule,
  sceneToSvg,
  sheetProof,
  type ModelState,
} from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { nodeNoteFonts, renderDrawingSet } from "@permitzip/bim-sheets";
import { createCivilSiteDemoModel } from "../src/civil-site-demo";

const EXPECTED_SHEETS = [
  "C-001",
  "C-002",
  "C-101",
  "C-102",
  "C-103",
  "C-104",
  "C-201",
  "C-202",
  "C-301",
  "C-302",
  "C-401",
] as const;

describe("Issue #319 — Multi-sheet synthetic Commercial Site Plan Showcase (demo:civil)", () => {
  let model: ModelState;

  beforeAll(async () => {
    model = await createCivilSiteDemoModel("civil-site-demo-test");
  }, 60_000);

  it("wires `npm run demo:civil` to `node scripts/devserver.mjs civil-site` in root package.json", () => {
    const pkg = JSON.parse(readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["demo:civil"]).toBe("node scripts/devserver.mjs civil-site");
  });

  it("builds all 11 Arch D sheets (C-001..C-401) with live schedules, profiles, details, narratives, photometrics, and swept path", () => {
    const sheets = elementsOfKind(model.elements, "sheet")
      .filter((s) => !s.deleted)
      .sort((a, b) => (a.props?.sortOrder ?? 0) - (b.props?.sortOrder ?? 0));
    expect(sheets.map((s) => s.number)).toEqual([...EXPECTED_SHEETS]);
    for (const s of sheets) {
      expect(s.props?.titleBlock).toBe("arch_d_mutinybim");
    }

    // Live schedules all evaluate with populated model-backed rows.
    const schedViews = elementsOfKind(model.elements, "view").filter((v) => !v.deleted && v.viewType === "schedule");
    expect(schedViews.length).toBeGreaterThanOrEqual(16);

    const formRowCount = (kind: string): number => {
      const view = schedViews.find((v) => v.props?.formSchedule?.kind === kind);
      if (!view?.props?.formSchedule) throw new Error(`Missing form schedule view for kind "${kind}"`);
      return evaluateFormSchedule(model, view.props.formSchedule).grid.rows.length;
    };
    expect(formRowCount("civil_site_statistics")).toBeGreaterThanOrEqual(8);
    expect(formRowCount("civil_esc_takeoff")).toBeGreaterThanOrEqual(5);
    expect(formRowCount("civil_landscape_compliance")).toBeGreaterThanOrEqual(4);
    expect(formRowCount("exterior_luminaire_schedule")).toBeGreaterThanOrEqual(2);
    expect(formRowCount("exterior_photometrics_summary")).toBeGreaterThanOrEqual(5);

    const listRowCount = (viewId: string): number => {
      const view = schedViews.find((v) => v.id === viewId);
      if (!view?.props?.scheduleV2) throw new Error(`Missing list schedule view "${viewId}"`);
      return openScheduleWithFallback(model, view.props.scheduleV2, { viewId: view.id, revision: model.revision }).window(0, 50).rowCount;
    };
    expect(listRowCount("view-sched-sheet-index")).toBe(11);
    expect(listRowCount("view-sched-parking-cover")).toBe(2);
    expect(listRowCount("view-sched-easements-c102")).toBe(3);
    expect(listRowCount("view-sched-util-pipes")).toBeGreaterThanOrEqual(6);
    expect(listRowCount("view-sched-util-structs")).toBe(9);
    expect(listRowCount("view-sched-pipe-cap")).toBe(5);
    expect(listRowCount("view-sched-hgl")).toBe(5);
    expect(listRowCount("view-sched-catchments")).toBe(3);
    expect(listRowCount("view-sched-plants-c401")).toBe(6);

    // 3 differential-scale profiles (1"=50' H = 600, 1"=5' V = 60) on C-301.
    const profiles = elementsOfKind(model.elements, "view").filter((v) => !v.deleted && v.viewType === "profile");
    expect(profiles).toHaveLength(3);
    for (const p of profiles) {
      expect(p.props?.profile?.horizontalScale).toBe(600);
      expect(p.props?.profile?.verticalScale).toBe(60);
    }

    // All 12 parametric Civil Standard Details placed as linked detail views.
    const detailViews = elementsOfKind(model.elements, "view").filter((v) => !v.deleted && v.viewType === "detail");
    expect(detailViews).toHaveLength(12);

    // Parametric narratives & live inlet curve chart render into SVG sheets cleanly.
    const c002Svg = sceneToSvg(buildSheetSceneFor(model, "sheet-c002", { projectName: "SAMPLE COMMERCE PARK" }));
    expect(c002Svg).toContain("GENERAL CIVIL CONSTRUCTION NOTES");
    expect(c002Svg).toContain("SITE UTILITY CONSTRUCTION");
    const c201Svg = sceneToSvg(buildSheetSceneFor(model, "sheet-c201", { projectName: "SAMPLE COMMERCE PARK" }));
    expect(c201Svg).toContain("EROSION");
    const c302Svg = sceneToSvg(buildSheetSceneFor(model, "sheet-c302", { projectName: "SAMPLE COMMERCE PARK" }));
    expect(c302Svg).toContain("INLET CAPACITY CURVE");
  });

  it("passes sheetProof with ZERO findings (0 overlaps, 0 overhangs, 0 collisions, 0 tight, 0 overflow) on every Arch D sheet", () => {
    const sheets = elementsOfKind(model.elements, "sheet")
      .filter((s) => !s.deleted)
      .sort((a, b) => (a.props?.sortOrder ?? 0) - (b.props?.sortOrder ?? 0));
    for (const sheet of sheets) {
      const proof = sheetProof(model, sheet.id, { projectName: "SAMPLE COMMERCE PARK" });
      expect({ sheet: sheet.number, findings: proof.findings }).toEqual({
        sheet: sheet.number,
        findings: [],
      });
    }
  });

  it("exports a clean 11-page Arch D multi-sheet vector PDF via @permitzip/bim-sheets", async () => {
    const rendered = await renderDrawingSet(model, {
      projectName: "SAMPLE COMMERCE PARK",
      projectNumber: "SCP-2026-01",
      firmName: "SYNTHETIC CIVIL ENGINEERING",
      title: "Sample Commerce Park — Commercial Site Plan Set",
      renderer: "mutinybim-civil-showcase-test",
      snapshotSha256: "0".repeat(64),
      noteFonts: nodeNoteFonts(),
    });
    expect(rendered.sheets.map((s) => s.number)).toEqual([...EXPECTED_SHEETS]);
    expect(rendered.pdf.bytes.length).toBeGreaterThan(100_000);
    expect(Buffer.from(rendered.pdf.bytes.subarray(0, 5)).toString("ascii")).toBe("%PDF-");

    const pdf = await PDFDocument.load(rendered.pdf.bytes);
    expect(pdf.getPageCount()).toBe(11);
    for (let i = 0; i < pdf.getPageCount(); i++) {
      const page = pdf.getPage(i);
      // Arch D landscape: 36" x 24" = 2592 x 1728 pt.
      expect(Math.round(page.getWidth())).toBe(2592);
      expect(Math.round(page.getHeight())).toBe(1728);
    }
  }, 60_000);
});
