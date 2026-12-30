/**
 * Add a new surveyed site pipe from a revised CAD utility drawing (left unconnected), then join it
 * to one named open end of an existing site pipe when both ends already meet, face each other, and
 * match in service/system and size. All edits go through the normal script preview and approval.
 * All geometry is synthetic.
 *
 * Run: npm run example -- cad-survey-add-join-pipe
 */
import { building, civil, defineScript, documents, routes, units } from "@permitzip/bim-script";

const m = units.m;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "mep_system", "drawing_underlay"] },
  parameters: {},
  run(ctx) {
    ctx.label("Add a new surveyed water pipe and join it to the existing open end");
    ctx.note({ publicNote: "Place the new surveyed water pipe from layer W-NEW (unconnected), then join its start to the existing water main's open end. Preview it, then apply." });

    const level = building.level(ctx, { name: "Survey datum", elevation: m(0) });
    const existingRun = routes.along(ctx, {
      id: "water-existing",
      level,
      domain: "pipe",
      size: routes.pipe(units.in(8), "pvc"),
      system: { id: "site-water", kind: "civil.water", name: "Site Water" },
      height: m(-1.2),
      points: [{ x: m(0), y: m(0) }, { x: m(10), y: m(0) }],
    });
    const existingPipe = existingRun.segment(1);

    // Linked 3D DXF revision with a new surveyed 8" water main extension on layer W-NEW,
    // meeting the existing pipe's open end at (10 m, 0 m, -1.2 m centerline).
    const survey = documents.linkCad(ctx, {
      id: "cad-water-survey-rev-b",
      name: "water-survey-rev-b.dxf",
      format: "dxf",
      cadUnit: "m",
      host: { kind: "level", level },
      vectors: {
        cadUnit: "m" as const,
        layers: [{ name: "W-NEW", color: "#2563eb" }],
        segments: [],
        segments3d: [[10, 0, -1.2, 22, 0, -1.2, 0] as const],
        bounds: { minX: 10, minY: 0, maxX: 22, maxY: 0, minZ: -1.5, maxZ: -1.0 },
      },
    });

    // Step 2: Add the surveyed pipe copying size, material, service/system and OD from the existing water pipe.
    // Both ends start unconnected; start and end inverts are recorded from the survey.
    const added = civil.addCadSurveyPipe(ctx, {
      id: "water-survey-new-1",
      underlay: survey,
      unit: "m",
      layer: "W-NEW",
      z: "centerline",
      templateSegment: existingPipe,
    });

    // Step 3: Join the new pipe's open start end to the existing water main's open end.
    const joined = civil.joinCadSurveyPipe(ctx, {
      from: { segment: added.segmentId, end: "start" },
      to: { segment: existingPipe, end: "end" },
    });

    ctx.report("Surveyed water pipe added and joined", {
      existingPipe,
      newPipe: added.segmentId,
      addedConnectedInitially: added.connected,
      invertsMm: added.invertsMm,
      outerDiameterMm: added.template.outerDiameterMm,
      planLengthMm: added.planLengthMm,
      joined: {
        from: joined.from,
        to: joined.to,
        gapMm: joined.gapMm,
        angleOffDeg: joined.angleOffDeg,
        connected: joined.connected,
      },
    });
  },
});
