/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { showcaseDrivablePartsSheet } from "../../bim-first-party/src/seed/showcase-drivable-parts";
import { showcaseMovesSheet } from "../../bim-first-party/src/seed/showcase-moves";
import { showcasePlayablePartsSheet } from "../../bim-first-party/src/seed/showcase-playable-parts";
import example from "../examples/check-showcase-moves";
import { runScript, sliceModel } from "../src";

// Author a bounded study from the actual sheet commands (not a substitute
// solid or hard-coded answer). The whole-campus test remains a separate gate.
function study(near: boolean): ModelState {
  const initial: ModelState = { modelId: "parked-showcase-study", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const originalTruck = showcaseDrivablePartsSheet().find((c): c is Extract<Command, { type: "place_part" }> => c.type === "place_part" && c.partId === "showcase-drive-truck");
  const parkedRound = showcasePlayablePartsSheet().find((c): c is Extract<Command, { type: "place_part" }> => c.type === "place_part" && c.partId === "showcase-play-trampoline");
  const active = showcaseMovesSheet().filter(c => c.type === "place_part" && !c.partId.endsWith("-stopped") || c.type === "create_element" && !c.elementId.endsWith("-stopped"));
  const mover = active.find((c): c is Extract<Command, { type: "place_part" }> => c.type === "place_part" && c.partId === "showcase-moves-forklift");
  if (!originalTruck?.partType || !parkedRound || !mover) throw Error("Missing actual Showcase authoring commands");
  const commands: readonly Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...active.map(c => c.type === "place_part" && c.partId === mover.partId ? { ...c, partType: originalTruck.partType } : c),
    near ? { ...parkedRound, position: { x: mover.position.x + 3500, y: mover.position.y } } : parkedRound,
  ];
  const result = commands.reduce((m,c) => {
    const outcome = withUpgradePolicy(() => true, () => executeCommand(m,c));
    if (!outcome.ok) throw Error(outcome.error.message);
    return outcome.model;
  }, initial);
  expect(validateModel(result)).toEqual([]);
  return result;
}

it.each([false, true])("reports actual sheet geometry at its parked pose (near=%s), without erasing rail contact", async (near) => {
  const model = study(near);
  const slice = sliceModel(model, { all: true }, [], Object.values(PROTOCOL_FEATURES), {}, {});
  const out = await runScript(example, { slice, scriptHash: "sha256:g451-parked-bounded", values: {} });
  expect(out).toMatchObject({ kind: "edits", steps: 0 });
  const reports = (out.report ?? []).map(r => r.value);
  expect(reports[0]).toMatchObject({ state: "blocked", meets: "RAIL-A" });
  expect(reports[0]).toHaveProperty("afterMm", expect.closeTo(6000, 3));
  expect(reports[3]).toMatchObject({ part: "PLAY-1", grade: "outer",
    reason: "saved-modeled-convex-extrusion-envelope", unresolved: near, contacts: 0 });
}, 120_000);
