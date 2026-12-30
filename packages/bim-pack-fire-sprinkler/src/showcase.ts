// SPDX-License-Identifier: Apache-2.0
import type { Command, Vec2 } from "@permitzip/bim-kernel";
import { setSpaceHazardCommands, sprinklerHeadCommands, sprinklerPipeRunCommands } from "./commands";
import { FIRE_SPRINKLER_DEFAULT_BASIS, FIRE_SPRINKLER_SERVICE } from "./ids";
import { ftToMm } from "./nfpa13";
import { FIRE_SPRINKLER_HAZARD_SCHEDULE, FIRE_SPRINKLER_HEAD_SCHEDULE } from "./parameters";

export const FIRE_SPRINKLER_SHOWCASE_SHEET = {
  number: "FP-620",
  name: "FIRE SPRINKLER COORDINATION",
} as const;

export interface FireSprinklerShowcaseOptions {
  readonly levelId: string;
  readonly levelName?: string;
  readonly idPrefix?: string;
  readonly origin?: Vec2;
}

/**
 * Build synthetic Showcase commands for sheet `FP-620`:
 * - Room FP-101 "Office (Light Hazard)" (24 ft x 24 ft): 4 x K-5.6 QR 155°F Pendent heads in a compliant 12 ft x 12 ft grid.
 * - Room FP-102 "Storage (Ordinary Hazard 1)" (24 ft x 20 ft): 4 x K-8.0 SR 200°F Upright heads in a compliant 12 ft x 10 ft grid.
 * - Shared wet pipe network: 4 in. feed main -> 2.5 in. cross main -> 1.25 in. branch lines -> 1 in. armovers -> connected heads.
 * - Sheet FP-620 with fire protection floor plan, Sprinkler Head Schedule, and Space Hazard & Coverage Schedule.
 */
