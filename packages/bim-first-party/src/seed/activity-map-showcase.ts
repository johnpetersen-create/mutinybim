// SPDX-License-Identifier: Apache-2.0
import { CAMPUS_KEY_PLAN } from "./showcase-campus-labels";
import { computeGanttSchedule, constructionStages, organizationOf, sha256HexOf, stageMembersOf, type Command, type ModelState } from "@permitzip/bim-kernel";
import { mapConstructionActivities } from "@permitzip/bim-kernel/schedules";

const FT = 304.8;
const pt = (x: number, y: number) => ({ x: Math.round(x), y: Math.round(y) });

const activities = [
  { id: "install-controls", label: "Phase 1 — Install Site E&SC Controls", kind: "work", locator: { kind: "record", key: "install-controls" } },
  { id: "verify-controls", label: "Phase 1 — Verify E&SC & Stabilization", kind: "work", locator: { kind: "record", key: "verify-controls" } },
  { id: "build-campus-b-shell", label: "Phase 2A — Erect Building B Data Center Shell & Steel", kind: "work", locator: { kind: "cells", sheet: "CampusSchedule", range: "B14:F14" } },
  { id: "build-campus-b-mep", label: "Phase 2B — Install 2N Power, Trays, Busways & Cooling", kind: "work", locator: { kind: "cells", sheet: "CampusSchedule", range: "B18:F18" } },
  { id: "procure-busway", label: "Procure 2N Busway, Generators & Chillers", kind: "procurement", locator: { kind: "record", key: "procure-busway" } },
  { id: "payment-phase2", label: "Release Phase 2 Structural Milestone Draw", kind: "payment", locator: { kind: "record", key: "payment-phase2" } },
];

const links = [
  { activityId: "install-controls", stageId: "esc-stage-1", locator: { kind: "record", key: "m1" }, purpose: "quantity_basis", measures: ["qto.count"] },
  { activityId: "install-controls", stageId: "esc-stage-2", locator: { kind: "record", key: "m2" }, purpose: "context" },
  { activityId: "verify-controls", stageId: "esc-stage-1", locator: { kind: "record", key: "m3" }, purpose: "quantity_basis", measures: ["qto.count"] },
  { activityId: "build-campus-b-shell", stageId: "stage-campus-b-shell", locator: { kind: "cells", sheet: "StageLinks", range: "A4:D4" }, purpose: "quantity_basis", measures: ["qto.count"] },
  { activityId: "build-campus-b-mep", stageId: "stage-campus-b-mep", locator: { kind: "cells", sheet: "StageLinks", range: "A5:D5" }, purpose: "quantity_basis", measures: ["qto.count"] },
  { activityId: "build-campus-b-mep", stageId: "stage-campus-b-shell", locator: { kind: "cells", sheet: "StageLinks", range: "A6:D6" }, purpose: "context" },
];

const activitySource = { id: "campus-planned-schedule", revision: "schedule-r2", digest: `sha256:${sha256HexOf(JSON.stringify(activities))}` };
const mappingSource = { id: "campus-stage-links", revision: "links-r2", digest: `sha256:${sha256HexOf(JSON.stringify(links))}` };

function dayMs(iso: string): number {
  return Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
}

