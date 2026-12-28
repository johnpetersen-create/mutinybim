// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { SHOWCASE_DOCK_LEVELLER } from "./showcase-dock-leveller.recorded";

/** G-478 uses the native report from check-dock-leveller and the existing
 * nominal visual yard for context. The two are not a model-derived capacity check. */
export function showcaseDockLevellerSheet(): readonly Command[] {
  const sheetId = "sheet-g478-dock-support", viewId = "view-g478-dock-support", scheduleId = "view-g478-dock-results";
  const fields = [
    { key: "label", label: "DECLARED CASE", widthMm: 39 },
    { key: "verdict", label: "RESULT", widthMm: 30 },
    { key: "reason", label: "REASON", widthMm: 75 },
  ];
  return [
    { type: "create_sheet", sheetId, number: "G-478", name: "DOCK SUPPORT TRANSFER", discipline: "general", group: "Coordination", sortOrder: 8478, titleBlock: "ansi_b_mutinybim" },
    { type: "create_3d_view", viewId, name: "Nominal dock context", projection: "perspective", showCropBox: false,
      camera: { eye: { x: 73_500, y: 464_500, z: 2200 }, target: { x: 71_000, y: 467_600, z: 400 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 45, orthoHeightMm: 4000 },
      cropBox: { center: { x: 71_000, y: 467_600, z: 650 }, halfSize: { x: 2500, y: 2100, z: 1200 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId, props: { discipline: "architecture", groupDisplay: { "group-g446-site-vehicles": "show" }, visualStyle: "hidden_line", detailLevel: "coarse" } },
    { type: "create_view", viewId: scheduleId, name: "Recorded declared support transfer", viewType: "schedule",
      props: { discipline: "general", scheduleV2: {
        name: "RECORDED SUPPORT TRANSFER",
        source: { kind: "static", columns: fields.map(({ key, label }) => ({ key, label })),
          rows: SHOWCASE_DOCK_LEVELLER.map(([label, result]) => ({ label, verdict: result.verdict.toUpperCase(), reason: result.reason ?? "Declared limits met" })) },
        columns: fields.map(({ key, label, widthMm }) => ({ id: key, kind: "field" as const, path: key, heading: label, widthMm })),
        filters: [], sort: [], groups: [], grandTotals: false, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.6, emptyText: "—" },
        footerNotes: ["Run check-dock-leveller to replay the declared question.", "Not an equipment or site capacity approval."],
      } },
    },
    { type: "place_viewport", viewportId: "vp-g478-dock-3d", sheetId, viewId, center: { x: 100, y: 125 }, scale: 40, title: "none" },
    { type: "place_viewport", viewportId: "vp-g478-dock-results", sheetId, viewId: scheduleId, center: { x: 255, y: 132 }, title: "none" },
    { type: "create_text_note", itemId: "note-g478-dock-scope", ownerId: sheetId, at: { x: 22, y: 20 }, width: 310, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "DECLARED SUPPORT TRANSFER", bold: true }] },
        { runs: [{ text: "The adjacent nominal dock is context only. The script's fixed synthetic section checks simultaneous distinct deck and lip seat reactions after cam-guided motion and anchor discharge. No truck, occupant, actual equipment rating, obstruction inventory, structural capacity or installation approval is inferred." }] },
      ],
    },
  ];
}
