/**
 * @jest-environment node
 *
 * Showcase G-930 shows what an IFC export of the Showcase reported for four records. Its rows are recorded from a
 * real export in `showcase-ifc-record-evidence.recorded.ts`, so the seed never runs the writer. This test exports the
 * Showcase again the way the local MCP host does (the outside-reader copy, through the IFC format point, in the local
 * project), holds the recording to the writer's answer, and checks the GlobalId on the sheet is the file's IfcWall.
 *
 * After a change to the writer or to these records, record again:
 * RECORD_IFC_EVIDENCE=1 npx jest packages/bim-ifc/__tests__/ifc-record-evidence-showcase.test.ts
 *
 * The revision is where the recording was made. It is not compared: any Showcase edit moves it, and the rows only
 * depend on the project ID and the four records.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { projectModelForAudience } from "@permitzip/bim-kernel";
import { exportTo, type ExportRecordEvidence } from "@permitzip/bim-kernel/formats";
import { readStep, rootedEntities } from "../src";
import { IFC_RECORD_EVIDENCE_IDS, IFC_RECORD_EVIDENCE_SHOWCASE_SHEET, showcaseIfcRecordEvidenceRows } from "../../bim-first-party/src/seed/showcase-ifc-record-evidence";
import { RECORDED_IFC_RECORD_EVIDENCE } from "../../bim-first-party/src/seed/showcase-ifc-record-evidence.recorded";

const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-ifc-record-evidence.recorded.ts");
/** The dev server's Showcase, and the project the local MCP host gives its exports (project_id "local" unless asked). */
const MODEL_ID = "showcase-demo";
const PROJECT = { id: "local", name: MODEL_ID };

function record(evidence: ExportRecordEvidence): void {
  const body = JSON.stringify({ project: PROJECT, modelId: evidence.modelId, revision: evidence.revision, rows: evidence.rows }, null, 2);
  writeFileSync(RECORDING, [
    "// SPDX-License-Identifier: Apache-2.0",
    "// Recorded from an IFC export of the Showcase by packages/bim-ifc/__tests__/ifc-record-evidence-showcase.test.ts. Don't edit it by hand.",
    'import type { ExportRecordEvidence } from "@permitzip/bim-kernel/formats";',
    "",
    `export const RECORDED_IFC_RECORD_EVIDENCE: ExportRecordEvidence & { readonly project: { readonly id: string; readonly name: string } } = ${body};`,
    "",
  ].join("\n"));
}

test("G-930 shows the rows and GlobalId an IFC export of the Showcase reports", () => {
  const model = createShowcaseDemoModel(MODEL_ID);
  expect(model.elements[IFC_RECORD_EVIDENCE_SHOWCASE_SHEET]?.kind).toBe("sheet");
  const out = exportTo("ifc", {
    model: projectModelForAudience(model), project: PROJECT, timeStamp: "2026-12-26T00:00:00Z", scope: { kind: "model" },
    options: { recordEvidenceIds: [...IFC_RECORD_EVIDENCE_IDS] },
  });
  const evidence = out.row.recordEvidence;
  if (!evidence) throw new Error("The IFC writer returned no record evidence");
  expect(evidence).toMatchObject({ modelId: MODEL_ID, revision: model.revision });
  if (process.env.RECORD_IFC_EVIDENCE === "1") record(evidence);

  // The recording is the writer's answer for this project, row for row.
  expect(RECORDED_IFC_RECORD_EVIDENCE.project).toEqual(PROJECT);
  expect(RECORDED_IFC_RECORD_EVIDENCE.modelId).toBe(evidence.modelId);
  expect(RECORDED_IFC_RECORD_EVIDENCE.rows).toEqual(evidence.rows);
  expect(RECORDED_IFC_RECORD_EVIDENCE.revision).toBeGreaterThan(0);
  expect(evidence.rows.map((r) => [r.id, r.state])).toEqual([
    ["w-l1-core", "checked"], ["grid-a", "unsupported"], ["sheet-a101", "not_checked"], ["no-such-record", "not_found"],
  ]);

  // The sheet shows that GlobalId, and it is the file's one IfcWall for the core wall.
  const wall = evidence.rows[0];
  if (wall?.state !== "checked") throw new Error("expected the wall to be checked");
  const shown = showcaseIfcRecordEvidenceRows();
  expect(shown.map((r) => [r.id, r.state, r.globalId])).toEqual(evidence.rows.map((r) => [r.id, r.state, r.state === "checked" ? r.globalId : "—"]));
  const view = model.elements["view-g930-ifc-record-evidence"] as { props?: { scheduleV2?: { source?: { rows?: unknown } } } } | undefined;
  expect(view?.props?.scheduleV2?.source?.rows).toEqual(shown);
  const text = new TextDecoder().decode(out.bytes);
  expect(rootedEntities(readStep(text)).filter((e) => e.globalId === wall.globalId).map((e) => e.type)).toEqual(["IFCWALL"]);
}, 240_000);
