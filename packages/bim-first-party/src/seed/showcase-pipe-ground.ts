// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ModelState } from "@permitzip/bim-kernel";
import { IMPORT_LANDXML_SURFACES, utilityGroundProfile } from "@permitzip/bim-pack-civil";

const FT = 304.8;
const IN = 25.4;
// Far outside the campus, clear of the other demonstration corners. LandXML is in metres, northing first.
const E0 = 1_460;
const N0 = 300;

export const PIPE_GROUND_SYSTEM = "sys-c303-sanitary";
export const PIPE_GROUND_SHEET = "sheet-c303";
export const PIPE_GROUND_VIEW = "view-c303-pipe-ground";
export const PIPE_GROUND_NOTE = "note-c303-pipe-ground";
export const PIPE_GROUND_SURFACE = "gs-c303-sampled-ground";
export const PIPE_GROUND_RUN = "c303-san";
export const PIPE_GROUND_PIPE = `${PIPE_GROUND_RUN}-s1`;
/** Stations at most 5 ft apart: 13 along the 18 m (59 ft) pipe. */
export const PIPE_GROUND_SPACING_MM = 5 * FT;

// Two patches of ground falling 0.3 m to the east, with no faces between 7 m and 10 m along the pipe.
const LAND_XML = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
<Surface name="C303 Sampled Ground"><Definition surfType="TIN"><Pnts>
<P id="1">${N0 - 1} ${E0 - 1} 0.60</P><P id="2">${N0 + 1} ${E0 - 1} 0.60</P><P id="3">${N0 + 1} ${E0 + 7} 0.47</P><P id="4">${N0 - 1} ${E0 + 7} 0.47</P>
<P id="5">${N0 - 1} ${E0 + 10} 0.42</P><P id="6">${N0 + 1} ${E0 + 10} 0.42</P><P id="7">${N0 + 1} ${E0 + 19} 0.30</P><P id="8">${N0 - 1} ${E0 + 19} 0.30</P>
</Pnts><Faces><F>1 2 3</F><F>1 3 4</F><F>5 6 7</F><F>5 7 8</F></Faces></Definition></Surface></Surfaces></LandXML>`;

const SANITARY = { id: PIPE_GROUND_SYSTEM, kind: "sanitary" as const, name: "Sanitary (C-303 ground profile demo)" };

/**
 * C-303 (#2383): a sloped ground with a strip missing, and an 8" PVC sanitary pipe 5 ft under it, running 18 m east at
 * 1/4 in. per ft. Synthetic, on its own system and surface, far outside the campus and hidden in every other view.
 */
export function showcasePipeGroundModel(): readonly Command[] {
  return [
    commandSchema.parse({ type: IMPORT_LANDXML_SURFACES, landXml: LAND_XML, levelId: "L1", roles: { "C303 Sampled Ground": "existing" } }),
    {
      type: "route_run", idPrefix: PIPE_GROUND_RUN, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 8 * IN, material: "pvc" },
      system: SANITARY, elevationMm: Math.round(-5 * FT), slopeInPerFt: 0.25, flow: "with_points",
      points: [{ x: E0 * 1000, y: N0 * 1000 }, { x: (E0 + 18) * 1000, y: N0 * 1000 }], capEnd: true,
    },
  ];
}

/** What `civil.utilityGroundProfile` returns for the C-303 pipe, read from the model as it stands. */
export function pipeGroundRead(model: ModelState) {
  const out = utilityGroundProfile(model, { surfaceId: PIPE_GROUND_SURFACE, segmentIds: [PIPE_GROUND_PIPE], spacingMm: PIPE_GROUND_SPACING_MM });
  const pipe = out.segments[0];
  if (pipe?.state !== "read") throw new Error(`showcase: C-303 pipe not read: ${pipe?.state === "not_read" ? pipe.message : "missing"}`);
  return { out, pipe };
}

const metres = (mm: number) => (mm / 1000).toFixed(2);

/** The sheet: a profile view drawn only from the read's stations, and a note quoting it. Run after `showcasePipeGroundModel`. */
export function showcasePipeGroundSheet(model: ModelState): readonly Command[] {
  const { out, pipe } = pipeGroundRead(model);
  const groupId = "group-c303-pipe-ground";
  const ids = Object.values(model.elements)
    .filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === PIPE_GROUND_SYSTEM)
    .map((el) => el.id);
  // One ground series per stretch with ground: the line never bridges a station without it.
  const ground: { stationMm: number; elevationMm: number }[][] = [];
  let piece: { stationMm: number; elevationMm: number }[] = [];
  for (const s of pipe.samples) {
    if (s.breakBefore || s.groundMm === null) {
      if (piece.length > 1) ground.push(piece);
      piece = [];
    }
    if (s.groundMm !== null) piece.push({ stationMm: Math.round(s.stationMm), elevationMm: Math.round(s.groundMm) });
  }
  if (piece.length > 1) ground.push(piece);
  const first = pipe.samples[0];
  const last = pipe.samples[pipe.samples.length - 1];
  if (!first || !last) throw new Error("showcase: C-303 read no stations");
  const missingStations = pipe.coverage.missingStationsMm.map((s) => `${metres(s)} m`).join(" and ");
  const covers = pipe.samples.flatMap((s) => (s.coverMm === null ? [] : [s.coverMm]));
  return [
    { type: "create_group", groupId, name: "C-303 Pipe Under Sampled Ground", description: "A sanitary pipe under a terrain with a gap; shown only on C-303.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [...ids, PIPE_GROUND_SURFACE], groupId },
    {
      type: "create_view",
      viewId: PIPE_GROUND_VIEW,
      name: "NPS 8 sanitary under sampled ground",
      viewType: "profile",
      props: {
        discipline: "civil",
        scale: 60,
        profile: {
          horizontalScale: 60,
          verticalScale: 12,
          startStationMm: 0,
          endStationMm: Math.round(pipe.lengthMm),
          minElevationMm: Math.round(-8 * FT),
          maxElevationMm: Math.round(3 * FT),
          stationMajorStepMm: Math.round(10 * FT),
          elevationMajorStepMm: Math.round(1 * FT),
          stationStyle: "us_feet",
          series: ground.map((points, i) => ({ id: `c303-ground-${i + 1}`, label: "GROUND (SAMPLED)", style: "solid" as const, points })),
          runs: [{
            id: "c303-run", label: "NPS 8 PVC", startStationMm: Math.round(first.stationMm), startInvertMm: Math.round(first.invertMm),
            endStationMm: Math.round(last.stationMm), endInvertMm: Math.round(last.invertMm), diameterMm: Math.round(pipe.outerDiameterMm), slopeLabel: "2.08%",
          }],
          bands: [
            { label: "GROUND", values: pipe.samples.map((s) => ({ stationMm: Math.round(s.stationMm), ...(s.groundMm === null ? { text: "NO GROUND" } : { elevationMm: s.groundMm }) })) },
            { label: "CROWN", values: pipe.samples.map((s) => ({ stationMm: Math.round(s.stationMm), elevationMm: s.crownMm })) },
            { label: "INVERT", values: pipe.samples.map((s) => ({ stationMm: Math.round(s.stationMm), elevationMm: s.invertMm })) },
          ],
        },
      },
    },
    { type: "create_sheet", sheetId: PIPE_GROUND_SHEET, number: "C-303", name: "PIPE UNDER SAMPLED GROUND", discipline: "civil", group: "Civil", sortOrder: 56 },
    { type: "place_viewport", viewportId: "vp-c303-pipe-ground", sheetId: PIPE_GROUND_SHEET, viewId: PIPE_GROUND_VIEW, center: { x: 420, y: 330 } },
    {
      type: "create_text_note",
      itemId: PIPE_GROUND_NOTE,
      ownerId: PIPE_GROUND_SHEET,
      at: { x: 45, y: 55 },
      width: 640,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: GROUND ALONG A PIPE, SAMPLED FROM THE TERRAIN (PROFILE BELOW)", bold: true }] },
        { runs: [{ text: `The NPS 8 PVC sanitary pipe falls 2.08% over ${metres(pipe.lengthMm)} m. The source terrain has a gap. civil.utilityGroundProfile read ${pipe.coverage.requested} stations at most ${PIPE_GROUND_SPACING_MM} mm apart. Of these, ${pipe.coverage.known} had ground.` }] },
        { runs: [{ text: `The ground line breaks at the gap. The table shows NO GROUND at ${missingStations} from the start. No other surface fills the gap. Crown and invert come from the pipe's geometry (no inverts recorded), with the pipe table's outside diameter (${pipe.outerDiameterMm.toFixed(1)} mm).` }] },
        { runs: [{ text: `Sampled cover runs from ${metres(Math.min(...covers))} m to ${metres(Math.max(...covers))} m at the stations with ground. Samples are not continuous ground and not a minimum-cover decision; the cover checks decide cover.` }] },
        { runs: [{ text: `The table and profile use the same pipe and ground observations (${out.segments.length} pipe, surface ${out.surfaceId}). The utility-ground-profile script draws the same view.` }] },
      ],
    },
  ];
}
