/**
 * @jest-environment node
 *
 * Wave 7 (#1063): Verifies the Showcase model ships a custom graphic
 * `TitleBlockDefinition` (`kind: "graphic"` slots with vector rects, lines,
 * polygon accent, and `{field}` bindings alongside `revisions` and `sheet_data`)
 * on sheet G-025 while preserving Print Proof baselines (0 collisions,
 * 0 valueMismatches, 0 generatedUnitLeaks in both imperial and metric) and
 * producing valid vector `%PDF-` output with no `NaN` tokens.
 */
import {
  buildSheetSceneFor,
  commandSchema,
  executeCommand,
  sceneToSvg,
  sheetProof,
  titleBlockOrientationOf,
  titleBlockRowSchema,
  type TitleBlockGraphicSlot,
} from "@permitzip/bim-kernel";
import { ALL_RULES, type RuleContext } from "@permitzip/bim-lint";
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- test-only PDF verification of the Showcase sheet scene
import { nodeNoteFonts, renderSheetPdf } from "@permitzip/bim-sheets";
import { createShowcaseDemoModel } from "../src/seed/showcase";

const PROJECT = "MutinyBIM Showcase";
const SHEET_ID = "sheet-g025-title";

describe("wave7-showcase-title-block-1063", () => {
  const model = createShowcaseDemoModel("showcase-tb-1063");

  it("includes a custom graphic TitleBlockDefinition on Showcase G-025 with vector primitives and bound sheet fields", () => {
    const sheet = model.elements[SHEET_ID];
    expect(sheet?.kind).toBe("sheet");
    if (sheet?.kind !== "sheet") return;

    const row = sheet.props?.titleBlockRow;
    expect(row).toBeDefined();
    if (!row) return;

    const parsed = titleBlockRowSchema.parse(row);
    expect(titleBlockOrientationOf(parsed.definition)).toBe("right");

    const graphicSlots = parsed.definition.slots.filter(
      (s): s is TitleBlockGraphicSlot => s.kind === "graphic",
    );
    expect(graphicSlots.length).toBeGreaterThanOrEqual(1);
    expect(parsed.definition.slots.some((s) => s.kind === "revisions")).toBe(true);
    expect(parsed.definition.slots.some((s) => s.kind === "sheet_data")).toBe(true);

    // Graphic slots carry vector geometry (rects, lines, polygon accent) and bound fields.
    const allRects = graphicSlots.flatMap((s) => s.rects ?? []);
    const allLines = graphicSlots.flatMap((s) => s.lines ?? []);
    const allPolygons = graphicSlots.flatMap((s) => s.polygons ?? []);
    const allTexts = graphicSlots.flatMap((s) => s.texts ?? []);

    expect(allRects.length).toBeGreaterThanOrEqual(2);
    expect(allLines.length).toBeGreaterThanOrEqual(2);
    expect(allPolygons.length).toBeGreaterThanOrEqual(1);

    const boundFields = new Set(allTexts.flatMap((t) => (t.field ? [t.field] : [])));
    const templates = allTexts.flatMap((t) => (t.template ? [t.template] : []));
    expect(boundFields.has("project_name")).toBe(true);
    expect(boundFields.has("sheet_title")).toBe(true);
    expect(boundFields.has("date")).toBe(true);
    expect(templates.some((tpl) => tpl.includes("{sheet_number}"))).toBe(true);
  });

  it("passes buildSheetSceneFor, sheetProof, and title-field-not-printing with 0 collisions, 0 valueMismatches, and 0 generatedUnitLeaks", () => {
    const sheet = model.elements[SHEET_ID];
    expect(sheet?.kind).toBe("sheet");
    if (sheet?.kind !== "sheet") return;

    const scene = buildSheetSceneFor(model, SHEET_ID, { projectName: PROJECT });
    const texts = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(texts).toEqual(
      expect.arrayContaining([
        "GRAPHIC COVER",
        "SYNTHETIC TITLE REVIEW",
        "COVER AND DRAWING INDEX",
        "G-025",
        "PROJECT NO.",
        "P-SYN-025",
        "CONTRACT NO.",
        "AG-SYN-462",
      ]),
    );

    // Polygon accent and banner tint fills render in the scene.
    expect(scene.primitives.some((p) => p.kind === "fill" && p.color === "#9DB01C")).toBe(true);
    expect(scene.primitives.some((p) => p.kind === "fill" && p.color === "#F4F7E1")).toBe(true);

    const svg = sceneToSvg(scene);
    expect(svg).toContain("<svg");
    expect(svg.includes("NaN")).toBe(false);

    // Imperial Print Proof check
    const proof = sheetProof(model, SHEET_ID, { projectName: PROJECT });
    const generatedUnitLeaks = proof.findings.filter(
      (f) => f.kind === "unit_leak" && f.source === "generated",
    ).length;
    expect(proof.counts.collision).toBe(0);
    expect(proof.crowdedLabels).toBe(0);
    expect(proof.counts.value_mismatch).toBe(0);
    expect(generatedUnitLeaks).toBe(0);

    // `title-field-not-printing` rule must emit 0 value mismatches for G-025.
    const titleRule = ALL_RULES.find((r) => r.id === "title-field-not-printing");
    expect(titleRule).toBeDefined();
    let titleValueMismatches = 0;
    const ctx = {
      model,
      projectName: PROJECT,
      emit: () => {
        titleValueMismatches += 1;
      },
    } as unknown as RuleContext;
    titleRule?.run(ctx, sheet);
    expect(titleValueMismatches).toBe(0);

    // Metric Showcase copy also reports 0 collisions, 0 valueMismatches, 0 generatedUnitLeaks on G-025.
    const metricRes = executeCommand(
      model,
      commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }),
    );
    expect(metricRes.ok).toBe(true);
    if (!metricRes.ok) return;

    const metricProof = sheetProof(metricRes.model, SHEET_ID, { projectName: PROJECT });
    const metricGeneratedUnitLeaks = metricProof.findings.filter(
      (f) => f.kind === "unit_leak" && f.source === "generated",
    ).length;
    expect(metricProof.counts.collision).toBe(0);
    expect(metricProof.counts.value_mismatch).toBe(0);
    expect(metricGeneratedUnitLeaks).toBe(0);
  });

  it("renderSheetPdf produces valid %PDF- bytes with hasNaN === false in both color and monochrome modes", async () => {
    const scene = buildSheetSceneFor(model, SHEET_ID, { projectName: PROJECT });
    const fonts = nodeNoteFonts();
    const meta = {
      title: "G-025 COVER AND DRAWING INDEX",
      modelRevision: model.revision,
      snapshotSha256: "0".repeat(64),
      renderer: "wave7-showcase-title-block-1063",
    };

    const colorPdf = await renderSheetPdf(scene, meta, fonts, null, { sceneFonts: fonts });
    const colorHeader = Buffer.from(colorPdf.bytes.subarray(0, 5)).toString("ascii");
    const colorHasNaN = Buffer.from(colorPdf.bytes).toString("latin1").includes("NaN");
    expect(colorHeader).toBe("%PDF-");
    expect(colorPdf.bytes.byteLength).toBeGreaterThan(500);
    expect(colorHasNaN).toBe(false);

    const monoPdf = await renderSheetPdf(scene, meta, fonts, null, { sceneFonts: fonts, monochrome: true });
    const monoHeader = Buffer.from(monoPdf.bytes.subarray(0, 5)).toString("ascii");
    const monoHasNaN = Buffer.from(monoPdf.bytes).toString("latin1").includes("NaN");
    expect(monoHeader).toBe("%PDF-");
    expect(monoPdf.bytes.byteLength).toBeGreaterThan(500);
    expect(monoHasNaN).toBe(false);
  });
});
