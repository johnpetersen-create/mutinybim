/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { DEFAULT_SETTINGS, asRevision, buildSheetSceneFor, commandSchema, planCommit, type ModelState, type SheetReference, type ViewElement } from "@permitzip/bim-kernel";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { renderSheetPdfWith } from "@permitzip/bim-sheets/pdf-core";
import { DUCT_MM, servicesIfc, type ServicesBody } from "../../../packages/bim-sheets/__tests__/fixtures/services-link-ifc";
import { hostedPlans, scriptPlans } from "../src/ifc-plan-backgrounds";

const allow = async () => true;
const link = (id: string, bytes: number, discipline: "architecture" | "mechanical"): IfcReference => ({
  id, label: id, currentVersionId: `${id}-v1`, disciplines: [discipline], contributor: null,
  adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
  versions: [{ id: `${id}-v1`, number: 1, bytes, fragBytes: 2, fileId: `${id}-file`, originalFileName: `${id}.ifc`, createdAt: "now", suppliedBy: { name: "Test", organization: null } }],
});

/** The hosted plan cutter, its real worker process included, over files held in memory. */
function plansOf(files: Readonly<Record<string, { bytes: Uint8Array; discipline: "architecture" | "mechanical" }>>) {
  const stored = new Map(Object.entries(files).map(([id, f]) => [`${id}-file`, f.bytes]));
  return hostedPlans(async () => Object.entries(files).map(([id, f]) => link(id, f.bytes.byteLength, f.discipline)), {
    find: async (model, id) => {
      const bytes = stored.get(id);
      return bytes ? { id, model_id: model, name: "linked.ifc", category: "ifc", size_bytes: bytes.byteLength, storage_backend_id: "memory", committed: true, audience: "all" } : null;
    },
    open: async (upload) => {
      const bytes = stored.get(upload.id);
      return bytes ? { body: new Blob([Buffer.from(bytes)]).stream(), info: { key: upload.id, sizeBytes: bytes.byteLength, modifiedAt: "2026-12-28T00:00:00.000Z" } } : null;
    },
  }, () => null);
}

const services = (...bodies: ServicesBody[]) => ({ bytes: servicesIfc({ bodies }), discipline: "mechanical" as const });

let seq = 0;
function commit(head: ModelState, command: { readonly type: string } & Record<string, unknown>): ModelState {
  const d = planCommit(head, [], { idempotencyKey: `services-${++seq}`, baseRevision: head.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command: commandSchema.parse(command) }, () => "2026-12-28T00:00:00.000Z");
  if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
  return d.model;
}

function sheetModel(): { model: ModelState; view: ViewElement } {
  let model: ModelState = { modelId: "m-1", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = commit(model, { type: "create_view", viewId: "v-plan", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1" } });
  model = commit(model, { type: "set_view_crop", viewId: "v-plan", crop: { min: { x: -4000, y: -1000 }, max: { x: 9000, y: 8000 } } });
  model = commit(model, { type: "create_sheet", sheetId: "s-1", number: "M-101", name: "Level 1" });
  model = commit(model, { type: "place_viewport", viewportId: "vp", sheetId: "s-1", viewId: "v-plan", center: { x: 400, y: 300 }, scale: 48 });
  const view = model.elements["v-plan"];
  if (view?.kind !== "view") throw new Error("No view");
  return { model, view };
}

async function printedLines(model: ModelState, backgrounds: Record<string, readonly SheetReference[]>): Promise<number> {
  const scene = buildSheetSceneFor(model, "s-1", { projectName: "Services", backgrounds });
  const { bytes } = await renderSheetPdfWith(scene, { title: "M-101", modelRevision: scene.revision, snapshotSha256: "test", renderer: "test" }, null);
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPage(0).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
  return streams.filter((s): s is PDFRawStream => s instanceof PDFRawStream)
    .reduce((n, s) => n + (new TextDecoder().decode(decodePDFRawStream(s).decode()).match(/\sl\s/g) ?? []).length, 0);
}

test("a linked file with only services prints behind a plan, beside the architect's file", async () => {
  const architecture = await readFile(fileURLToPath(new URL("../../../scripts/bim/studio.ifc", import.meta.url)));
  const { model, view } = sheetModel();
  const cut = plansOf({ architecture: { bytes: architecture, discipline: "architecture" }, services: services("extruded", "faceted") });
  const drawn = await scriptPlans(model, [view], cut, allow);
  const plans = (drawn["v-plan"] ?? []).map((r) => r.plan);
  expect(plans.map((p) => p.id)).toEqual(["architecture", "services"]);
  expect(plans[1]?.bounds).toEqual({ min: { x: DUCT_MM.minX, y: DUCT_MM.minY }, max: { x: DUCT_MM.maxX, y: DUCT_MM.maxY } });

  const printed = await printedLines(model, drawn);
  const without = await printedLines(model, { "v-plan": (drawn["v-plan"] ?? []).slice(0, 1) });
  // Its four sides.
  expect(printed - without).toBe(4);
}, 120_000);

test("a services file whose shapes can't be placed is refused by the cut, though its storeys could be listed", async () => {
  const { model, view } = sheetModel();
  await expect(scriptPlans(model, [view], plansOf({ services: services("unreadable") }), allow))
    .rejects.toThrow("Could not verify the linked IFC placement.");
}, 120_000);
