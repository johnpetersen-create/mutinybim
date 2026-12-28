/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { structural } from "@permitzip/bim-script";
import { apply, edit, floor, IN, read } from "../../bim-pack-structural/__tests__/fixtures/steel-deck";

it("reports stale steel in the saved edit even when only the member, its type or the phase order changed", async () => {
  const saved = await edit(await floor({ holes: [] }), (ctx) => void structural.saveSteelFloor(ctx, "FL2"));
  const id = read(saved, "SF").members.find((m) => m.role === "joist")!.id;
  const member = saved.elements[id];
  if (member?.kind !== "part") throw new Error("missing saved joist");
  const type = saved.elements[member.typeId];
  if (type?.kind !== "part_type") throw new Error("missing joist type");
  const options = { config: DEFAULT_LINT_CONFIG };
  const check = (before: ModelState, command: Command, changedId = id) => {
    const after = apply(before, [command]);
    const engine = new LintEngine();
    engine.build(before, []);
    const stale = () => engine.check(options).filter((f) => f.rule === "struct.cfs_deck_review" && f.subject?.startsWith("saved-stale:"));
    expect(stale()).toEqual([]);
    const block = lintEdit(engine, { before, after, changedIds: [changedId], options, budgetMs: 120_000 });
    expect(block.status).toBe("ok");
    const findings = stale();
    expect(findings).toHaveLength(1);
    expect(block.new).toContainEqual(expect.objectContaining({
      rule: "struct.cfs_deck_review", ids: findings[0]!.elementIds, msg: findings[0]!.message,
    }));
  };
  const later = apply(saved, [{ type: "create_phase", phaseId: "later", name: "Later" }]);
  const rephase = { type: "set_element_phases", ids: [id], phaseCreated: "later" } as Command;
  check(later, rephase);
  const earlier = apply(later, [rephase, { type: "update_phase", phaseId: "later", after: "phase-existing" }]);
  check(earlier, { type: "update_phase", phaseId: "later", after: "phase-new" }, "later");
  check(saved, { type: "set_element_class", elementIds: [id], classId: null });
  check(saved, { type: "delete_elements", ids: [id], policy: "disconnect" });
  check(saved, { type: "move_elements", ids: [id], delta: { x: 0, y: IN } });
  const definition = { ...type.definition, geometry: type.definition.geometry.slice(1) };
  check(saved, { type: "save_part_types", types: [{ typeId: type.id, definition }] }, type.id);
});
