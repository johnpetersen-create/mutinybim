/**
 * @jest-environment node
 *
 * Showcase G-933 (#2145) says how many code lists, codes and classified objects an IFC export of the Showcase
 * wrote. The counts are recorded in `showcase-ifc-classification.recorded.ts`, so the seed never runs the writer.
 * This test exports the Showcase again, holds the recording to the writer's report, and checks each code the
 * sheet's table shows is in the file on the element it names.
 *
 * After a change to the writer or to the Showcase's codes, record again:
 * RECORD_IFC_CLASSIFICATION=1 npx jest packages/bim-ifc/__tests__/classification-codes-showcase.test.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { projectModelForAudience } from "@permitzip/bim-kernel";
import { exportIfc, readStep } from "../src";
import { IFC_CLASSIFICATION_ELEMENTS, IFC_CLASSIFICATION_SHOWCASE_SHEET, IFC_CLASSIFICATION_TABLE, showcaseIfcClassificationRows } from "../../bim-first-party/src/seed/showcase-ifc-classification";
import { RECORDED_IFC_CLASSIFICATION_COUNTS } from "../../bim-first-party/src/seed/showcase-ifc-classification.recorded";
import { ofType, ref, refs, text } from "./a13a-ifc-support";

const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-ifc-classification.recorded.ts");
const MODEL_ID = "showcase-demo";
const PROJECT = { id: "local", name: MODEL_ID };

test("G-933 shows the codes an IFC export of the Showcase writes, and the export's counts", () => {
  const model = createShowcaseDemoModel(MODEL_ID);
  expect(model.elements[IFC_CLASSIFICATION_SHOWCASE_SHEET]?.kind).toBe("sheet");
  const out = exportIfc({ model: projectModelForAudience(model), project: PROJECT, timeStamp: "2026-12-28T00:00:00" });
  const { classificationSystems, classificationReferences, classifiedObjects } = out.report.counts;
  const counts = { classificationSystems, classificationReferences, classifiedObjects };
  if (process.env.RECORD_IFC_CLASSIFICATION === "1") {
    writeFileSync(RECORDING, [
      "// SPDX-License-Identifier: Apache-2.0",
      "// Recorded from an IFC export of the Showcase by packages/bim-ifc/__tests__/classification-codes-showcase.test.ts. Don't edit it by hand.",
      "",
      `export const RECORDED_IFC_CLASSIFICATION_COUNTS = ${JSON.stringify(counts).replace(/"(\w+)":/g, "$1: ").replace(/,/g, ", ").replace(/^\{/, "{ ").replace(/\}$/, " }")};`,
      "",
    ].join("\n"));
  }
  expect(RECORDED_IFC_CLASSIFICATION_COUNTS).toEqual(counts);
  expect(counts.classificationSystems).toBeGreaterThanOrEqual(2);

  // The table is the model's codes for the four elements, and the sheet shows it.
  const rows = showcaseIfcClassificationRows(model);
  const view = model.elements[IFC_CLASSIFICATION_TABLE] as { props?: { scheduleV2?: { source?: { rows?: unknown } } } } | undefined;
  expect(view?.props?.scheduleV2?.source?.rows).toEqual(rows);
  expect(rows.length).toBeGreaterThanOrEqual(IFC_CLASSIFICATION_ELEMENTS.length);

  // Each shown code is in the file, on the element it names.
  const file = readStep(out.text);
  const onElement = new Map<string, string[]>();
  for (const rel of ofType(file, "IFCRELASSOCIATESCLASSIFICATION")) {
    const reference = file.entities.get(ref(rel, 5));
    const system = reference ? file.entities.get(ref(reference, 3)) : undefined;
    for (const id of refs(rel, 4)) {
      const guid = text(file.entities.get(id), 0) ?? "";
      onElement.set(guid, [...(onElement.get(guid) ?? []), `${text(system, 3)} ${text(reference, 1)}`]);
    }
  }
  for (const id of IFC_CLASSIFICATION_ELEMENTS) {
    const guid = out.report.globalIds[id] ?? "";
    const expected = rows.filter((r) => r.element?.endsWith(`(${id})`) || r.element === id).map((r) => `${r.list} ${r.code}`).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect((onElement.get(guid) ?? []).sort()).toEqual(expected);
  }
}, 600_000);
