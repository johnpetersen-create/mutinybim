// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { BUILD_GRADING_SURFACE } from "@permitzip/bim-pack-civil";
import { FOUNDATION_DEPTH_CATEGORY, FOUNDATION_DEPTH_CLASS, FOUNDATION_DEPTH_SHEET_ID, foundationDepthValues, FRAMING_KEYS, WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, type FoundationDepthInput } from "@permitzip/bim-pack-structural";

type ConcreteAnchorDesignInput = NonNullable<NonNullable<NonNullable<FoundationDepthInput["holdDowns"]>[number]["anchor"]>["design"]>;
import { foundationMarkTags, FOUNDATION_LAYOUT_GROUP, FOUNDATION_LAYOUT_IDS } from "./showcase-foundation-layout";

/**
 * S-630: how deep S-629's footings bear below sloping ground, against a stated
 * frost depth and the IRC 2021 least depth, and the sill bolts of its north and
 * west walls with their strength (structural.foundationDepth). The ground is two
 * surfaces, the undisturbed one falling east through level finished grade, with
 * a bank to the south; the lower counts.
 *
 * Two hold-downs stand in the north wall, each followed link by link down to
 * the footing. The adhesive anchor of the second fails on purpose. A second
 * review asks what a deeper frost depth would take: insulation by R403.3.
 *
 * It adds the ground, two framing sets and the reviews to S-629's house. Every
 * depth, load and strength is synthetic.
 */
const IN = 25.4;
const FT = 304.8;
const X0 = 970_000;
const Y0 = 820_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
const SYN = "Synthetic Showcase value; illustrative only";
const F = FOUNDATION_LAYOUT_IDS;

export const FOUNDATION_DEPTH_SHEET_ID_S618 = "sheet-s618-frost";
export const FOUNDATION_DEPTH_GROUP = "group-s618-frost";
export const FOUNDATION_DEPTH_IDS = {
  review: "s618-depth", insulated: "s618-insulated", undisturbed: "s618-undisturbed", finished: "s618-finished", framing: ["s618-framing-north", "s618-framing-west"], walls: ["s617-w-north", "s617-w-west"],
  plan: "view-s618-plan", section: "view-s618-section",
} as const;
const ids = FOUNDATION_DEPTH_IDS;