export function buildFireSprinklerShowcaseCommands(options: FireSprinklerShowcaseOptions): readonly Command[] {
  const prefix = options.idPrefix ?? "fps";
  const levelId = options.levelId;
  const levelName = options.levelName ?? "Level 1";
  const ox = options.origin?.x ?? 370_000;
  const oy = options.origin?.y ?? 261_000;
  const pt = (xFt: number, yFt: number): Vec2 => ({
    x: Math.round(ox + ftToMm(xFt)),
    y: Math.round(oy + ftToMm(yFt)),
  });

  const sys = {
    id: `${prefix}-sys-wet`,
    kind: FIRE_SPRINKLER_SERVICE.wet,
    name: "Wet fire sprinkler (FP-620)",
  } as const;

  const wFt = 24;
  const officeHFt = 24;
  const storageHFt = 20;
  const totalHFt = officeHFt + storageHFt; // 44 ft
  const wallH = 3658; // 12 ft
  const pipeElevMm = 3048; // 10 ft

  const commands: Command[] = [];
  const groupMemberIds: string[] = [];

  // 1. Walls & two classified rooms (Office 24x24 Light Hazard, Storage 24x20 Ordinary Hazard 1).
  const wallIds = {
    south: `${prefix}-wall-s`,
    north: `${prefix}-wall-n`,
    west: `${prefix}-wall-w`,
    east: `${prefix}-wall-e`,
    mid: `${prefix}-wall-mid`,
  };
  const roomIds = {
    office: `${prefix}-room-office`,
    storage: `${prefix}-room-storage`,
  };

  commands.push({
    type: "add_architecture",
    levelId,
    walls: [
      { wallId: wallIds.south, start: pt(0, 0), end: pt(wFt, 0), thicknessMm: 200, heightMm: wallH, wallType: "Exterior" },
      { wallId: wallIds.north, start: pt(0, totalHFt), end: pt(wFt, totalHFt), thicknessMm: 200, heightMm: wallH, wallType: "Exterior" },
      { wallId: wallIds.west, start: pt(0, 0), end: pt(0, totalHFt), thicknessMm: 200, heightMm: wallH, wallType: "Exterior" },
      { wallId: wallIds.east, start: pt(wFt, 0), end: pt(wFt, totalHFt), thicknessMm: 200, heightMm: wallH, wallType: "Exterior" },
      { wallId: wallIds.mid, start: pt(0, officeHFt), end: pt(wFt, officeHFt), thicknessMm: 150, heightMm: wallH, wallType: "Partition" },
    ],
    openings: [],
    rooms: [
      {
        roomId: roomIds.office,
        number: "FP-101",
        name: "Office (Light Hazard)",
        outline: [pt(0, 0), pt(wFt, 0), pt(wFt, officeHFt), pt(0, officeHFt)],
        heightMm: wallH,
      },
      {
        roomId: roomIds.storage,
        number: "FP-102",
        name: "Storage (OH1)",
        outline: [pt(0, officeHFt), pt(wFt, officeHFt), pt(wFt, totalHFt), pt(0, totalHFt)],
        heightMm: wallH,
      },
    ],
    casework: [],
  });
  groupMemberIds.push(
    wallIds.south,
    wallIds.north,
    wallIds.west,
    wallIds.east,
    wallIds.mid,
    roomIds.office,
    roomIds.storage,
  );

  // Classify both rooms per NFPA 13 §4.3.
  commands.push(
    ...setSpaceHazardCommands({
      elementIds: [roomIds.office],
      hazardClass: "light",
      ceilingConstruction: "unobstructed",
      hazardBasis: "NFPA 13 §4.3.2 Light Hazard — synthetic office demo",
    }),
    ...setSpaceHazardCommands({
      elementIds: [roomIds.storage],
      hazardClass: "ordinary_1",
      ceilingConstruction: "unobstructed",
      hazardBasis: "NFPA 13 §4.3.3.1 Ordinary Hazard Group 1 — synthetic storage demo",
    }),
  );

  // 2. Shared pipe network: 4 in. feed main -> 2.5 in. cross main along x = 2 ft -> 4 branch lines (1 in.) + 8 armovers (1 in.).
  const feedPrefix = `${prefix}-feed`;
  const crossPrefix = `${prefix}-cross`;

  commands.push(
    ...sprinklerPipeRunCommands({
      idPrefix: feedPrefix,
      levelId,
      system: sys,
      elevationMm: pipeElevMm,
      nominalMm: 101.6, // 4 in.
      material: "black_steel",
      spec: "sch40",
      points: [pt(-4, 2), pt(4, 2)],
      pipeRole: "feed_main",
      hazenWilliamsC: 120,
    }),
    {
      type: "route_run",
      idPrefix: crossPrefix,
      levelId,
      domain: "pipe",
      system: sys,
      elevationMm: pipeElevMm,
      size: { shape: "pipe", nominalMm: 63.5, material: "black_steel", spec: "sch40" }, // 2.5 in.
      points: [pt(2, 2), pt(2, 41)],
      from: { kind: "run_branch", segmentId: `${feedPrefix}-s1` },
    },
    {
      type: "set_element_values",
      elementIds: [`${crossPrefix}-s1`],
      values: {
        "fire_sprinkler.pipe_role": "cross_main",
        "fire_sprinkler.hazen_williams_c": 120,
      },
    },
    {
      type: "set_system_design",
      systemId: sys.id,
      design: { pipe: { hazenC: 120, frictionMethod: "hazen_williams" } },
    },
  );
  groupMemberIds.push(`${feedPrefix}-s1`, `${crossPrefix}-s1`);

  // Four head rows: y = 6, 18 (Office Light Hazard) and y = 29, 39 (Storage OH1).
  const branches: readonly {
    readonly key: string;
    readonly yFt: number;
    readonly headType: "pendent" | "upright";
    readonly kFactor: number;
    readonly tempF: number;
    readonly response: "quick" | "standard";
    readonly marks: readonly [string, string];
  }[] = [
    { key: "bl1", yFt: 6, headType: "pendent", kFactor: 5.6, tempF: 155, response: "quick", marks: ["SP-101", "SP-102"] },
    { key: "bl2", yFt: 18, headType: "pendent", kFactor: 5.6, tempF: 155, response: "quick", marks: ["SP-103", "SP-104"] },
    { key: "bl3", yFt: 29, headType: "upright", kFactor: 8.0, tempF: 200, response: "standard", marks: ["SP-201", "SP-202"] },
    { key: "bl4", yFt: 39, headType: "upright", kFactor: 8.0, tempF: 200, response: "standard", marks: ["SP-203", "SP-204"] },
  ];

  for (const br of branches) {
    const blPrefix = `${prefix}-${br.key}`;
    const armPrefix = `${prefix}-${br.key}-arm`;
    // Keep both heads on the dimensioned row. Run the branch six inches
    // behind it and turn up in plan to the far head with the same armover.
    const branchY = br.yFt - 0.5;
    // 1 in. (25.4 mm) branch line (NFPA 13 Table 23.7.2.2.1 allows up to 2 heads on 1 in. steel) from cross main (x=2) to x=18.
    commands.push(
      {
        type: "route_run",
        idPrefix: blPrefix,
        levelId,
        domain: "pipe",
        system: sys,
        elevationMm: pipeElevMm,
        size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" }, // 1 in.
        points: [pt(2, branchY), pt(18, branchY), pt(18, br.yFt)],
        from: { kind: "run_branch", segmentId: `${crossPrefix}-s1` },
      },
      {
        type: "set_element_values",
        elementIds: [`${blPrefix}-s1`],
        values: {
          "fire_sprinkler.pipe_role": "branch_line",
          "fire_sprinkler.hazen_williams_c": 120,
        },
      },
      // Short 1 in. armover branching off the branch line at x = 6 ft to connect Head 1 cleanly.
      {
        type: "route_run",
        idPrefix: armPrefix,
        levelId,
        domain: "pipe",
        system: sys,
        elevationMm: pipeElevMm,
        size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" }, // 1 in.
        points: [pt(6, branchY), pt(6, br.yFt)],
        from: { kind: "run_branch", segmentId: `${blPrefix}-s1` },
      },
      {
        type: "set_element_values",
        elementIds: [`${armPrefix}-s1`, `${blPrefix}-s2`],
        values: {
          "fire_sprinkler.pipe_role": "armover",
          "fire_sprinkler.hazen_williams_c": 120,
        },
      },
    );
    groupMemberIds.push(`${blPrefix}-s1`, `${blPrefix}-s2`, `${blPrefix}-f1`, `${blPrefix}-f2`, `${armPrefix}-s1`, `${armPrefix}-f1`);

    const h1Id = `${prefix}-${br.marks[0].toLowerCase()}`;
    const h2Id = `${prefix}-${br.marks[1].toLowerCase()}`;
    const typeId = `${prefix}-type-${br.headType}-k${String(br.kFactor).replace(".", "")}`;

    commands.push(
      ...sprinklerHeadCommands({
        partId: h1Id,
        typeId: `${typeId}-${br.key}-a`,
        levelId,
        mark: br.marks[0],
        position: pt(6, br.yFt),
        offsetMm: pipeElevMm,
        rotationDeg: 90,
        headType: br.headType,
        kFactor: br.kFactor,
        temperatureRatingF: br.tempF,
        responseType: br.response,
        systemKind: sys.kind,
        connectTo: { elementId: `${armPrefix}-s1`, port: "end" },
      }),
      ...sprinklerHeadCommands({
        partId: h2Id,
        typeId: `${typeId}-${br.key}-b`,
        levelId,
        mark: br.marks[1],
        position: pt(18, br.yFt),
        rotationDeg: 90,
        offsetMm: pipeElevMm,
        headType: br.headType,
        kFactor: br.kFactor,
        temperatureRatingF: br.tempF,
        responseType: br.response,
        systemKind: sys.kind,
        connectTo: { elementId: `${blPrefix}-s2`, port: "end" },
      }),
    );
    groupMemberIds.push(h1Id, h2Id);
  }

  // 3. Sheet FP-620 with plan view, Sprinkler Head Schedule, Hazard & Coverage Schedule, and screening note.
  const groupId = `${prefix}-group-fp620`;
  const sheetId = `${prefix}-sheet-fp620`;
  const planViewId = `${prefix}-plan-fp620`;
  const headSchedViewId = `${prefix}-sched-heads-fp620`;
  const hazardSchedViewId = `${prefix}-sched-hazard-fp620`;

  commands.push(
    { type: "create_group", groupId, name: "FP-620 Fire sprinkler layout", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: groupMemberIds },
    {
      type: "create_sheet",
      sheetId,
      number: FIRE_SPRINKLER_SHOWCASE_SHEET.number,
      name: FIRE_SPRINKLER_SHOWCASE_SHEET.name,
      discipline: "fire_protection",
      group: "Fire protection",
      sortOrder: 620,
    },
    {
      type: "create_view",
      viewId: planViewId,
      name: "Fire sprinkler coordination plan",
      viewType: "floor_plan",
      crop: {
        min: pt(-6, -3),
        max: pt(wFt + 3, totalHFt + 3),
      },
      props: {
        level: levelName,
        discipline: "fire_protection",
        scale: 48,
        groupDisplay: { [groupId]: "show" },
      },
    },
    {
      type: "place_viewport",
      viewportId: `${prefix}-vp-plan`,
      sheetId,
      viewId: planViewId,
      center: { x: 205, y: 255 },
      scale: 48,
    },
    {
      type: "create_view",
      viewId: headSchedViewId,
      name: "Fire sprinkler head schedule",
      viewType: "schedule",
      props: {
        discipline: "fire_protection",
        scheduleV2: FIRE_SPRINKLER_HEAD_SCHEDULE,
      },
    },
    {
      type: "place_viewport",
      viewportId: `${prefix}-vp-head-sched`,
      sheetId,
      viewId: headSchedViewId,
      center: { x: 585, y: 165 },
      title: "none",
    },
    {
      type: "create_view",
      viewId: hazardSchedViewId,
      name: "Fire sprinkler hazard & coverage schedule",
      viewType: "schedule",
      props: {
        discipline: "fire_protection",
        scheduleV2: FIRE_SPRINKLER_HAZARD_SCHEDULE,
      },
    },
    {
      type: "place_viewport",
      viewportId: `${prefix}-vp-hazard-sched`,
      sheetId,
      viewId: hazardSchedViewId,
      center: { x: 585, y: 360 },
      title: "none",
    },
    {
      type: "create_text_note",
      itemId: `${prefix}-note-fp620`,
      ownerId: sheetId,
      at: { x: 55, y: 515 },
      width: 690,
      textSize: 3.5,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC FIRE SPRINKLER COORDINATION BAY  /  NFPA 13 (2022) SCREENING", bold: true }] },
        {
          runs: [
            {
              text: `FP-101 Office (Light Hazard, 12x12 ft grid, 144 ft²/hd <= 225 ft²) and FP-102 Storage (OH1, 12x10 ft grid, 120 ft²/hd <= 130 ft²). ${FIRE_SPRINKLER_DEFAULT_BASIS}.`,
            },
          ],
        },
      ],
    },
  );

  return commands;
}
