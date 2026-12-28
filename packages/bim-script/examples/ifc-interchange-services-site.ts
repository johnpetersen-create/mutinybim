/**
 * Synthetic IFC4 service and civil witnesses, not a design or sizing example.
 * The native commands author each route, site datum and TIN from explicit inputs.
 */
import { building, civil, defineScript, documents, routes, units } from "@permitzip/bim-script";

const { mm } = units;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const landXml = `<?xml version="1.0"?>
<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
<Surface name="Synthetic sloping site" desc="Existing grade"><Definition surfType="TIN">
<Pnts><P id="1">10 10 1.0</P><P id="2">10 16 1.3</P><P id="3">15 16 1.6</P><P id="4">15 10 1.2</P></Pnts>
<Faces><F>1 2 3</F><F>1 3 4</F></Faces>
</Definition></Surface></Surfaces></LandXML>`;

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["site"] },
  run(ctx) {
    ctx.note({ publicNote: "Authored exact synthetic service routes, a local survey frame, and two terrain triangles for independent IFC4 readback." });
    const deck = building.level(ctx, { id: "b08-deck", name: "Synthetic services deck", elevation: mm(3200) });
    const grade = building.level(ctx, { id: "b08-grade", name: "Synthetic survey level", elevation: mm(0) });
    ctx.edit({ type: "set_true_north", angleDeg: 90 });
    ctx.edit({ type: "set_project_origin", mode: "move_point", position: { x: 2000, y: 1000, z: 500 } });
    ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { northSouth: 456000, eastWest: 123000, elevation: 7000 } });
    building.setSiteCrs(ctx, { crsCode: "LOCAL:SYNTHETIC", crsLabel: "Synthetic survey grid", horizontalDatum: "Synthetic horizontal datum", verticalDatum: "Synthetic vertical datum", linearUnit: "m", gridScaleFactor: 1 });
    civil.importLandXml(ctx, { landXml, level: grade });

    routes.along(ctx, {
      id: "b08-offset", level: deck, domain: "duct", height: mm(1000), size: routes.rect(mm(200), mm(100)),
      system: { id: "b08-air", name: "Witness supply air", kind: "supply_air" },
      riseStyle: "45", points: [at(0, 0), { ...at(2400, 0), height: mm(1600) }, at(6000, 0)],
    });
    routes.along(ctx, {
      id: "b08-copper", level: deck, domain: "pipe", height: mm(800), size: routes.pipe(mm(25.4), "copper"),
      system: { id: "b08-water", name: "Witness heating water", kind: "heating_water_supply" },
      points: [at(0, 2500), at(2000, 2500), at(2000, 4500)],
    });
    routes.along(ctx, {
      id: "b08-storm", level: grade, domain: "pipe", height: mm(-1000), size: routes.pipe(mm(101.6), "pvc"),
      system: { id: "b08-storm-network", name: "Witness site stormwater", kind: "civil.storm" },
      points: [at(10000, 12000), at(14000, 12000)],
    });
    documents.exportModel(ctx, { format: "ifc", schema: "IFC4", fileName: "services-site.ifc" });
  },
});
