// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ModelState } from "@permitzip/bim-kernel";
import { bucketHaulSummary, decodeGradingRecord, IMPORT_LANDXML_SURFACES, readSavedBucketCuts, storedTinGeometry } from "@permitzip/bim-pack-civil";
import { convert } from "@permitzip/bim-units";

// C-109 is its own test pad, south of C-107's ramps. The pad is 12 m by 9 m
// and falls 0.3 m to the south. LandXML is N,E,Z.
const pad = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units>
<Surfaces><Surface name="C109 Pad"><Definition surfType="TIN"><Pnts>
<P id="1">360 600 0.3</P><P id="2">360 612 0.3</P><P id="3">369 612 0.6</P><P id="4">369 600 0.6</P>
</Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>`;
const surfaceId = "gs-c109-pad";
const FT = 304.8;
// Synthetic site figures for the study, not a soil report or a truck's rating.
const haul = { swellLow: 1.2, swellHigh: 1.35, bankKgPerM3: 1780, payloadKg: 10000, bodyM3: 7.6 };

export function showcaseBucketGround(): readonly Command[] {
  return [commandSchema.parse({ type: IMPORT_LANDXML_SURFACES, landXml: pad, levelId: "L1", roles: { "C109 Pad": "proposed" } })];
}

/** Six bites of 6 ft by 9 ft by 4.5 ft, each 3 cubic yards: four side by side, then two more passes over the middle. */
export function showcaseBucketCuts(m: ModelState): readonly Command[] {
  const bite = (label: string, column: number) => commandSchema.parse({
    type: "civil.bucket_cut", surfaceId, expectedVersion: m.elements[surfaceId]?.version ?? 0, label,
    eastMm: 606000 + column * 6 * FT, northMm: 364500, widthMm: 6 * FT, lengthMm: 9 * FT, depthMm: 4.5 * FT, haul,
  });
  return [...[-1.5, -0.5, 0.5, 1.5].map((column) => bite("First pass", column)), ...[-0.5, 0.5].map((column) => bite("Second pass", column))];
}

export function showcaseBucketCutSheet(m: ModelState, original: ModelState): readonly Command[] {
  const replay = readSavedBucketCuts(m, original.elements[surfaceId]);
  if ("refused" in replay) throw new Error(`C-109: ${replay.refused}`);
  const live = decodeGradingRecord(m.elements[surfaceId] ?? {});
  if (!live.ok) throw new Error(live.reason);
  const stored = storedTinGeometry(live.surface);
  if (replay.linearUnit !== stored.linearUnit || JSON.stringify(replay.points) !== JSON.stringify(stored.points) ||
      JSON.stringify(replay.faces) !== JSON.stringify(stored.faces)) throw new Error("C-109 replay differs from the excavated pad.");
  const groupId = "group-c109", viewId = "view-c109", sheetId = "sheet-c109";
  const note = (id: string, y: number, text: string, title = false): Command => ({
    type: "create_text_note", itemId: "c109-" + id, ownerId: sheetId, at: { x: 45, y }, width: 700,
    textSize: title ? 6 : 4, paragraphs: [{ runs: [{ text, bold: title }] }],
  });
  const totals = (bucketHaulSummary(m.elements[surfaceId] ?? {}) ?? []).map((g) => {
    const loads = g.loadsLow === g.loadsHigh ? g.loadsLow : `${g.loadsLow} to ${g.loadsHigh}`;
    return `${g.label}   /   ${g.bites} bites, ${convert(g.bankM3, "m3", "yd3").toFixed(1)} yd³ in place, ${loads} truck ${loads === 1 ? "load" : "loads"}   /   ${g.bankM3.toFixed(2)} m³ in place`;
  });
  return [
    { type: "create_group", groupId, name: "C-109 Bucket cut study", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [surfaceId], groupId },
    { type: "create_view", viewId, name: "Pad after six bucket bites", viewType: "floor_plan",
      crop: { min: { x: 599000, y: 359000 }, max: { x: 613000, y: 370000 } },
      props: {
        discipline: "civil", level: "Level 1", scale: 25, groupDisplay: { [groupId]: "show" },
        civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false },
      },
    },
    { type: "create_sheet", sheetId, number: "C-109", name: "BUCKET CUTS & HAUL", discipline: "civil", group: "Civil", sortOrder: 59 },
    { type: "place_viewport", viewportId: "vp-c109", sheetId, viewId, center: { x: 385, y: 275 }, scale: 25, title: "none" },
    note("title", 42, "Six bucket bites   /   Haul at creation", true),
    ...totals.map((text, i) => note(`haul-${i + 1}`, 62 + 14 * i, text)),
    note("replay", 475, `Rebuilt from six saved cuts   /   All ${replay.points.length} points and ${replay.faces.length} triangles match the excavated pad.`),
    note("method", 534, "Each bite is cut into the terrain surface, so the contours above are the ground that is left, drawn with softened corners. It tapers to its full depth at the centre and holds width x length x depth / 3."),
    note("scope", 554, "Synthetic ground, soil and truck figures. A quantity study only: no soil strength, trench or machine check. A bite over a pipe is refused."),
  ];
}
