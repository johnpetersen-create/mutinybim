/** @jest-environment node */
import { executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { starterModel } from "../src/local/starter-model";
import { exportScriptRequests } from "../src/scripts/export-files";
import { printPdfsHere } from "../src/scripts/print-pdf";
import { renderScriptRequests } from "../src/scripts/render-images";

function edit(model: ModelState, command: Command): ModelState {
  const made = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

const sheet = edit(starterModel("internal-412"), { type: "create_sheet", sheetId: "s", number: "A-1", name: "Notes" });

async function preview(model: ModelState): Promise<Buffer> {
  const [picture] = await renderScriptRequests(model, [{ kind: "sheet", targetId: "s", label: "Notes", dpi: 72, maxPx: 1400 }]);
  return picture!.png;
}

it("changing only the model ID cannot change an unnamed sheet preview", async () => {
  const first = await preview(sheet);
  expect(first.equals(await preview({ ...sheet, modelId: "different-934" }))).toBe(true);
});

it("previews use the project parameter and honor a sheet override", async () => {
  const named = edit(sheet, { type: "set_project_parameters", values: { project_name: "Example Library" } });
  const own = { type: "set_sheet_properties", sheetId: "s", fields: { project_name: "Sample Annex" } } as const;
  const project = await preview(named);
  const override = await preview(edit(named, own));
  expect(project.equals(await preview(sheet))).toBe(false);
  expect(override.equals(project)).toBe(false);
  expect(override.equals(await preview(edit(sheet, own)))).toBe(true);
});

it("passes a real host name or a blank to the PDF printer", async () => {
  const names: string[] = [];
  for (const options of [{}, { project: { id: "p", name: "Community Hall" } }, { project: { id: "p" } }]) {
    await exportScriptRequests(sheet, [
      { target: "pdf", label: "Notes", scope: { kind: "sheet", sheetId: "s" } },
      { target: "pdf", label: "Set", scope: { kind: "sheets", sheetIds: ["s"] } },
    ], {
      ...options,
      pdfPrinter(model, jobs, options) {
        names.push(...jobs.map(job => job.input.project.name));
        return printPdfsHere(model, jobs, options);
      },
    });
  }
  expect(names).toEqual(["", "", "Community Hall", "Community Hall", "", ""]);
}, 60_000);
