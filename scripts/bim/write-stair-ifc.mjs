// SPDX-License-Identifier: Apache-2.0
// Writes a synthetic architect's IFC4 file of one half-turn stair, for the
// linked stairs on Showcase sheet G-924.
//
//   node scripts/bim/write-stair-ifc.mjs [out.ifc] [--landing MM]
//
// scripts/bim/stair.ifc has a 1250 mm landing. stair-short-landing.ifc is the
// same stair, same GlobalIds, reissued with a 600 mm landing. It stands 75 m
// west and 60 m north of the origin, clear of the Showcase, so it needs no
// moving once linked. Nothing here comes from a real building.
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const STOREY_MM = 3658;
const RISERS = 11; // each flight
const RISE_MM = STOREY_MM / (2 * RISERS);
const GOING_MM = 280;
const WIDTH_MM = 1200;
const WELL_MM = 200;
const RUN_MM = (RISERS - 1) * GOING_MM;
const AT = [-75000, 60000];

const real = (n) => {
  const text = String(Math.round(n * 1e4) / 1e4);
  return text.includes(".") ? text : `${text}.`;
};

/** The file's text, its landing `landing` mm deep. */
export function stairIfc({ landing = 1250 } = {}) {
  const lines = [];
  let next = 100;
  let rooted = 0;
  const add = (text) => {
    lines.push(`#${next}=${text};`);
    return `#${next++}`;
  };
  const root = () => `'3${String(++rooted).padStart(21, "0")}',#5`;
  const placement = (z) => add(`IFCLOCALPLACEMENT($,${add(`IFCAXIS2PLACEMENT3D(${add(`IFCCARTESIANPOINT((0.,0.,${real(z)}))`)},#11,#12)`)})`);
  /** A box pushed up from a plan rectangle. */
  const solid = (x0, y0, x1, y1, z, height) => {
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => add(`IFCCARTESIANPOINT((${real(AT[0] + x)},${real(AT[1] + y)}))`));
    const profile = add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${add(`IFCPOLYLINE((${[...corners, corners[0]].join(",")}))`)})`);
    const position = add(`IFCAXIS2PLACEMENT3D(${add(`IFCCARTESIANPOINT((0.,0.,${real(z)}))`)},#11,#12)`);
    return add(`IFCEXTRUDEDAREASOLID(${profile},${position},#11,${real(height)})`);
  };
  const shape = (solids) => add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION(#15,'Body','SweptSolid',(${solids.join(",")}))`)}))`);
  /** A pan flight: a plate over each tread and one up each rise. `up`: 1 climbs north from y 0, -1 climbs south from the landing. */
  const flight = (x, up, z0) => {
    const y = (along) => (up > 0 ? along : RUN_MM - along);
    const plate = (a, b, z, height) => solid(x, Math.min(y(a), y(b)), x + WIDTH_MM, Math.max(y(a), y(b)), z, height);
    const plates = [];
    for (let i = 0; i < RISERS; i++) plates.push(plate(i * GOING_MM, i * GOING_MM + 12, z0 + i * RISE_MM, RISE_MM));
    for (let i = 0; i < RISERS - 1; i++) plates.push(plate(i * GOING_MM, (i + 1) * GOING_MM, z0 + (i + 1) * RISE_MM - 50, 50));
    return shape(plates);
  };

  const project = add(`IFCPROJECT(${root()},'Synthetic',$,$,$,$,(#14),#19)`);
  const storeys = [["Level 1", 0], ["Level 2", STOREY_MM]].map(([name, z]) => add(`IFCBUILDINGSTOREY(${root()},'${name}',$,$,${placement(z)},$,$,.ELEMENT.,${real(z)})`));
  add(`IFCRELAGGREGATES(${root()},$,$,${project},(${storeys.join(",")}))`);
  const stair = add(`IFCSTAIR(${root()},'Stair:Concrete Pan',$,$,${placement(0)},$,$,.HALF_TURN_STAIR.)`);
  const stated = `${RISERS},${RISERS - 1},${real(RISE_MM)},${real(GOING_MM)},.STRAIGHT.`;
  const first = add(`IFCSTAIRFLIGHT(${root()},'Stair:Concrete Pan:1',$,$,${placement(0)},${flight(0, 1, 0)},$,${stated})`);
  const second = add(`IFCSTAIRFLIGHT(${root()},'Stair:Concrete Pan:2',$,$,${placement(0)},${flight(WIDTH_MM + WELL_MM, -1, RISERS * RISE_MM)},$,${stated})`);
  const slab = shape([solid(0, RUN_MM, 2 * WIDTH_MM + WELL_MM, RUN_MM + landing, RISERS * RISE_MM - 50, 50)]);
  const rest = add(`IFCSLAB(${root()},'Landing',$,$,${placement(0)},${slab},$,.LANDING.)`);
  add(`IFCRELAGGREGATES(${root()},$,$,${stair},(${first},${second},${rest}))`);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${root()},$,$,(${stair}),${storeys[0]})`);

  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
    "FILE_NAME('stair.ifc','2026-12-24T00:00:00',('Synthetic'),('Synthetic'),'scripts/bim/write-stair-ifc.mjs','none','');",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCPERSON($,'Synthetic',$,$,$,$,$,$);",
    "#2=IFCORGANIZATION($,'Synthetic',$,$,$);",
    "#3=IFCPERSONANDORGANIZATION(#1,#2,$);",
    "#4=IFCAPPLICATION(#2,'1','Synthetic','SYN');",
    "#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);",
    "#10=IFCCARTESIANPOINT((0.,0.,0.));",
    "#11=IFCDIRECTION((0.,0.,1.));",
    "#12=IFCDIRECTION((1.,0.,0.));",
    "#13=IFCAXIS2PLACEMENT3D(#10,#11,#12);",
    "#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);",
    "#15=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#14,$,.MODEL_VIEW.,$);",
    "#18=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
    "#19=IFCUNITASSIGNMENT((#18));",
    ...lines,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--landing");
  const landing = at < 0 ? 1250 : Number(args.splice(at, 2)[1]);
  if (!(landing > 0)) throw new Error("--landing takes the landing's depth in millimetres.");
  writeFileSync(args[0] ?? "stair.ifc", stairIfc({ landing }));
}