export function showcaseFoundationDepth(): readonly Command[] {
  const component = (elementId: string, category: string, classId: string, x: number, y: number, values: Record<string, string | number>): Command =>
    ({ type: "create_element", elementId, levelId: "L1", kind: "component", category, classId, placement: { kind: "point", position: at(x, y), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values } as Command);
  const ground = (id: string, name: string, role: string, west: number, east: number): Command => {
    // An add-on's command: it has a type like any other, and Civil checks the rest when it runs.
    const command: { readonly type: string } & Readonly<Record<string, unknown>> = {
      type: BUILD_GRADING_SURFACE, id, name, role, levelId: "L1", featureLineIds: [], // left out, it takes in the campus grading too
      // Falls evenly from west to east under the house, and 3 ft at 1 in 2 past y = -30 ft.
      spotPoints: ([[-55, west], [-8, west], [52, east], [95, east]] as const).flatMap(([x, z]) => ([[-60, z - 36], [-36, z - 36], [-30, z], [80, z]] as const).map(([y, h]) => ({ xMm: at(x, y).x, yMm: at(x, y).y, elevationMm: h * IN }))),
    };
    return command as Command;
  };
  const steel = { fcPsi: 3000, fyPsi: 36_000, fuPsi: 58_000, ductile: true };
  const holdDown = (id: string, end: "start" | "end", tensionLb: number, embedIn: number, design: ConcreteAnchorDesignInput): NonNullable<FoundationDepthInput["holdDowns"]>[number] => ({
    id, wall: ids.walls[0], end, offsetIn: 6,
    strength: { tensionLb, alongLb: 0, acrossLb: 0, sustainedLb: 0, combination: "0.9D + 1.0W", source: SYN }, service: { tensionLb: tensionLb * 0.6, compressionLb: 3000, combination: "0.6D + 0.6W", source: SYN },
    device: { product: "Synthetic strap", capacityLb: 2400, level: "service", source: SYN },
    post: { size: "(2) 2x6", capacityLb: 2300, level: "service", source: SYN, alongIn: 3, acrossIn: 5.5, fcPerpPsi: 625, plateSource: SYN },
    anchor: { diameterIn: 0.625, embedIn, design }, footing: { capacityLb: 2600, level: "service", source: SYN },
  });
  const encoded = foundationDepthValues({
    frost: { depthIn: 12, status: "confirmed", source: SYN }, jurisdiction: "Synthetic County", geotechnical: SYN, grade: { surfaces: [ids.undisturbed, ids.finished] },
    footings: F.footings.map((id) => id === "s617-f-middle" || id === "s617-f-inner" ? { id, place: "interior" as const, exception: { kind: "heated_space" as const, source: "Synthetic: the space stays heated" } } : { id, place: "exterior" as const }),
    slopeStability: { conclusion: "Synthetic: the bank is stable as graded", source: SYN },
    drainage: { to: "street_gutter", at: { xIn: (X0 + 18 * FT) / IN, yIn: (Y0 - 40 * FT) / IN }, surface: ids.finished, source: SYN, foundationTopIn: 0 },
    holdDowns: [
      holdDown("HD1", "start", 2000, 14, { ...steel, kind: "headed", headAreaIn2: 0.671 }),
      // Fails on purpose: 6 in of adhesive in a thin stem wall can't hold it.
      holdDown("HD2", "end", 3000, 6, {
        ...steel, kind: "adhesive", aggregateIn: 0.75, installation: { concreteAgeDays: 28, direction: "down", source: SYN },
        report: { name: "Synthetic adhesive", number: "SYN-0000", standard: "ACI 355.4", expires: "2028-01-31", checkedOn: "2026-12-26", category: "1", seismic: false, cracked: true, kCracked: 17, kUncracked: 24, criticalEdgeIn: 12, bond: { crackedPsi: 500, uncrackedPsi: 1000, conditions: "Synthetic: dry hole, 110 F" }, least: { spacingIn: 3, edgeIn: 2.5, thicknessIn: 8 } },
      }),
    ],
    anchors: {
      rule: "irc", diameterIn: 0.5, embedIn: 7, walls: [...ids.walls], stockFt: 16, washer: { widthIn: 3, lengthIn: 3, thicknessIn: 0.229, holeIn: 0.5625 },
      seismic: { category: "B", townhouse: false, stories: 1, source: SYN },
      design: { fcPsi: 3000, kind: "headed", fyPsi: 36_000, fuPsi: 58_000, ductile: true, headAreaIn2: 0.291, plate: { specificGravity: 0.5, fcPerpPsi: 625, source: SYN, cd: 1.6 } },
      loads: [{ walls: [...ids.walls], strength: { alongPlf: 250, acrossPlf: 60, combination: "1.2D + 1.0W + L", source: SYN }, service: { alongPlf: 150, acrossPlf: 36, combination: "D + 0.6W", source: SYN } }],
    },
  });
  // A what-if: the north strip alone, under a frost depth it doesn't reach.
  const north = "s617-f-north";
  const insulated = foundationDepthValues({
    frost: { depthIn: 36, status: "confirmed", source: SYN }, jurisdiction: "Synthetic County, if colder", geotechnical: SYN, grade: { surfaces: [ids.undisturbed, ids.finished] },
    footings: [{ id: north, place: "exterior", exception: { kind: "insulated_shallow", source: SYN } }], leftOut: F.footings.filter((id) => id !== north).map((id) => ({ id, reason: "In the review above" })),
    insulation: {
      design: "irc", airFreezingIndex: { value: 1500, source: SYN }, heated: { monthlyMeanF: 68, source: SYN }, unheatedSpaces: { any: false, source: "Synthetic: the porch stands on its own" },
      required: { verticalR: 5, wallR: 0, cornerR: 3, aIn: 0, bIn: 20, cIn: 30, depthIn: 14, source: SYN }, provided: { verticalR: 6, wallR: 0, cornerR: 4, aIn: 0, bIn: 24, cIn: 36, material: "XPS", standard: "ASTM C578 Type IV", longTermR: true, source: SYN },
      cover: { belowGradeIn: 12 }, drainage: { gradeFallsAway: true, groupISoil: true, source: SYN }, termites: { veryHeavy: false, source: SYN },
    },
  });
  const review = (id: string, e: ReturnType<typeof foundationDepthValues>, x: number) => {
    if ("refused" in e) throw new Error(`S-630: ${e.refused}`);
    return component(id, FOUNDATION_DEPTH_CATEGORY, FOUNDATION_DEPTH_CLASS, x, 8, Object.fromEntries(Object.entries(e.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]]))));
  };
  return [
    ground(ids.undisturbed, "S-630 undisturbed ground", "existing", 0, -12), ground(ids.finished, "S-630 finished ground", "proposed", -6, -6),
    ...ids.walls.map((wall, i) => component(ids.framing[i] ?? "", WALL_FRAMING_CATEGORY, WALL_FRAMING_CLASS, i === 0 ? 18 : 0, i === 0 ? 24 : 12, {
      [FRAMING_KEYS.wall]: wall, [FRAMING_KEYS.studSize]: "2x6", [FRAMING_KEYS.studSpacing]: 16 * IN, [FRAMING_KEYS.topPlates]: 2, [FRAMING_KEYS.bearing]: "bearing", [FRAMING_KEYS.headerSize]: "2-2x10", [FRAMING_KEYS.jacksPerSide]: 1,
    })),
    review(ids.review, encoded, 18), review(ids.insulated, insulated, 22),
  ];
}

