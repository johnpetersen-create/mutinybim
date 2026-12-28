// SPDX-License-Identifier: Apache-2.0
import { SITE_ZONE_FROM_KEY, SITE_ZONE_KEY, SITE_ZONE_TO_KEY, builtinFormTemplate, type Command } from "@permitzip/bim-kernel";

export const SITE_SAFETY_SHOWCASE_SHEET = "sheet-c120-site-safety-zones";
export const SITE_SAFETY_SHOWCASE_VIEW = "view-c120-site-safety-zones";
export const SITE_SAFETY_CRANE_ZONE = "zone-c120-crane-tc1";
export const SITE_SAFETY_ROOMS_ZONE = "zone-c120-energised-rooms";
export const SITE_SAFETY_MUSTER_ZONE = "zone-c120-muster-m1";

const FT = 304.8;
const pt = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });

/**
 * C-120 (#2283): the site safety zones a worker tracking system loads, marked
 * on the model and listed live. Two restricted zones (tower crane TC-1's swing
 * for its stage, and the energised electrical rooms), the topsoil stockpile as
 * a hazard, muster point M-1, and the Level 1 and Level 2 slab outlines as
 * level boundaries. The site-safety-zones example writes the same zones as
 * GeoJSON in the saved survey system.
 */
export function showcaseSiteSafetyZones(firstStoryHeightMm: number): Command[] {
  const kind = "civil.site_safety_zones";
  const SHEET = SITE_SAFETY_SHOWCASE_SHEET;
  const mark = (ids: string[], zone: string, extra: Record<string, string> = {}): Command =>
    ({ type: "set_element_values", elementIds: ids, values: { [SITE_ZONE_KEY]: zone, ...extra } }) as Command;
  // An octagon of 10 ft radius around the crane mast between the two buildings.
  const crane = Array.from({ length: 8 }, (_, i) => {
    const a = (Math.PI / 4) * i + Math.PI / 8;
    return pt(100 + 10 * Math.cos(a), 30 + 10 * Math.sin(a));
  });
  return [
    { type: "create_zone", zoneId: SITE_SAFETY_CRANE_ZONE, name: "Tower crane TC-1 swing", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: crane, topMm: Math.round(60 * FT) } } as Command,
    { type: "create_zone", zoneId: SITE_SAFETY_ROOMS_ZONE, name: "Energised electrical rooms", purpose: "firm:site_logistics", spaceIds: ["sp-101", "sp-210", "sp-212"] } as Command,
    { type: "create_zone", zoneId: SITE_SAFETY_MUSTER_ZONE, name: "Muster point M-1", purpose: "firm:site_logistics", outline: { levelId: "L1", outline: [pt(-40, -32), pt(-30, -32), pt(-30, -22), pt(-40, -22)], topMm: firstStoryHeightMm } } as Command,
    mark([SITE_SAFETY_CRANE_ZONE], "restricted", { [SITE_ZONE_FROM_KEY]: "2027-03-01", [SITE_ZONE_TO_KEY]: "2027-09-30" }),
    mark([SITE_SAFETY_ROOMS_ZONE], "restricted"),
    mark(["esc-stockpile-1"], "hazard"),
    mark([SITE_SAFETY_MUSTER_ZONE], "muster"),
    mark(["slab-l1-main", "slab-l2-main"], "level_boundary"),
    {
      type: "create_view", viewId: SITE_SAFETY_SHOWCASE_VIEW, name: "Site safety zones in site coordinates", viewType: "schedule",
      props: { discipline: "civil", formSchedule: { kind, template: builtinFormTemplate(kind), textSizeMm: 2.2 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "C-120", name: "SITE SAFETY ZONES", discipline: "civil", group: "Civil", sortOrder: 63 },
    {
      type: "create_text_note", itemId: "note-c120-site-safety-zones", ownerId: SHEET, at: { x: 45, y: 40 }, width: 520, textSize: 3,
      paragraphs: [
        { runs: [{ text: "SITE SAFETY ZONES FOR A WORKER TRACKING SYSTEM: RESTRICTED AREAS, HAZARDS, MUSTER POINTS AND LEVEL BOUNDARIES.", bold: true }] },
        { runs: [{ text: "Each row is a zone, space or slab marked in the model, read again every time the sheet prints: its floor range from its levels, its time window, and its centre in the saved survey system. The site-safety-zones example writes the same zones as GeoJSON in that system for the tracking system to load; a model with no saved survey basis is refused, never guessed." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-c120-site-safety-zones", sheetId: SHEET, viewId: SITE_SAFETY_SHOWCASE_VIEW, center: { x: 330, y: 200 }, title: "none" },
  ];
}