function buildGanttVectorCommands(model: ModelState, sheetId: string): Command[] {
  const stages = constructionStages(model.elements);
  const members = stageMembersOf(model.elements);
  const org = organizationOf(model);
  const counts = new Map<string, number>();
  for (const [sid, set] of members.byStage.entries()) counts.set(String(sid), set.size);
  const analysis = computeGanttSchedule(stages, {
    dataDate: "2026-08-15",
    elementCounts: counts,
    phases: org.phases.map((p) => ({ id: String(p.id), name: p.entry.name })),
  });

  // Sheet paper mm coordinates (lower-right quadrant of Arch D G-721, clear of left table)
  const gx0 = 385;
  const gx1 = 762;
  const labelW = 114;
  const plotX0 = gx0 + labelW;
  const plotX1 = gx1 - 6;
  const gy0 = 285;
  const headerH = 18;
  const rowH = 22;

  const tMin = dayMs(analysis.projectStart ?? "2026-04-01");
  const tMax = dayMs("2027-03-15");
  const xAt = (iso: string) => {
    const frac = Math.max(0, Math.min(1, (dayMs(iso) - tMin) / Math.max(1, tMax - tMin)));
    return Math.round((plotX0 + frac * (plotX1 - plotX0)) * 10) / 10;
  };

  const rows = analysis.stages;
  const gy1 = gy0 + headerH + rows.length * rowH + 14;
  const cmds: Command[] = [
    // Outer chart border & header banner
    { type: "add_drawing_item", itemId: "gantt-frame", ownerId: sheetId, shape: "rect", points: [{ x: gx0, y: gy0 }, { x: gx1, y: gy1 }], lineStyle: { weight: "medium" } },
    {
      type: "add_drawing_item",
      itemId: "gantt-header-bg",
      ownerId: sheetId,
      shape: "region",
      points: [{ x: gx0, y: gy0 }, { x: gx1, y: gy0 }, { x: gx1, y: gy0 + headerH }, { x: gx0, y: gy0 + headerH }],
      fill: { pattern: "solid", grey: 0.9, tone: "halftone" },
    },
    { type: "add_drawing_item", itemId: "gantt-header-rule", ownerId: sheetId, shape: "line", points: [{ x: gx0, y: gy0 + headerH }, { x: gx1, y: gy0 + headerH }], lineStyle: { weight: "medium" } },
    { type: "add_drawing_item", itemId: "gantt-label-div", ownerId: sheetId, shape: "line", points: [{ x: plotX0, y: gy0 + 8 }, { x: plotX0, y: gy1 }], lineStyle: { weight: "thin" } },
    { type: "add_drawing_item", itemId: "gantt-title", ownerId: sheetId, shape: "text", points: [{ x: gx0 + 4, y: gy0 + 6 }], text: "4D CPM GANTT SCHEDULE — CRITICAL PATH, SPLIT WORK, FLOAT & BASELINE VARIANCE", textSize: 2.5 },
  ];

  // Vertical month gridlines & ticks
  const months = [
    ["2026-04-01", "APR"], ["2026-05-01", "MAY"], ["2026-06-01", "JUN"], ["2026-07-01", "JUL"],
    ["2026-08-01", "AUG"], ["2026-09-01", "SEP"], ["2026-10-01", "OCT"], ["2026-11-01", "NOV"],
    ["2026-12-01", "DEC"], ["2027-01-01", "JAN"], ["2027-02-01", "FEB"], ["2027-03-01", "MAR"],
  ] as const;
  for (const [iso, lbl] of months) {
    const mx = xAt(iso);
    cmds.push(
      { type: "add_drawing_item", itemId: `gantt-mgrid-${lbl}`, ownerId: sheetId, shape: "line", points: [{ x: mx, y: gy0 + headerH }, { x: mx, y: gy1 - 12 }], lineStyle: { weight: "thin", pattern: "dashed" } },
      { type: "add_drawing_item", itemId: `gantt-mlbl-${lbl}`, ownerId: sheetId, shape: "text", points: [{ x: mx + 1, y: gy0 + 15 }], text: lbl, textSize: 1.9 },
    );
  }

  // Data Date vertical reference line
  const dataX = xAt(analysis.dataDate);
  cmds.push({
    type: "add_drawing_item",
    itemId: "gantt-data-date",
    ownerId: sheetId,
    shape: "line",
    points: [{ x: dataX, y: gy0 + headerH }, { x: dataX, y: gy1 - 12 }],
    lineStyle: { weight: "medium", pattern: "dashed" },
  });

  // Swimlane rows & CPM Gantt bars / milestones / split segments / baselines / float whiskers
  rows.forEach((row, idx) => {
    const ry0 = gy0 + headerH + idx * rowH;
    const ryMid = ry0 + rowH / 2 - 1;
    const ry1 = ry0 + rowH;
    const shortName = row.name.length > 34 ? `${row.name.slice(0, 33)}…` : row.name;
    const metaParts: string[] = [];
    if (row.kind === "milestone") metaParts.push("Milestone");
    else if (!row.scheduled) metaParts.push("Unscheduled");
    else metaParts.push(`${row.elementCount} el · ${row.durationDays}d · ${row.percentComplete}%`);
    if (row.isCritical) metaParts.push("CRIT");
    else if (row.totalFloatDays !== null && row.totalFloatDays > 0) metaParts.push(`+${row.totalFloatDays}d float`);
    if (row.finishVarianceDays && row.finishVarianceDays > 0) metaParts.push(`+${row.finishVarianceDays}d slip`);

    cmds.push(
      { type: "add_drawing_item", itemId: `gantt-rowrule-${idx}`, ownerId: sheetId, shape: "line", points: [{ x: gx0, y: ry1 }, { x: gx1, y: ry1 }], lineStyle: { weight: "thin" } },
      { type: "add_drawing_item", itemId: `gantt-lbl-${row.id}`, ownerId: sheetId, shape: "text", points: [{ x: gx0 + 3, y: ry0 + 8.5 }], text: `${idx + 1}. ${shortName}`, textSize: 2.0 },
      { type: "add_drawing_item", itemId: `gantt-sub-${row.id}`, ownerId: sheetId, shape: "text", points: [{ x: gx0 + 3, y: ry0 + 16 }], text: metaParts.join(" · "), textSize: 1.65 },
    );

    if (!row.scheduled || !row.plannedStart || !row.plannedFinish) {
      cmds.push({
        type: "add_drawing_item",
        itemId: `gantt-unsched-${row.id}`,
        ownerId: sheetId,
        shape: "text",
        points: [{ x: plotX0 + 4, y: ryMid + 1.5 }],
        text: "Unscheduled — awaiting Phase 3 NTP",
        textSize: 1.8,
      });
      return;
    }

    // Optional baseline ghost bar underneath
    if (row.baselineStart && row.baselineFinish && row.kind !== "milestone") {
      const baseX0 = xAt(row.baselineStart);
      const baseX1 = Math.max(baseX0 + 4, xAt(row.baselineFinish));
      cmds.push({
        type: "add_drawing_item",
        itemId: `gantt-base-${row.id}`,
        ownerId: sheetId,
        shape: "line",
        points: [{ x: baseX0, y: ryMid + 6.5 }, { x: baseX1, y: ryMid + 6.5 }],
        lineStyle: { weight: "thin", pattern: "dashed" },
      });
    }

    if (row.kind === "milestone") {
      const mx = xAt(row.plannedStart);
      const r = 4.2;
      cmds.push(
        {
          type: "add_drawing_item",
          itemId: `gantt-ms-${row.id}`,
          ownerId: sheetId,
          shape: "region",
          points: [{ x: mx, y: ryMid - r }, { x: mx + r, y: ryMid }, { x: mx, y: ryMid + r }, { x: mx - r, y: ryMid }],
          fill: { pattern: "solid", grey: 0.1, tone: "ink" },
          lineStyle: { weight: "medium" },
        },
        {
          type: "add_drawing_item",
          itemId: `gantt-ms-lbl-${row.id}`,
          ownerId: sheetId,
          shape: "text",
          points: [{ x: Math.min(plotX1 - 24, mx + 5.5), y: ryMid + 1.5 }],
          text: row.plannedStart,
          textSize: 1.7,
        },
      );
      return;
    }

    const by0 = ryMid - 4.2;
    const by1 = ryMid + 4.2;
    const pattern: "solid" | "diagonal" = row.isCritical ? "solid" : "diagonal";
    const grey = row.isCritical ? 0.25 : 0.65;

    if (row.segments.length > 1) {
      row.segments.forEach((seg, sIdx) => {
        const sx0 = xAt(seg.start);
        const sx1 = Math.max(sx0 + 4, xAt(seg.finish));
        cmds.push({
          type: "add_drawing_item",
          itemId: `gantt-bar-${row.id}-seg-${sIdx}`,
          ownerId: sheetId,
          shape: "region",
          points: [{ x: sx0, y: by0 }, { x: sx1, y: by0 }, { x: sx1, y: by1 }, { x: sx0, y: by1 }],
          fill: { pattern, grey, spacingMm: 1.6, tone: "ink" },
          lineStyle: { weight: "medium" },
        });
        if (sIdx > 0) {
          const prevEnd = xAt(row.segments[sIdx - 1]!.finish);
          cmds.push({
            type: "add_drawing_item",
            itemId: `gantt-gap-${row.id}-${sIdx}`,
            ownerId: sheetId,
            shape: "line",
            points: [{ x: prevEnd, y: ryMid }, { x: sx0, y: ryMid }],
            lineStyle: { weight: "thin", pattern: "dashed" },
          });
        }
      });
    } else {
      const bx0 = xAt(row.plannedStart);
      const bx1 = Math.max(bx0 + 5, xAt(row.plannedFinish));
      cmds.push({
        type: "add_drawing_item",
        itemId: `gantt-bar-${row.id}`,
        ownerId: sheetId,
        shape: "region",
        points: [{ x: bx0, y: by0 }, { x: bx1, y: by0 }, { x: bx1, y: by1 }, { x: bx0, y: by1 }],
        fill: { pattern, grey, spacingMm: 1.8, tone: "ink" },
        lineStyle: { weight: "medium" },
      });
      // Float whisker for non-critical stages with total float
      if (!row.isCritical && row.lateFinish) {
        const lfX = xAt(row.lateFinish);
        if (lfX > bx1 + 2) {
          cmds.push({
            type: "add_drawing_item",
            itemId: `gantt-float-${row.id}`,
            ownerId: sheetId,
            shape: "line",
            points: [{ x: bx1, y: ryMid }, { x: lfX, y: ryMid }],
            lineStyle: { weight: "thin", pattern: "dashed" },
          });
        }
      }
    }
  });

  cmds.push({
    type: "add_drawing_item",
    itemId: "gantt-legend",
    ownerId: sheetId,
    shape: "text",
    points: [{ x: gx0 + 4, y: gy1 - 4 }],
    text: "LEGEND: Solid Dark = Critical Path   |   Hatched + Dashed Whisker = Non-Critical & Float   |   Dashed Underline = Baseline   |   Split Bars = Hold/Resume   |   Diamond = Milestone",
    textSize: 1.7,
  });

  return cmds;
}

