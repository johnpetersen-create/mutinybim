/**
 * Re-grade a saved sewer to a revised utility survey: two linked DXF revisions of one sanitary
 * line, the second re-shot 40 mm lower at the downstream manhole. The review shows the change;
 * civil.regradeToCadSurvey then holds the upstream end, which still matches, and grades the pipe
 * with routes.slope so its downstream invert lands on the survey. Plan position is kept. Preview
 * it, then apply. All geometry is synthetic.
 *
 * Run: npm run example -- cad-survey-regrade
 */
import { building, civil, defineScript, documents, routes, units } from "@permitzip/bim-script";

const m = units.m;
// LandXML points are northing, easting, elevation: ground rising gently to the east.
const TIN = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
  <Surface name="Regrade Ground"><Definition surfType="TIN"><Pnts>
    <P id="1">0 0 5.0</P><P id="2">3 0 5.0</P><P id="3">3 12 5.3</P><P id="4">0 12 5.3</P>
  </Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface>
</Surfaces></LandXML>`;

/** One survey revision as a DXF reader stores it: metres, heights kept on 3D lines (x1, y1, z1, x2, y2, z2, layer). */
function survey(line: readonly [number, number, number, number, number, number, number]) {
  return {
    cadUnit: "m" as const,
    layers: [{ name: "SAN-1", color: "#16a34a" }],
    segments: [],
    segments3d: [line],
    bounds: { minX: 1, minY: 1, maxX: 11, maxY: 1.02, minZ: 3.1, maxZ: 3.4 },
  };
}

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "civil.grading_surface", "drawing_underlay"] },
  parameters: {},
  run(ctx) {
    ctx.label("Re-grade the sewer to the revised survey");
    ctx.note({ publicNote: "Grade the saved sewer to its line in the revised survey, holding the end that still matches. Preview it, then apply." });
    const level = building.level(ctx, { name: "Regrade datum", elevation: m(0) });
    civil.importLandXml(ctx, { landXml: TIN, level, roles: { "Regrade Ground": "existing" } });
    const run = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(8), "pvc"),
      system: { id: "regrade-sanitary", kind: "sanitary", name: "Sanitary" },
      height: m(3.5), slope: { rise: m(0.02), per: m(1) }, flow: "with_points",
      points: [{ x: m(1), y: m(1) }, { x: m(11), y: m(1) }],
    });
    const pipe = run.segment(1);

    // Revision A matches the saved pipe. Revision B is drawn from the downstream end, 40 mm lower there and 20 mm north.
    const before = documents.linkCad(ctx, {
      id: "cad-regrade-rev-a", name: "regrade-survey-rev-a.dxf", format: "dxf", cadUnit: "m",
      host: { kind: "level", level }, vectors: survey([1, 1, 3.39, 11, 1, 3.19, 0]),
    });
    const after = documents.linkCad(ctx, {
      id: "cad-regrade-rev-b", name: "regrade-survey-rev-b.dxf", format: "dxf", cadUnit: "m",
      host: { kind: "level", level }, vectors: survey([11, 1.02, 3.15, 1, 1, 3.39, 0]),
    });
    const binding = { segment: pipe, layer: "SAN-1", z: "invert" } as const;
    const review = () => {
      const row = civil.reviewCadUtilityRevision(ctx, { before, after, surface: "gs-regrade-ground", unit: "m", bindings: [binding] }).rows[0];
      if (row?.state !== "read" || row.after.state !== "read") throw new Error("The sewer's line in revision B was not read.");
      return { saved: row.saved, survey: row.after };
    };
    const was = review();

    // One pipe: hold the end that matches the survey, grade the other end to it.
    const regrade = civil.regradeToCadSurvey(ctx, { ...binding, drawing: after, unit: "m" });
    const now = review();
    ctx.report("Sewer re-graded to survey revision B", {
      pipe,
      hold: regrade.state === "regrade" ? regrade.hold : null,
      graded: regrade.graded,
      savedInvertsMm: was.saved.invertsMm,
      surveyInvertsMm: regrade.surveyInvertsMm,
      shiftFromSurveyBeforeMm: was.survey.invertShiftMm,
      shiftFromSurveyAfterMm: now.survey.invertShiftMm,
      savedSlope: was.saved.slope,
      gradedSlope: now.saved.slope,
      message: regrade.message,
    });
  },
});
