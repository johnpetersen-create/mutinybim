// SPDX-License-Identifier: Apache-2.0
import { SITE_ZONE_KEY, SITE_ZONE_STAGE_KEY, builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const SITE_SAFETY_SERIES_SHEET = "sheet-c129-site-safety-series";
export const SITE_SAFETY_SERIES_VIEW = "view-c129-site-safety-series";
export const SITE_SAFETY_EXCAVATION_ZONE = "zone-c129-excavation-e1";
/** The E&SC clearing and grading stage the excavation zone follows. */
export const SITE_SAFETY_EXCAVATION_STAGE = "esc-stage-1";

const FT = 304.8;
const pt = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });

/**
 * C-129 (#2283): the C-120 site safety zones period by period over the 4D
 * schedule. Excavation E-1 follows E&SC Stage 1, so it is in force only while
 * that stage is planned on site and moves when the stage's dates move; the
 * crane swing keeps its own window. Each row is a stretch of days with the
 * same zones and stages, and names what starts and ends. The
 * site-safety-zone-series example writes the zone file for one period.
 */
export function showcaseSiteSafetySeries(firstStoryHeightMm: number): Command[] {
  const kind = "civil.site_safety_zone_series";
  const SHEET = SITE_SAFETY_SERIES_SHEET;
  return [
    {
      type: "create_zone", zoneId: SITE_SAFETY_EXCAVATION_ZONE, name: "Excavation E-1 edge", purpose: "firm:site_logistics",
      outline: { levelId: "L1", outline: [pt(-28, -10), pt(-12, -10), pt(-12, 6), pt(-28, 6)], topMm: firstStoryHeightMm },
    } as Command,
    { type: "set_element_values", elementIds: [SITE_SAFETY_EXCAVATION_ZONE], values: { [SITE_ZONE_KEY]: "restricted", [SITE_ZONE_STAGE_KEY]: SITE_SAFETY_EXCAVATION_STAGE } } as Command,
    {
      type: "create_view", viewId: SITE_SAFETY_SERIES_VIEW, name: "Site safety zones by period of the 4D schedule", viewType: "schedule",
      props: { discipline: "civil", formSchedule: { kind, template: builtinFormTemplate(kind), textSizeMm: 2.2 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "C-129", name: "SITE SAFETY ZONES BY STAGE", discipline: "civil", group: "Civil", sortOrder: 64 },
    {
      type: "create_text_note", itemId: "note-c129-site-safety-series", ownerId: SHEET, at: { x: 45, y: 40 }, width: 520, textSize: 3,
      paragraphs: [
        { runs: [{ text: "SITE SAFETY ZONES PERIOD BY PERIOD OVER THE 4D SCHEDULE: WHICH ZONE FILE A TRACKING SYSTEM HOLDS ON A GIVEN DAY.", bold: true }] },
        { runs: [{ text: "Each row is a stretch of days with the same zones in force and the same construction stages planned on site, and names the zones that start and end. Excavation E-1 follows E&SC Stage 1: move the stage's planned dates and the zone moves with them. Planned dates only, never what was built. The site-safety-zone-series example writes the zone file for one period in the saved survey system." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-c129-site-safety-series", sheetId: SHEET, viewId: SITE_SAFETY_SERIES_VIEW, center: { x: 330, y: 200 }, title: "none" },
  ];
}