export function showcaseFoundationDepthSheet(): readonly Command[] {
  const show = { groupDisplay: { [FOUNDATION_LAYOUT_GROUP]: "show" as const, [FOUNDATION_DEPTH_GROUP]: "show" as const } };
  const sheetId = FOUNDATION_DEPTH_SHEET_ID_S618;
  const above = [...F.walls, F.partition, ...F.posts, ...ids.framing];
  return [
    { type: "create_group", groupId: FOUNDATION_DEPTH_GROUP, name: "S-630 Foundation Depth", description: "The ground, sill bolts and depth review of S-629's synthetic house; shown only on S-630.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: FOUNDATION_DEPTH_GROUP, ids: [ids.undisturbed, ids.finished, ...ids.framing, ids.review, ids.insulated] },
    { type: "create_view", viewId: ids.plan, name: "Foundation Depth and Sill Bolts", viewType: "floor_plan", crop: { min: at(-12, -13), max: at(49, 35) }, props: { ...show, hiddenElementIds: [...above, ids.undisturbed, ids.finished, ids.insulated], discipline: "structure", level: "Level 1", scale: 48, detailLevel: "medium" } } as Command,
    ...foundationMarkTags(ids.plan, "tag-s618"),
    {
      type: "create_view", viewId: ids.section, name: "Across the Footings", viewType: "section", crop: { min: { x: 0, y: -4 * FT }, max: { x: 54 * FT, y: 1 * FT } },
      props: { ...show, hiddenElementIds: [...above, ids.undisturbed, ids.finished, ids.insulated], discipline: "structure", scale: 48, section: { start: at(-6, 6), end: at(48, 6), depthMm: 8 * FT, direction: 1, referencingViewId: ids.plan, showInDisciplines: ["structure"] } },
    } as Command,
    { type: "create_sheet", sheetId, number: "S-630", name: "FOUNDATION DEPTH AND SILL BOLTS", discipline: "structure", group: "Structural", sortOrder: 367.9990234375 },
    { type: "place_viewport", viewportId: "vp-s618-plan", sheetId, viewId: ids.plan, center: { x: 215, y: 185 } },
    { type: "place_viewport", viewportId: "vp-s618-section", sheetId, viewId: ids.section, center: { x: 205, y: 390 } },
    ...([
      ["calc-s618-depth", ids.review, "FOUNDATION DEPTH (SYNTHETIC)", "depths", 440, 24], ["calc-s618-insulated", ids.insulated, "IF THE FROST DEPTH WERE 3 FT: S629-F3 WITH INSULATION (SYNTHETIC)", "depths", 440, 358],
      ["calc-s618-anchorage", ids.review, "SILL BOLTS AND HOLD-DOWNS (SYNTHETIC)", "anchorage", 620, 116],
    ] as const).map(([itemId, subjectId, title, show, x, y]) => ({
      type: "add_field_block", itemId, sheetId, at: { x, y }, textSize: 1.85,
      block: { template: "Foundation depth and sill bolts", subjectId, title, calc: { template: FOUNDATION_DEPTH_SHEET_ID, options: { show } } },
    } as Command)),
    {
      type: "create_text_note", itemId: "note-s618-basis", ownerId: sheetId, at: { x: 620, y: 24 }, width: 150, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "DEPTH MEASURED FROM THE GROUND", bold: true }] }, ...[
        "1. EACH DEPTH IS FROM THE LOWEST GROUND RIGHT BESIDE THE FOOTING, ALL ROUND IT, TO ITS BOTTOM. THE LOWER OF THE UNDISTURBED AND FINISHED GROUND COUNTS.",
        "2. THE ENGINEER STATES THE FROST DEPTH AND WHO CONFIRMED IT. ONE FROM A CLIMATE TABLE IS FOR INFORMATION AND CHECKS NOTHING.",
        "3. AN EXCEPTION, SUCH AS A HEATED SPACE, IS STATED WITH ITS SOURCE. NONE IS ASSUMED.",
        "4. THE GROUND IS ALSO CUT OUT FROM EACH SIDE FOR SLOPES STEEPER THAN 1 IN 3 (IRC 2021 R403.1.7). THE BANK SOUTH OF THE PORCH IS FAR ENOUGH AWAY.",
        "5. SILL BOLTS FOLLOW IRC 2021 R403.1.6, STAY CLEAR OF THE STUDS AND START AGAIN AT EACH PLATE JOINT. THE CONCRETE AND STEEL ARE CHECKED TO ACI 318-19 AND THE PLATE TO THE NDS, UNDER STATED LOADS.",
        "6. EACH HOLD-DOWN IS FOLLOWED FROM ITS STRAP TO THE FOOTING. HD2 FAILS ON PURPOSE: ITS ADHESIVE ANCHOR IS TOO SHORT FOR THE LOAD.",
        "7. ON THE PLAN A TRIANGLE MARKS A FOOTING'S LEAST COVER, A SQUARE A HOLD-DOWN, AND A DIAMOND AN ANCHOR WHOSE STRENGTH IS NOT SHOWN. ENGINEERING REVIEW STATUS: NONE RECORDED.",
        "SYNTHETIC DEPTHS. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
