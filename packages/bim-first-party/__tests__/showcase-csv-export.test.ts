/**
 * @jest-environment node
 *
 * Showcase G-475 (#2307, #2320): the G-467 equipment schedule written as CSV
 * by the `csv` export target's writer, printed on the sheet, and read back by
 * mark through the CSV fill's dry run with nothing to change.
 */
import { buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { createShowcaseDemoModel } from "../src/seed";
import { CSV_EXPORT_SHEET, CSV_EXPORT_VIEW, changedOnReadBack, showcaseCsvExport } from "../src/seed/showcase-csv-export";

describe("Showcase G-475 CSV export of a schedule", () => {
  const model = createShowcaseDemoModel("showcase-g475");

  it("writes one line per marker in mark order, the length in the heading's unit", () => {
    const { file } = showcaseCsvExport(model);
    expect(file.text).toBe([
      "MARK,RUN LENGTH (ft),NOTE",
      "CSV-1,8.202099737532809,Checked on site",
      "CSV-2,,Length to follow",
      // G-467 fills 96 inches through the saved millimetre parameter. Keep its actual stored precision.
      "CSV-3,7.999999999999998,From supplier list",
      "CSV-4,,",
      "",
    ].join("\r\n"));
    expect(file.protectedCells).toEqual([]);
  });

  it("is the file the csv export target writes from the sheet's schedule view", () => {
    const { file } = showcaseCsvExport(model);
    const out = exportTo("csv", { model, project: { id: "showcase", name: "Showcase" }, timeStamp: "2026-12-29T00:00:00.000Z", scope: { kind: "view", viewId: CSV_EXPORT_VIEW as never } });
    expect(new TextDecoder().decode(out.bytes)).toBe(file.text);
    expect(out.row.counts).toMatchObject({ rows: 4, columns: 3 });
  });

  it("reads back by mark with every line matched and nothing to change", () => {
    const { readBack } = showcaseCsvExport(model);
    expect(readBack.lines.map((l) => [l.key, l.status])).toEqual([["CSV-1", "ready"], ["CSV-2", "ready"], ["CSV-3", "ready"], ["CSV-4", "nothing_to_apply"]]);
    expect(changedOnReadBack(readBack)).toEqual([]);
  });

  it("prints the file and the read-back beside the schedule", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, CSV_EXPORT_SHEET, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ").replace(/&#39;|&apos;/g, "'");
    for (const text of ["CSV EXPORT OF A SCHEDULE", "THE SCHEDULE AS A CSV FILE", "EQUIPMENT, AS WRITTEN TO CSV", "MARK,RUN LENGTH (ft),NOTE", "CSV-1,8.202099737532809,CHECKED ON SITE", "READ BACK BY MARK", "MATCHED BY MARK: 4 OF 4 LINES FIND"]) {
      expect(svg).toContain(text);
    }
  });

  it("fits the note and the schedule inside the drawing area in each unit system", () => {
    const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!metric.ok) throw new Error(metric.error.message);
    for (const drawing of [model, metric.model]) {
      const proof = sheetProof(drawing, CSV_EXPORT_SHEET, { projectName: "MutinyBIM Showcase" });
      expect(proof.findings.filter((item) => item.kind !== "tight")).toEqual([]);
    }
  });
});
