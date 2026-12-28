/**
 * @jest-environment node
 *
 * Showcase sheet G-939 (#2332): two wrapped conical takeoffs, one on a bare trunk and one on a wrapped trunk. The IFC
 * export writes the first tap's insulation as a closed shell and keeps the second's thickness with no shape, naming
 * why on a line of its own. The sheet's blocks read the same answer from the model at each print: an edit to the
 * trunk's wrap changes the print and the export, and undo restores the print exactly.
 */
import {
  buildSheetSceneFor, fittingInsulationShell, planCommit, sceneToSvg, TAP_ON_WRAPPED_TRUNK_REASON, withUpgradePolicy,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { exportIfc, readStep } from "../src";
import { createShowcaseDemoModel } from "../../bim-first-party/src/seed";
import {
  IFC_TAP_INSULATION_BARE_TRUNK, IFC_TAP_INSULATION_REASON_BLOCK, IFC_TAP_INSULATION_SHEET,
  IFC_TAP_INSULATION_SHELL_BLOCK, IFC_TAP_INSULATION_WRAPPED_TRUNK, ifcTapInsulationTap,
} from "../../bim-first-party/src/seed/showcase-ifc-tap-insulation";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-ifc-tap-insulation");
}, 300_000);

const scene = (m: ModelState) => buildSheetSceneFor(m, IFC_TAP_INSULATION_SHEET, { projectName: "Showcase" });
const print = (m: ModelState) => sceneToSvg(scene(m)).replace(/\u00a0/g, " ");
const blockText = (m: ModelState, itemId: string) => {
  const block = (scene(m).textBlocks ?? []).find((b) => b.itemId === itemId);
  if (!block) throw new Error(`${itemId} does not print on G-939`);
  return block.layout.lines.map((l) => l.pieces.map((p) => p.text).join("").trim()).join(" ");
};
const actor = { id: "g939-test", name: "Tap insulation test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g939-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};
const taps = (m: ModelState) => {
  const bare = ifcTapInsulationTap(m, IFC_TAP_INSULATION_BARE_TRUNK), wrapped = ifcTapInsulationTap(m, IFC_TAP_INSULATION_WRAPPED_TRUNK);
  if (!bare || !wrapped) throw new Error("G-939 lost a tap");
  return { bare, wrapped };
};
/** The covering of a fitting in the exported file: its body (null when none) and the fitting's one warning line, if any. */
const exported = (m: ModelState) => {
  const out = exportIfc({ model: m, project: { id: "g939", name: "G-939" }, timeStamp: "2026-12-27T12:00:00" });
  const file = readStep(out.text);
  const coverOf = (id: string) => {
    const guid = out.report.globalIds[id];
    const host = [...file.entities.values()].find((e) => e.args[0]?.kind === "string" && e.args[0].value === guid);
    const rel = [...file.entities.values()].find((e) => e.type === "IFCRELCOVERSBLDGELEMENTS" && e.args[4]?.kind === "ref" && e.args[4].id === host?.id);
    const coverRef = rel?.args[5]?.kind === "list" ? rel.args[5].items[0] : undefined;
    const cover = coverRef?.kind === "ref" ? file.entities.get(coverRef.id) : undefined;
    if (!cover) throw new Error(`${id} has no covering in the file`);
    return { body: cover.args[6]?.kind ?? null, warnings: out.report.warnings.filter((w) => w.startsWith(`${id}: its fitting insulation`)) };
  };
  return { coverOf, warnings: out.report.warnings };
};

describe("Showcase G-939: conical tap insulation in the IFC file", () => {
  it("is one sheet with a plan and a live block per tap", () => {
    const sheet = model.elements[IFC_TAP_INSULATION_SHEET];
    expect(sheet).toMatchObject({ kind: "sheet", number: "G-939" });
    const { bare, wrapped } = taps(model);
    expect([bare.family, wrapped.family]).toEqual(["duct.tap.conical", "duct.tap.conical"]);
    expect(model.elements[IFC_TAP_INSULATION_SHELL_BLOCK]).toMatchObject({ block: { subjectId: bare.id, template: "{ifc_insulation_shell}" } });
    expect(model.elements[IFC_TAP_INSULATION_REASON_BLOCK]).toMatchObject({ block: { subjectId: wrapped.id, template: "{ifc_insulation_shell}" } });
  });

  it("prints the same 25.4 mm wrap in project units with or without a shell, including after reload", () => {
    const { bare, wrapped } = taps(model);
    const elements = { ...model.elements };
    for (const tap of [bare, wrapped]) {
      elements[tap.id] = { ...tap, insulation: { kind: "wrap", thicknessMm: 25.4 } };
    }
    for (const unitSystem of ["metric", "imperial"] as const) {
      const edited = { ...model, elements, settings: { ...model.settings, unitSystem } };
      for (const view of [edited, JSON.parse(JSON.stringify(edited)) as ModelState]) {
        const expected = unitSystem === "metric" ? /25\.4\s*mm wrap/ : /1" wrap/;
        expect(blockText(view, IFC_TAP_INSULATION_SHELL_BLOCK)).toMatch(expected);
        expect(blockText(view, IFC_TAP_INSULATION_REASON_BLOCK)).toMatch(expected);
        expect(blockText(view, IFC_TAP_INSULATION_REASON_BLOCK)).toContain(TAP_ON_WRAPPED_TRUNK_REASON);
      }
    }
  }, 300_000);

  it("prints what the export writes: a shell on the bare trunk's tap, the reason on the wrapped trunk's", () => {
    const { bare, wrapped } = taps(model);
    expect(fittingInsulationShell(model.elements, bare)?.shape).toBe("conical_tap");
    expect(fittingInsulationShell(model.elements, wrapped)?.reason).toBe(TAP_ON_WRAPPED_TRUNK_REASON);
    expect(blockText(model, IFC_TAP_INSULATION_SHELL_BLOCK)).toContain("closed shell around the conical tap");
    expect(blockText(model, IFC_TAP_INSULATION_REASON_BLOCK)).toContain(TAP_ON_WRAPPED_TRUNK_REASON);
    const file = exported(model);
    expect(file.coverOf(bare.id)).toEqual({ body: "ref", warnings: [] });
    expect(file.coverOf(wrapped.id)).toEqual({ body: "null", warnings: [`${wrapped.id}: its fitting insulation is in the file with its thickness but no shape: ${TAP_ON_WRAPPED_TRUNK_REASON}.`] });
    // The old one-line summary for every fitting is gone.
    expect(file.warnings.some((w) => w.includes("a shape around a fitting"))).toBe(false);
  }, 300_000);

  it("draws from the model each time: wrapping the bare trunk changes the print and the export, and undo restores the print exactly", () => {
    const before = print(model);
    const { bare } = taps(model);
    const { model: edited, changeset } = commit(model, { type: "set_run_insulation", elementId: IFC_TAP_INSULATION_BARE_TRUNK, insulation: { kind: "wrap", thicknessMm: 50.8 }, scope: "piece" });
    expect(print(edited)).not.toBe(before);
    expect(blockText(edited, IFC_TAP_INSULATION_SHELL_BLOCK)).toContain(TAP_ON_WRAPPED_TRUNK_REASON);
    expect(exported(edited).coverOf(bare.id).body).toBe("null");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  }, 300_000);
});