/**
 * Sheet G-721: Campus 4D Construction Sequencing Plan, Staged QTO Table & Vector Gantt Timeline.
 */
export function activityMapShowcaseCommands(model: ModelState): readonly Command[] {
  const report = mapConstructionActivities(model, { activitySource, mappingSource, activities, links });
  const stageWindow = new Map<string, string>(constructionStages(model.elements).map((s) => [String(s.id), `${s.stage.plannedStart ?? "TBD"} -> ${s.stage.plannedFinish ?? "TBD"}`]));
  const sheetId = "sheet-g721-activity-map";
  const p = (text: string, bold = false) => ({ runs: [{ text, bold }] });

  const activityRows = report.activities.flatMap((item) =>
    item.links.length === 0
      ? [`${item.label} | ${item.kind.toUpperCase()} | — | — | Non-geometric`]
      : item.links.map((link) => {
          const basis = link.purpose === "context" ? "Context" : `${link.quantityRefs.length} live QTO refs`;
          return `${item.label} | ${item.kind.toUpperCase()} | ${link.stageId} | ${stageWindow.get(link.stageId) ?? "Planned"} | ${basis}`;
        }),
  );

  const stageRows = report.stages.flatMap((stage) => {
    if (stage.status !== "found") return [`${stage.stageId} | Unavailable | 0 | —`];
    const topBreakdown = stage.quantities
      .slice(0, 2)
      .map((ref) => `${ref.groupLabel}: ${ref.amount.value} ${ref.amount.unit}`)
      .join("; ");
    return [`${stage.stageId} | ${stage.name} | ${stage.visibleMemberCount} els | ${topBreakdown || "—"}`];
  });

  return [
    // Two live graphical 4D sequencing viewports across the top half of Arch D sheet G-721
    {
      type: "create_view",
      viewId: "view-4d-phase1",
      name: "4D Sequencing — Phase 1 (Site Clearing & Building A)",
      viewType: "floor_plan",
      crop: { min: pt(-48 * FT, -38 * FT), max: pt(96 * FT, 66 * FT) },
      props: { level: "Level 1", scale: 192, cutHeightMm: 1400, discipline: "architecture", ...CAMPUS_KEY_PLAN },
    },
    {
      type: "create_view",
      viewId: "view-4d-phase2",
      name: "4D Sequencing — Phase 2 (Building B Data Center & Yard)",
      viewType: "floor_plan",
      crop: { min: pt(104 * FT, -14 * FT), max: pt(244 * FT, 98 * FT) },
      props: { level: "Level 1", scale: 192, cutHeightMm: 3400, discipline: "architecture", ...CAMPUS_KEY_PLAN },
    },
    { type: "create_sheet", sheetId, number: "G-721", name: "CAMPUS 4D SEQUENCING & GANTT SCHEDULE", discipline: "general", group: "Coordination", sortOrder: 721 },
    { type: "place_viewport", viewportId: "vp-4d-phase1", sheetId, viewId: "view-4d-phase1", center: { x: 215, y: 175 } },
    { type: "place_viewport", viewportId: "vp-4d-phase2", sheetId, viewId: "view-4d-phase2", center: { x: 565, y: 175 } },

    // Left lower half: structured 4D Master Schedule & Staged QTO tables
    {
      type: "create_text_note",
      itemId: "note-g721-activity-map",
      ownerId: sheetId,
      at: { x: 40, y: 300 },
      width: 332,
      textSize: 2.1,
      paragraphs: [
        p("CAMPUS 4D SCHEDULE & NATIVE MODEL STAGE MAP", true),
        p("Schedule Activity | Type | Linked Stage | Planned Window | Quantity Basis"),
        ...activityRows.map((row) => p(row)),
        p("Section: Native Model Stage Quantity Breakdown"),
        p("Stage ID | Stage Name | Members | Key Staged Quantities"),
        ...stageRows.map((row) => p(row)),
        p(`INFO: Open Manage -> Construction stages in the editor for the interactive 4D Gantt timeline and phase linkage.`),
      ],
    },

    // Right lower half: native vector 4D Gantt Bar Chart!
    ...buildGanttVectorCommands(model, sheetId),
  ];
}
