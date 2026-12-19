/**
 * @jest-environment node
 *
 * A swept trim profile (`architecture.sweep`) leaves exportIfc as an
 * IfcCovering MOLDING with the body the 3D view draws. Built from the
 * mediterranean-facade example.
 */
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { runScript, sliceModel, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { danglingReferences, exportIfc, readStep, type ReadEntity, type StepFile } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import mediterraneanFacade from "../../bim-script/examples/mediterranean-facade";
import { ref, refs, text } from "./a13a-ifc-support";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const PROJECT = { id: "6f1d2c3b-4a59-4e87-9b10-2c3d4e5f6a7b", name: "Synthetic examples" };
const TIME_STAMP = "2026-12-18T00:00:00";

async function build(def: ScriptDefinition): Promise<ModelState> {
  const m = new Log({ modelId: "examples", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:sweep-export" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  for (const batch of out.batches) m.ok(batch);
  return m.head;
}

const ofKind = (model: ModelState, kind: string) => Object.values(model.elements).filter((e: BimElement) => e.kind === kind);

function get(file: StepFile, id: number): ReadEntity {
  const e = file.entities.get(id);
  if (!e) throw new Error(`no entity #${id}`);
  return e;
}

describe("exportIfc: swept trim", () => {
  it("writes each sweep as an IfcCovering MOLDING with a body, and nothing dangles", async () => {
    const model = await build(mediterraneanFacade);
    const sweeps = ofKind(model, "architecture.sweep");
    expect(sweeps).toHaveLength(3);

    const out = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
    const file = readStep(out.text);
    expect(danglingReferences(file)).toEqual([]);
    for (const sweep of sweeps) {
      const guid = out.report.globalIds[sweep.id];
      const e = [...file.entities.values()].find((x) => x.args[0]?.kind === "string" && x.args[0].value === guid);
      if (!e) throw new Error(`no entity for ${sweep.id}`);
      expect(e.type).toBe("IFCCOVERING");
      expect(text(e, 8)).toBe("MOLDING");
      // A product definition shape with at least one representation holding at least one item.
      const reps = refs(get(file, ref(e, 6)), 2);
      expect(reps.length).toBeGreaterThan(0);
      expect(refs(get(file, reps[0]!), 3).length).toBeGreaterThan(0);
    }
    const shapeless = out.report.warnings.filter((w) => sweeps.some((s) => String(w).includes(s.id)));
    expect(shapeless).toEqual([]);
  });
});
