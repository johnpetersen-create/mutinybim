/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { organizationOf, phaseCreatedOf, phaseDemolishedOf, type ModelState } from "@permitzip/bim-kernel";
import { structural } from "@permitzip/bim-script";
import { planCfsDeckSave } from "../src";
import { apply, edit, failure, floor, read, roof } from "./fixtures/steel-deck";

function checkMembers(model: ModelState, set: string, created: string, demolished: string | null) {
  const result = read(model, set);
  expect(result).toMatchObject({ saved: true, stale: false });
  expect(result.members.length).toBeGreaterThan(0);
  const org = organizationOf(model);
  for (const { id } of result.members) {
    const part = model.elements[id]!;
    expect(phaseCreatedOf(org, part)).toBe(created);
    expect(phaseDemolishedOf(org, part)).toBe(demolished);
  }
}

it.each(["phase-existing", "phase-new"])("saves and repairs a %s floor while New is active", async (phaseCreated) => {
  const base = apply(await floor({ holes: [] }), [
    { type: "set_element_phases", ids: ["SF", "FL2"], phaseCreated },
    { type: "create_phase", phaseId: "later", name: "Later" },
  ]);
  expect(organizationOf(base).activePhaseId).toBe("phase-new");
  const save = (model: ModelState) => edit(model, (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
  const saved = await save(base);
  checkMembers(saved, "SF", phaseCreated, null);
  const id = read(saved, "SF").members.find((m) => m.role === "joist")!.id;
  const changed = apply(saved, [{ type: "set_element_phases", ids: [id], phaseCreated: "later" }]);
  expect(read(changed, "SF").stale).toBe(true);
  checkMembers(await save(changed), "SF", phaseCreated, null);
});

it("keeps the later start and earlier demolition of the roof and its framing", async () => {
  const base = apply(await roof(), [
    { type: "create_phase", phaseId: "later", name: "Later" },
    { type: "set_element_phases", ids: ["RF"], phaseCreated: "phase-existing", phaseDemolished: "later" },
    { type: "set_active_phase", phaseId: "later" },
  ]);
  const saved = await edit(base, (ctx) => void structural.saveSteelRoof(ctx, "RF"));
  checkMembers(saved, "SR", "phase-new", "later");
});

it("preserves temporary work and refuses to replace parts when there is no common phase", async () => {
  const base = apply(await floor({ holes: [] }), [
    { type: "set_element_phases", ids: ["SF"], phaseDemolished: "phase-new" },
  ]);
  const saved = await edit(base, (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
  checkMembers(saved, "SF", "phase-new", "phase-new");
  const split = apply(saved, [{ type: "set_element_phases", ids: ["FL2"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" }]);
  expect(planCfsDeckSave(split.elements, split.elements.SF!, "L2")).toMatchObject({ ok: false, reason: expect.stringMatching(/phase/i) });
  expect(await failure(split, (ctx) => void structural.saveSteelFloor(ctx, "FL2"))).toMatch(/phase/i);
});
