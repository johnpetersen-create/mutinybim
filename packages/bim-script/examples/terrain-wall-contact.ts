/** Run locally with `npm run example -- terrain-wall-contact`. */
import { building, civil, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "civil.terrain_wall_contact", "civil.grading_surface", "civil.feature_line"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "terrain-demo-level", name: "Terrain contact example", elevation: mm(0) });
    const wallId = building.wall(ctx, { id: "terrain-demo-wall", level, thickness: mm(200), height: mm(3000),
      from: { x: mm(100000), y: mm(0) }, to: { x: mm(106000), y: mm(0) } });

    // Three rows at and beyond the wall face. LandXML stores northing, easting, elevation.
    const stations = [0, 500, 2500, 3000, 4500, 6000];
    const rows = [100, 150, 2000];
    const points: string[] = [];
    const faces: string[] = [];
    for (const [i, station] of stations.entries()) {
      const design = 1000 + station / 10;
      const ground = design - (station === 4500 ? 150 : 0);
      for (const [j, y] of rows.entries()) {
        const id = i * rows.length + j + 1;
        points.push(`<P id="${id}">${y} ${100000 + station} ${ground}</P>`);
        if (i === 0 || j === 0) continue;
        // Leave out only the inner 50 mm strip between stations 500 and 2500.
        if (station === 2500 && j === 1) continue;
        const previous = id - rows.length;
        faces.push(`<F>${previous - 1} ${id - 1} ${id}</F><F>${previous - 1} ${id} ${previous}</F>`);
      }
    }
    const landXml = `<LandXML version="1.2"><Units><Metric linearUnit="millimeter"/></Units><Surfaces><Surface name="Facade ground"><Definition surfType="TIN"><Pnts>${points.join("")}</Pnts><Faces>${faces.join("")}</Faces></Definition></Surface></Surfaces></LandXML>`;
    civil.importLandXml(ctx, { landXml, level, roles: { "Facade ground": "proposed" } });
    const terrainId = "gs-facade-ground";

    // Mark each stretch by two plan points along the wall. They stay put if the wall is edited later.
    const along = (station: number) => ({ x: mm(100000 + station), y: mm(0) });
    const gap = civil.terrainWallContact(ctx, { id: "terrain-demo-gap", wallId, wallSide: "left", terrainId,
      from: along(0), to: along(3000) });
    ctx.report("Contact along the first 3 m", civil.terrainWallFindings(ctx, gap, mm(10)));

    const gradeLineId = civil.featureLine(ctx, { id: "terrain-demo-design-line", level,
      name: "Design grade at facade", role: "breakline", vertices: [
        { x: mm(103000), y: mm(100), elevation: mm(1300) },
        { x: mm(106000), y: mm(100), elevation: mm(1600) },
      ] });
    const grade = civil.terrainWallContact(ctx, { id: "terrain-demo-grade", wallId, wallSide: "left", terrainId,
      from: along(3000), to: along(6000), gradeLineId });
    ctx.report("Grade along the last 3 m", civil.terrainWallFindings(ctx, grade, mm(10)));

    if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
      ctx.note({ publicNote: "Checked the terrain at the exterior wall and compared the last 3 m with its design grade." });
    }
    ctx.label("Check terrain contact and design grade along an exterior wall");
  },
});
