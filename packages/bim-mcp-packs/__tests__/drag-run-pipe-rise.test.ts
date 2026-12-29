/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { buildFittingCommand } from "../src/routing/fittings";

beforeAll(() => installFirstPartyAddOns());

function commit(model: ModelState, command: Command): ModelState {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: asRevision(model.revision + 1) };
}

it.each([false, true])("bim_drag_run distinguishes an explicit rise below the point grid from a zero rise (capEnd=%s)", (capEnd) => {
  withUpgradePolicy(() => true, () => {
    const empty: ModelState = { modelId: "pipe-rise", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
    const level = commit(empty, { type: "create_level", levelId: "l", name: "Level 1", elevationMm: 0 });
    const model = commit(level, {
      type: "route_run", idPrefix: "p", levelId: "l", domain: "pipe", capEnd,
      size: { shape: "pipe", nominalMm: 101.6, material: "pvc" }, elevationMm: 900,
      system: { id: "san", kind: "sanitary", name: "Sanitary" }, slopeInPerFt: 0.125,
      points: [{ x: 0, y: 0 }, { x: 6096, y: 0 }],
    });
    const pipe = model.elements["p-s1"];
    if (pipe?.kind !== "run_segment") throw new Error("missing drain");
    const pull = (riseMm: number) => {
      const args = { element_id: pipe.id, end: "end", east_ft: -144 / 304.8, up_ft: riseMm / 304.8 };
      const built = buildFittingCommand("bim_drag_run", args, model, "pipe-pull");
      if (!built.ok) throw new Error(built.message);
      const next = commit(model, built.command);
      const moved = next.elements[pipe.id];
      if (moved?.kind !== "run_segment") throw new Error("missing moved drain");
      expect(moved.end.x).toBe(5952);
      if (capEnd) {
        if (!moved.links.end) throw new Error("missing cap");
        expect(next.elements[moved.links.end.elementId]).toMatchObject({ position: moved.end });
      }
      return moved.end.z;
    };

    // Shortening by 144 mm at 1/8 in/ft raises the end 1.5 mm only for a zero input.
    expect(pull(0)).toBe(pipe.end.z + 1.5);
    expect(pull(0.0001)).toBe(pipe.end.z);
  });
});
