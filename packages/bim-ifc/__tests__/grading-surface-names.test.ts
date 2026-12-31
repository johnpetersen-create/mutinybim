/**
 * @jest-environment node
 *
 * A grading surface keeps its name in the file (#258). The exporter named a
 * record by its mark, label, type name or section name; a grading surface
 * stores `name` ("Existing Grade"), so it was written with no Name at all
 * (`$`), and another tool listed it unnamed. A record's own `name` is now
 * read too, after its mark and label.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { exportIfc, readStep } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import civilSite from "../../bim-script/examples/civil-site";
import { text } from "./a13a-ifc-support";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const PROJECT = { id: "2b9d4f61-8c3a-4e07-a5d2-9f1e6c3b8a70", name: "Synthetic grading names" };
const KIND = "civil.grading_surface";

async function civilSiteModel(): Promise<ModelState> {
  const m = new Log({ modelId: "grading-names", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const out = await runScript(civilSite, { slice: sliceModel(m.head, civilSite.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:grading-surface-names" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  for (const batch of out.batches) m.ok(batch);
  return m.head;
}

/** Each grading surface's stored name, and the Name its product carries in the exported file. */
function names(model: ModelState): { readonly want: string; readonly got: string | null }[] {
  const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-01T00:00:00" });
  const file = readStep(out.text);
  const surfaces = Object.values(model.elements).filter((e) => String(e.kind) === KIND);
  expect(surfaces.length).toBeGreaterThan(0);
  return surfaces.map((el) => {
    const guid = out.report.globalIds[el.id];
    const product = [...file.entities.values()].find((e) => e.args[0]?.kind === "string" && text(e, 0) === guid);
    if (!product) throw new Error(`${el.id} was not written`);
    return { want: String(Reflect.get(el, "name")), got: text(product, 2) };
  });
}

describe("exportIfc: a grading surface keeps its name (#258)", () => {
  it("names the civil-site example's surfaces as the model does", async () => {
    const got = names(await civilSiteModel());
    expect(got).toHaveLength(2);
    for (const n of got) expect(n.got).toBe(n.want);
  }, 60_000);

  it("names the showcase's surfaces as the model does", () => {
    const got = names(createShowcaseDemoModel("grading-names-showcase"));
    for (const n of got) {
      expect(n.want).not.toBe("");
      expect(n.got).toBe(n.want);
    }
  }, 120_000);
});
