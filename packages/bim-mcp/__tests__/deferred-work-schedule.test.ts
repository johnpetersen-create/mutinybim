// SPDX-License-Identifier: Apache-2.0
import { describeScriptExports, scriptExportManifest } from "../src/scripts/deferred-export";

it("makes the schedule visible before an IFC export is approved", () => {
  const plain = { label: "Building", target: "ifc", scope: { kind: "model" } } as const;
  const requests = [plain, { ...plain, include4d: true }, { ...plain, include4d: false }];
  const files = scriptExportManifest({ project_id: "p", model_id: "m" }, "edits", 8, requests).files;
  expect(files.map((file) => file.options.include4d)).toEqual([undefined, true, false]);
  expect(describeScriptExports(requests).map((line) => line.includes("planned dates and element assignments"))).toEqual([false, true, false]);
});
