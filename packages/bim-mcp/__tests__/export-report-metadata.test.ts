/** @jest-environment node */
/**
 * #2155: an export's answer carries the rest of the writer's report in exported_files[].metadata: schema, notes,
 * coverage by class and the approximated elements, all of them while the list is small, else the first ones and the total.
 */
import type { ExportArtifactRow } from "@permitzip/bim-kernel/formats";
import { EXPORT_METADATA_APPROXIMATED_LIMIT, reportMetadata } from "../src/scripts/export-files";

const base: ExportArtifactRow = {
  target: "ifc", targetLabel: "IFC", modelId: "m", revision: 1, scope: { kind: "model" }, fileName: "m.ifc", mediaType: "application/x-step",
  byteLength: 1, digest: "sha512:x", timeStamp: "2026-12-28T00:00:00Z", summary: "s", warnings: [], counts: {},
};
const approx = (n: number) => Array.from({ length: n }, (_, i) => ({ elementId: `p-${String(i).padStart(4, "0")}`, entity: "IfcBuildingElementProxy", kind: "proxy", why: `p-${i}: written as IfcBuildingElementProxy` }));

test("carries schema, notes, coverage and every approximated element while the list is small", () => {
  const row = { ...base, schema: "IFC4X3_ADD2", notes: ["1 set kept from imported IFC files left out"], coverage: { IfcWall: { elements: 2, withPropertySet: 2, withQuantitySet: 1 } }, approximated: approx(3) };
  expect(reportMetadata(row)).toEqual({ schema: "IFC4X3_ADD2", notes: row.notes, coverage: row.coverage, approximated: row.approximated });
});

test("past the limit lists the first ones and says how many in all; says nothing a writer didn't report", () => {
  const row = { ...base, approximated: approx(EXPORT_METADATA_APPROXIMATED_LIMIT + 5) };
  const meta = reportMetadata(row);
  expect(meta.approximated).toEqual(row.approximated.slice(0, EXPORT_METADATA_APPROXIMATED_LIMIT));
  expect(meta.approximated_total).toBe(EXPORT_METADATA_APPROXIMATED_LIMIT + 5);
  expect(reportMetadata({ ...base, approximated: approx(EXPORT_METADATA_APPROXIMATED_LIMIT) }).approximated_total).toBeUndefined();
  expect(reportMetadata(base)).toEqual({});
});
