/**
 * A revised utility survey against the saved sewer: two linked DXF revisions of one sanitary
 * line, the second re-shot 40 mm lower at the downstream manhole and drawn the other way,
 * with a new water line added. The review reads each revision's line on layer SAN-1, matches
 * its ends to the pipe's, and reports inverts, slope, shifts and cover at the two ends.
 * Nothing is changed. All geometry is synthetic.
 *
 * Run: npm run example -- cad-utility-revision
 */
import { building, civil, defineScript, documents, routes, units } from "@permitzip/bim-script";

const m = units.m;
// LandXML points are northing, easting, elevation: ground rising gently to the east.
const TIN = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
  <Surface name="Survey Ground"><Definition surfType="TIN"><Pnts>
    <P id="1">0 0 5.0</P><P id="2">3 0 5.0</P><P id="3">3 12 5.3</P><P id="4">0 12 5.3</P>
  </Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface>
</Surfaces></LandXML>`;

/** One survey revision as a DXF reader stores it: metres, heights kept on 3D lines (x1, y1, z1, x2, y2, z2, layer). */
function survey(lines: readonly (readonly [number, number, number, number, number, number, number])[]) {
  return {
    cadUnit: "m" as const,
    layers: [{ name: "SAN-1", color: "#16a34a" }, { name: "W-NEW", color: "#2563eb" }],
    segments: [],
    segments3d: lines,
    bounds: { minX: 1, minY: 1, maxX: 11, maxY: 2, minZ: 3.1, maxZ: 4.0 },
  };
}

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "civil.grading_surface", "drawing_underlay"] },
  parameters: {},
  run(ctx) {
    ctx.label("Survey revision against the saved sewer");
    ctx.note({ publicNote: "Link two revisions of a utility survey and compare the sewer's line in each with the saved pipe. Nothing in the model is changed." });
    const level = building.level(ctx, { name: "Survey datum", elevation: m(0) });
    civil.importLandXml(ctx, { landXml: TIN, level, roles: { "Survey Ground": "existing" } });
    const run = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(8), "pvc"),
      system: { id: "survey-sanitary", kind: "sanitary", name: "Sanitary" },
      height: m(3.5), slope: { rise: m(0.02), per: m(1) }, flow: "with_points",
      points: [{ x: m(1), y: m(1) }, { x: m(11), y: m(1) }],
    });
    const pipe = run.segment(1);

    // Revision A: the sewer shot from the upstream manhole. Revision B: drawn from the downstream end,
    // 40 mm lower there and 20 mm north, plus a new water line on its own layer.
    const before = documents.linkCad(ctx, {
      id: "cad-util-rev-a", name: "utility-survey-rev-a.dxf", format: "dxf", cadUnit: "m",
      host: { kind: "level", level },
      vectors: survey([[1, 1, 3.39, 11, 1, 3.19, 0]]),
    });
    const after = documents.linkCad(ctx, {
      id: "cad-util-rev-b", name: "utility-survey-rev-b.dxf", format: "dxf", cadUnit: "m",
      host: { kind: "level", level },
      vectors: survey([[11, 1.02, 3.15, 1, 1, 3.39, 0], [1, 2, 4.0, 11, 2, 3.9, 1]]),
    });

    const review = civil.reviewCadUtilityRevision(ctx, {
      before, after, surface: "gs-survey-ground", unit: "m",
      bindings: [{ segment: pipe, layer: "SAN-1", z: "invert" }],
    });
    const row = review.rows[0];
    if (row?.state !== "read") throw new Error(`The sewer was not reviewed: ${row?.state === "not_read" ? row.message : "missing"}`);
    ctx.report("Survey revision of the sewer", {
      pipe,
      saved: row.saved,
      before: row.before,
      after: row.after,
      revisionInvertShiftMm: row.revisionInvertShiftMm,
      note: review.note,
    });
  },
});
