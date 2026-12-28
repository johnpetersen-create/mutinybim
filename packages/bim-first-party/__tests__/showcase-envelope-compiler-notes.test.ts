/**
 * @jest-environment node
 *
 * Showcase M-303 (#2336): under the envelope schedule, the EnergyPlus compiler
 * notes line says how many notes the compiler has on default values: surfaces
 * on a category default construction, and doors and windows on a default
 * U-factor or SHGC or left off adiabatic surfaces. The line is drawn from the
 * model each time: an edit changes the print and undo restores it exactly. The
 * notes are kept beside the epJSON, so they change nothing the recorded
 * EnergyPlus runs are bound to.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetSceneFor, planCommit, sceneToSvg, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { compileModelToEpJson, extractThermalEnvelopeAndAssumptions } from "@permitzip/bim-pack-thermal";
import { createShowcaseDemoModel } from "../src/seed";

let model: ModelState;
beforeAll(() => {
  installFirstPartyAddOns();
  model = createShowcaseDemoModel("showcase-envelope-compiler-notes");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, "sheet-m303", { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const words = (m: ModelState) => buildSheetSceneFor(m, "sheet-m303", { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
const actor = { id: "m303-test", name: "Compiler notes test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `m303-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase M-303: EnergyPlus compiler notes on default values", () => {
  it("prints how many notes the compiler has, one per reason", () => {
    const notes = extractThermalEnvelopeAndAssumptions(model).compilerNotes;
    expect(notes.map((n) => n.replace(/^EnergyPlus (\w+): \d+ (surface|opening instance)\(s\) /, "$1: ").replace(/\. Element examples: .*$/, ""))).toEqual([
      "constructions: used a category default construction (no usable layer set, material or R or U value)",
      "openings: used the default door U-factor (no usable value)",
      "openings: used the default window U-factor (no usable value)",
      "openings: used the default window SHGC (no usable value)",
      "openings: were left off Adiabatic surfaces, where EnergyPlus takes no door or window",
    ]);
    for (const note of notes) expect(note.split("Element examples: ")[1]!.replace(/ and \d+ more\.$/, "").split(", ").length).toBeLessThanOrEqual(5);
    expect(words(model)).toContain("EnergyPlus compiler notes: 5 (default constructions or door and window values used; listed in the envelope schedule's compiler warnings)");
  });

  it("keeps the notes out of the epJSON the recorded runs are bound to", () => {
    const compiled = compileModelToEpJson(model);
    expect(compiled.jsonText).not.toMatch(/EnergyPlus (constructions|openings):/);
    expect(compiled.surfaceConstructionEvidence.size).toBe(compiled.counts.surfaces);
  });

  it("draws from the model each time: rating the doors drops their note, and undo restores the print exactly", () => {
    const before = print(model);
    const doors = [...new Set(compileModelToEpJson(model).openingDefaults.filter((o) => o.reason === "door-u").map((o) => o.elementId))];
    expect(doors.length).toBeGreaterThan(0);
    const { model: edited, changeset } = commit(model, { type: "set_element_values", elementIds: doors, values: { "architecture.thermal_transmittance": 2.2 } });
    expect(extractThermalEnvelopeAndAssumptions(edited).compilerNotes.some((n) => n.includes("door U-factor"))).toBe(false);
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(words(edited)).toContain("EnergyPlus compiler notes: 4 (");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });
});
