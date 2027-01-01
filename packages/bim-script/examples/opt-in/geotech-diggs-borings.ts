// SPDX-License-Identifier: Apache-2.0
// Run on a model that pins @permitzip/bim-pack-geotech (MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-geotech).
// Reads a made-up DIGGS file with two boreholes. One gives its collar in no datum, so the script states it.
import { civil, defineScript, units } from "@permitzip/bim-script";

/** A synthetic borehole, down to `bottom` feet. Paste a real file's text in place of `DIGGS`. */
const hole = (id: string, crs: string, x: number, bottom: number) => `
<samplingFeature><Borehole gml:id="${id}"><gml:name>${id}</gml:name>
<referencePoint><PointLocation><gml:pos srsName="${crs}">${x} 80 12</gml:pos></PointLocation></referencePoint>
<centerLine><LinearExtent gml:id="${id}-line"><gml:posList srsName="${crs}">${x} 80 12 ${x} 80 ${12 - bottom}</gml:posList></LinearExtent></centerLine>
<linearReferencing><LinearSpatialReferenceSystem gml:id="${id}-depths"><glr:linearElement xlink:href="#${id}-line"/><glr:lrm><glr:LinearReferencingMethod><glr:type>absolute</glr:type><glr:units>ft</glr:units></glr:LinearReferencingMethod></glr:lrm></LinearSpatialReferenceSystem></linearReferencing>
<totalMeasuredDepth uom="ft">${bottom}</totalMeasuredDepth></Borehole></samplingFeature>
<observation><LithologySystem gml:id="${id}-soil"><samplingFeatureRef xlink:href="#${id}"/>${[[0, 6, "Loose silty sand"], [6, bottom, "Stiff clay"]].map(([from, to, words]) => `
<lithologyObservation><LithologyObservation><location><LinearExtent><gml:posList srsName="#${id}-depths">${from} ${to}</gml:posList></LinearExtent></location><primaryLithology><Lithology><lithDescription>${words}</lithDescription></Lithology></primaryLithology></LithologyObservation></lithologyObservation>`).join("")}
</LithologySystem></observation>`;
const DIGGS = `<Diggs xmlns="http://diggsml.org/schemas/2.6" xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:glr="http://www.opengis.net/gml/3.3/lr" xmlns:xlink="http://www.w3.org/1999/xlink">
${hole("D-1", "urn:diggs:def:crs:DIGGS:0.1:26917_8228", 120, 20)}${hole("D-2", "site grid", 160, 25)}
</Diggs>`;

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0];
    if (!level) throw new Error("This example needs a level.");
    ctx.note({ publicNote: "Read two borings from a DIGGS file and place them." });
    const file = civil.readDiggs(ctx, { diggs: DIGGS, fileName: "made-up.xml", holes: { "D-2": { collar: { elevation: 12, unit: "ft", datum: "NAVD88" } } } });
    // The file's coordinates aren't converted, so each hole's place in the model is given here.
    const places = new Map([["D-1", { x: units.m(6), y: units.m(-220) }], ["D-2", { x: units.m(18), y: units.m(-220) }]]);
    for (const { id, log } of file.borings) {
      const at = places.get(id);
      if (log && at) civil.soilBoring(ctx, { level: level.name, at, log });
    }
    ctx.report("Borings in the file", file.borings.map((b) => ({ name: b.name, placed: b.log !== null && places.has(b.id), problems: b.problems })));
    ctx.report("Notes", file.notes.slice(0, 40));
    ctx.report("Not read", file.notRead.slice(0, 40).map((n) => ({ element: n.element, line: n.lines[0], times: n.lines.length })));
  },
});
