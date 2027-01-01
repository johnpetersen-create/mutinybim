/** A small made-up DIGGS file, not checked against a DIGGS schema: one borehole, then a sounding with a shallower depth, the order that catches a reader taking the last depth. */

const EXTENT = (ref: string, from: number, to: number) => `<location><LinearExtent><gml:posList srsName="#${ref}" srsDimension="1">${from}
  ${to}</gml:posList></LinearExtent></location>`;

export const LAYER = (from: number, to: number, words: string, symbol = "", ref = "lsr-1") => `<lithologyObservation><LithologyObservation>${EXTENT(ref, from, to)}
  <primaryLithology><Lithology>${symbol ? `<classificationSymbol codeSpace="USCS">${symbol}</classificationSymbol>` : ""}<lithDescription>${words}</lithDescription></Lithology></primaryLithology></LithologyObservation></lithologyObservation>`;

export const READING = (depth: number, date: string, status: string) => `<postStrikeReading><WaterStrikeReading><status>${status}</status><dateTime>${date}</dateTime>
  <waterLocation><PointLocation><gml:pos srsName="#lsr-1" srsDimension="1">${depth}</gml:pos></PointLocation></waterLocation></WaterStrikeReading></postStrikeReading>`;

export interface DiggsParts {
  readonly position?: string;
  readonly centreLine?: string;
  readonly depth?: string;
  readonly units?: string;
  readonly water?: string;
  readonly inHole?: string;
  readonly layers?: string;
  readonly after?: string;
}

export const LAYERS = `${LAYER(0, 9, "Loose silty sand", "SM")}${LAYER(9, 20, "Stiff clay &amp; silt", "CL")}${LAYER(20, 30.5, "Weathered shale")}`;

/** `uomLabels` say the collar is in US survey feet, while the depths are in international feet. */
export function diggsFile(p: DiggsParts = {}): string {
  const srs = 'srsDimension="3" srsName="urn:diggs:def:crs:DIGGS:0.1:4326_5702" uomLabels="dega dega ftUS" axisLabels="latitude longitude height"';
  return `<?xml version="1.0" encoding="utf-8"?>
<Diggs xmlns="http://diggsml.org/schemas/2.6" xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:glr="http://www.opengis.net/gml/3.3/lr" xmlns:xlink="http://www.w3.org/1999/xlink" gml:id="Made-up">
<samplingFeature><Borehole gml:id="hole-1"><gml:name>X-1</gml:name>
<role><Role><rolePerformed>Logger</rolePerformed><businessAssociate><BusinessAssociate><gml:name>A. Nobody</gml:name></BusinessAssociate></businessAssociate></Role></role>
<referencePoint><PointLocation><gml:pos ${srs}>${p.position ?? "10.5 20.25 700.5"}</gml:pos></PointLocation></referencePoint>
<centerLine><LinearExtent gml:id="cl-1"><gml:posList ${srs}>${p.centreLine ?? "10.5 20.25 700.5 10.5 20.25 670"}</gml:posList></LinearExtent></centerLine>
<linearReferencing><LinearSpatialReferenceSystem gml:id="lsr-1"><glr:linearElement xlink:href="#cl-1"/><glr:lrm><glr:LinearReferencingMethod><glr:name>chainage</glr:name><glr:type>absolute</glr:type><glr:units>${p.units ?? "ft"}</glr:units></glr:LinearReferencingMethod></glr:lrm></LinearSpatialReferenceSystem></linearReferencing>
${p.depth ?? '<totalMeasuredDepth uom="ft">30.50</totalMeasuredDepth>'}
${p.inHole ?? ""}
<waterStrike><WaterStrike>${p.water ?? READING(6, "2026-03-02T00:00:00", "At time of drilling") + READING(7.5, "2026-03-03", "One day after")}</WaterStrike></waterStrike>
</Borehole></samplingFeature>
<samplingFeature><Sounding gml:id="cone-1"><gml:name>C-1</gml:name><totalMeasuredDepth uom="ft">12.25</totalMeasuredDepth></Sounding></samplingFeature>
<samplingActivity><SamplingActivity gml:id="act-1"><samplingFeatureRef xlink:href="#hole-1"/><samplingLocation><LinearExtent srsName="#lsr-1" srsDimension="1"><gml:posList>1.5 3</gml:posList></LinearExtent></samplingLocation><samplerInsertionMethod>driven</samplerInsertionMethod><totalSampleRecoveryLength uom="ft">1.1</totalSampleRecoveryLength></SamplingActivity></samplingActivity>
<sample><Sample gml:id="sample-1"><gml:name>SS-1</gml:name><samplingActivityRef xlink:href="#act-1"/></Sample></sample>
<observation><LithologySystem gml:id="lith-1"><samplingFeatureRef xlink:href="#hole-1"/>${p.layers ?? LAYERS}</LithologySystem></observation>
${p.after ?? ""}
</Diggs>`;
}
