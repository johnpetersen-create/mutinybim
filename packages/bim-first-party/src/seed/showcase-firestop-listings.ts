// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { ratedCrossings, type FirestopLimit, type FirestopListing, type RatedCrossing, type RatedCrossingReport } from "@permitzip/bim-pack-architecture";
import { FIRESTOP_NOTE_KEY, SHOWCASE_RATED_HOSTS } from "./showcase-rated-crossings";
import { showcaseTable } from "./showcase-table";

/** A-1179 (#231): the two crossings with a note on A-1147, compared with limits typed for each note. The limits are made up. */
export const FIRESTOP_LISTING_SHEET = "sheet-a1179";
const PLAN = "view-a1179-plan", CORE = SHOWCASE_RATED_HOSTS[1];
const base = { source: "Made up for this sheet", hostKinds: ["wall"], domains: ["pipe"], insulated: "either" } as const;
export const SHOWCASE_LISTINGS: readonly FirestopListing[] = [
  { ...base, id: "Example note 1", hours: 2, maxSizeMm: 110 },
  { ...base, id: "Example note 2", hours: 1, maxSizeMm: 110 },
];

export function readShowcaseListings(model: ModelState): RatedCrossingReport {
  const got = ratedCrossings(model, { hostIds: SHOWCASE_RATED_HOSTS, evidenceKey: FIRESTOP_NOTE_KEY, listings: SHOWCASE_LISTINGS });
  if ("refused" in got) throw new Error(`Showcase A-1179: ${got.refused}`);
  return got;
}

const LIMITS: Readonly<Record<FirestopLimit, string>> = {
  hours: "too few hours", host_kind: "another kind of wall or floor", host_thickness: "too thin", run_kind: "another kind of run", material: "another material", size: "too large", insulation: "insulation", space: "too little space", way: "doesn't go straight through",
};
function result(c: RatedCrossing): string {
  const l = c.listing;
  if (!l) return "No note, so nothing to compare";
  if (l.match === "outside") return `Outside: ${l.outside.map((x) => LIMITS[x]).join(", ")}`;
  if (l.match === "not_known") return `Not known: ${l.notKnown.map((x) => LIMITS[x]).join(", ")}`;
  return l.match === "within" ? "Inside the limits typed" : "No limits typed for this note";
}

export function showcaseFirestopListings(model: ModelState): readonly Command[] {
  const noted = readShowcaseListings(model).hosts.flatMap((h) => h.crossings.filter((c) => c.listing).map((c) => ({ h, c })));
  return [
    {
      type: "create_view", viewId: PLAN, name: "Rated core wall plan", viewType: "floor_plan", crop: { min: { x: -600, y: 3800 }, max: { x: 11_000, y: 9200 } },
      props: { level: "Level 1", discipline: "plumbing", scale: 96, detailLevel: "medium", hiddenCategories: ["grids", "opening_tags", "part_marks", "run_labels", "electrical_devices", "electrical_equipment", "lighting_fixtures", "air_terminal", "explicit_tags"] },
    },
    { type: "create_sheet", sheetId: FIRESTOP_LISTING_SHEET, number: "A-1179", name: "FIRESTOP NOTES AND LIMITS", discipline: "architecture", group: "Architectural", sortOrder: 1179, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1179-plan", sheetId: FIRESTOP_LISTING_SHEET, viewId: PLAN, center: { x: 98, y: 80 }, scale: 96 },
    showcaseTable(FIRESTOP_LISTING_SHEET, "note-a1179-table", 2.4, 22, 140, 310, "CROSSINGS WITH A NOTE", [
      "Wall | Hours | Run | Note | Compared with the limits typed",
      ...noted.map(({ h, c }) => [h.id === CORE ? "Core wall" : "Gallery wall", h.hours, c.system ?? c.domain, c.evidence ?? "", result(c)].join(" | ")),
    ]),
    {
      type: "create_text_note", itemId: "note-a1179", ownerId: FIRESTOP_LISTING_SHEET, at: { x: 22, y: 185 }, width: 300, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "DOES EACH FIRESTOP NOTE COVER WHAT GOES THROUGH?", bold: true }] },
        { runs: [{ text: "A person types the limits read from each listing: hours, kinds of wall and run, material, size, insulation and space. The read compares the model with them." }] },
        { runs: [{ text: "These limits are made up and stand for no product. A match is with what was typed, never with the listing, and says nothing about the work on site." }] },
        { runs: [{ text: "The table is from when the Showcase was built. Example: rated-crossings." }] },
      ],
    } as Command,
  ];
}
