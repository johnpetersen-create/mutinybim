/**
 * Ground above a sanitary pipe, read from the terrain: a sloped TIN with a 2 m strip
 * missing, one 8" PVC pipe under it, and the ground, crown and invert at 1 m stations.
 * The stations then draw a profile view: the ground line breaks where the surface has
 * no face, and the data band prints "NO GROUND" there. All geometry is synthetic.
 *
 * Run: npm run example -- utility-ground-profile
 */
import { building, civil, defineScript, documents, routes, units } from "@permitzip/bim-script";

const m = units.m;
// LandXML points are northing, easting, elevation. Two patches, east 0-4 m and 6-10 m: no faces in between.
const TIN = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
  <Surface name="Sample Ground"><Definition surfType="TIN"><Pnts>
    <P id="1">0 0 5.0</P><P id="2">2 0 5.0</P><P id="3">2 4 5.4</P><P id="4">0 4 5.4</P>
    <P id="5">0 6 5.6</P><P id="6">2 6 5.6</P><P id="7">2 10 6.0</P><P id="8">0 10 6.0</P>
  </Pnts><Faces><F>1 2 3</F><F>1 3 4</F><F>5 6 7</F><F>5 7 8</F></Faces></Definition></Surface>
</Surfaces></LandXML>`;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "civil.grading_surface"] },
  parameters: {},
  run(ctx) {
    ctx.label("Ground along a sanitary pipe");
    ctx.note({ publicNote: "Build a sample terrain with a gap and a sanitary pipe under it, then draw the pipe's profile from ground sampled at stations." });
    const level = building.level(ctx, { name: "Profile datum", elevation: m(0) });
    civil.importLandXml(ctx, { landXml: TIN, level, roles: { "Sample Ground": "existing" } });
    const run = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(8), "pvc"),
      system: { id: "sample-sanitary", kind: "sanitary", name: "Sample sanitary" },
      height: m(3.5), slope: { rise: m(0.02), per: m(1) }, flow: "with_points",
      points: [{ x: m(0.5), y: m(1) }, { x: m(9.5), y: m(1) }],
    });
    const pipeId = run.segment(1);

    const read = civil.utilityGroundProfile(ctx, { surface: "gs-sample-ground", segments: [pipeId], spacing: m(1) });
    const pipe = read.segments[0];
    if (pipe?.state !== "read") throw new Error(`The pipe was not read: ${pipe?.state === "not_read" ? pipe.message : "missing"}`);

    // One ground series per stretch with ground: a gap starts a new piece, so the line never bridges it.
    const pieces: { station: number; elevation: number }[][] = [];
    let current: { station: number; elevation: number }[] = [];
    for (const s of pipe.samples) {
      if (s.breakBefore || s.groundMm === null) {
        if (current.length > 1) pieces.push(current);
        current = [];
      }
      if (s.groundMm !== null) current.push({ station: s.stationMm, elevation: s.groundMm });
    }
    if (current.length > 1) pieces.push(current);
    const first = pipe.samples[0];
    const last = pipe.samples[pipe.samples.length - 1];
    if (!first || !last) throw new Error("No stations.");

    const view = documents.profileView(ctx, {
      name: "Sample sanitary under the ground",
      horizontalScale: 50, verticalScale: 10,
      startStation: units.mm(0), endStation: units.mm(pipe.lengthMm),
      minElevation: m(3), maxElevation: m(6.5),
      stationMajorStep: m(1), elevationMajorStep: m(0.5), stationStyle: "metric",
      series: pieces.map((points, i) => ({
        id: `ground-${i + 1}`, label: "GROUND (SAMPLED)",
        points: points.map((p) => ({ station: units.mm(p.station), elevation: units.mm(p.elevation) })),
      })),
      runs: [{
        id: "sample-sanitary-run", label: "NPS 8 PVC",
        startStation: units.mm(first.stationMm), startInvert: units.mm(first.invertMm),
        endStation: units.mm(last.stationMm), endInvert: units.mm(last.invertMm),
        diameter: units.mm(pipe.outerDiameterMm), slopeLabel: "2.00%",
      }],
      bands: [{
        label: "GROUND",
        values: pipe.samples.map((s) => ({ station: units.mm(s.stationMm), ...(s.groundMm === null ? { text: "NO GROUND" } : { elevation: units.mm(s.groundMm) }) })),
      }],
    });

    ctx.report("Ground along the pipe", {
      view,
      pipe: pipeId,
      invertBasis: pipe.invertBasis,
      coverage: pipe.coverage,
      groundPieces: pieces.length,
      note: read.note,
    });
  },
});
