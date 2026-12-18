/**
 * Civil grading plan in the site's vertical datum (NAVD88).
 *
 * The building is modelled the way architects do (Level 1 at project zero),
 * the surveyed ground is imported in project elevations, and the site ties
 * project zero to the datum: `building.setSiteCrs({ verticalDatum: "NAVD88",
 * projectBaseElevation: ft(15) })` makes model z = 0 read 15.00' NAVD88.
 * A benchmark alone only records a monument; it does not move project zero.
 *
 * `civil.setSitePlanGraphics` then turns a civil plan into a grading plan
 * (no raw `set_view_properties`): contours fall on whole NAVD88 feet
 * ("EG 14'", "EG 15'"), the pad prints "FFE 15.00' NAVD88" read from the
 * slab's top (never a canned number), an elevation note names the datum, and
 * `civil.gradingDiagnostics` reports spot grades in NAVD88. The same view
 * switches to project elevations with `elevations: "project"`.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- civil-grading-datum`.
 */
import { defineScript, units, building, documents, civil } from "@permitzip/bim-script";

const ft = units.ft;

/** Survey in project elevations: ground falls 3' across the lot, below the building pad (flat at 0'), so the pad sheds water. */
const EXISTING_LANDXML = `<?xml version="1.0"?>
<LandXML version="1.2">
  <Units><Imperial linearUnit="foot"/></Units>
  <Surfaces>
    <Surface name="Existing Grade">
      <Definition surfType="TIN">
        <Pnts>
          <P id="1">0 0 -0.3</P><P id="2">0 50 -1.8</P><P id="3">0 100 -3.3</P>
          <P id="4">80 0 -0.5</P><P id="5">80 50 -2.0</P><P id="6">80 100 -3.5</P>
        </Pnts>
        <Faces><F>1 2 5</F><F>1 5 4</F><F>2 3 6</F><F>2 6 5</F></Faces>
      </Definition>
    </Surface>
  </Surfaces>
</LandXML>`;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "view"] },
  parameters: {},
  notes: { publicNote: "Ties project zero to 15.00' NAVD88 and lays out a grading plan whose contours, spot grades and FFE print in NAVD88." },
  run(ctx) {
    ctx.label("Grading plan in the NAVD88 vertical datum (C-102)");

    // 1. Level 1 is project zero; the slab on grade's top is the finished floor.
    const level1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const floor = building.floor(ctx, {
      level: level1,
      points: [{ x: ft(25), y: ft(20) }, { x: ft(65), y: ft(20) }, { x: ft(65), y: ft(60) }, { x: ft(25), y: ft(60) }],
      thickness: units.in(5),
    });

    // 2. Site CRS and the vertical tie: model z = 0 reads 15.00' NAVD88.
    building.setSiteCrs(ctx, {
      crsCode: "EPSG:2283",
      crsLabel: "NAD83 / State Plane North (ftUS)",
      horizontalDatum: "NAD83",
      verticalDatum: "NAVD88",
      linearUnit: "ftUS",
      benchmarks: [{ id: "bm-1", name: "BM-1", elevation: ft(14.62), description: "Synthetic site benchmark (NAVD88)" }],
      projectBaseElevation: ft(15),
    });

    // 3. Existing ground, the FFE pad line and the proposed surface, all in project elevations.
    civil.importLandXml(ctx, { landXml: EXISTING_LANDXML, level: level1 });
    const pad = civil.featureLine(ctx, {
      name: "Building Pad",
      role: "building_pad",
      closed: true,
      level: level1,
      vertices: [
        { x: ft(25), y: ft(20), elevation: ft(0), label: "FFE" },
        { x: ft(65), y: ft(20), elevation: ft(0), label: "FFE" },
        { x: ft(65), y: ft(60), elevation: ft(0), label: "FFE" },
        { x: ft(25), y: ft(60), elevation: ft(0), label: "FFE" },
      ],
    });
    civil.buildGradingSurface(ctx, { name: "Proposed Grade", role: "proposed", level: level1, featureLineIds: [pad], compositeBaseSurfaceId: "gs-existing-grade" });

    // 4. The grading plan: civil graphics on a civil plan, elevations in the datum.
    const plan = documents.planView(ctx, { level: level1, name: "Grading Plan (NAVD88)", scale: 120, discipline: "civil" });
    civil.setSitePlanGraphics(ctx, plan, { mode: "grading", finishedFloorSlabId: floor, maskBuildingInterior: true, showLegend: true, elevations: "datum" });
    const sheet = documents.sheet(ctx, { number: "C-102", name: "Grading Plan (NAVD88)", discipline: "civil", group: "Civil" });
    documents.place(ctx, sheet, plan, { x: units.mm(260), y: units.mm(220) });

    // 5. Read back what the plan prints.
    ctx.report("Vertical datum", { crs: building.siteCrs(ctx), grading: civil.gradingDiagnostics(ctx, { elevations: "datum" }) });
  },
});
