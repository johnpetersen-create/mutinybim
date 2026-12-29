// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase G-458 is what `games.fromFindings` makes of two doors on P-109. The
 * seed runs no scripts, so its commands are recorded here: RECORD_FINDING_GAME=1
 * writes them again.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { asRevision, buildViewScene, DEFAULT_SETTINGS, elementsOfKind, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { installedFirstPartyPacks } from "@permitzip/bim-pack";
import { serverProtocol } from "@permitzip/bim-sync";
import { DOOR_CLEARANCE_IDS, showcaseDoorClearance, showcaseDoorClearanceSheet } from "../../bim-first-party/src/seed/showcase-door-clearance";
import { FINDING_GAME_VIEW, findingGameGround, showcaseFindingGameSheet } from "../../bim-first-party/src/seed/showcase-finding-game";
import { RECORDED_FINDING_GAME } from "../../bim-first-party/src/seed/showcase-finding-game.recorded";
import { checks, defineScript, games, runScript, sliceModel, units, type ScriptDefinition } from "../src";

const packs = PackSet.create([...installedFirstPartyPacks()]);
const after = (from: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
  const result = executeCommand(m, command);
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
}, from));
const run = async (script: ScriptDefinition, model: ModelState) => {
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:g458", packs });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return out;
};

const empty: ModelState = { modelId: "g458", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
let doors: ModelState;
beforeAll(() => {
  doors = after(empty, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
  doors = after(doors, showcaseDoorClearance(doors));
  doors = after(doors, showcaseDoorClearanceSheet(doors));
});

const make = defineScript({
  kind: "layout", notes: { publicNote: "Made the Showcase's game from findings." }, reads: { all: true }, parameters: {},
  run(ctx) { ctx.report("Game", games.fromFindings(ctx, { id: FINDING_GAME_VIEW, name: "Mistakes at two doors", level: "Level 1",
    // The stack and its cleanout obstruct the same door. Keep the two
    // intended subjects stable regardless of the ordering of nearby hits.
    pick: f => f.elementIds.includes(DOOR_CLEARANCE_IDS.stack) || f.elementIds.includes(DOOR_CLEARANCE_IDS.sinkInSwing),
    own: [{ about: "P109-C1", why: "This sink cabinet is the first thing anyone sees from the entry." }], apart: units.mm(1500), decoys: 1, timeLimitSeconds: 180 })); },
});

it("records the game the kit makes at P-109's doors", async () => {
  const out = await run(make, after(doors, findingGameGround));
  const commands: unknown = JSON.parse(JSON.stringify(out.batches.flatMap((b) => b.commands)));
  if (process.env.RECORD_FINDING_GAME === "1") {
    writeFileSync(join(__dirname, "../../bim-first-party/src/seed/showcase-finding-game.recorded.ts"), `// SPDX-License-Identifier: Apache-2.0
// Recorded from games.fromFindings by packages/bim-script/__tests__/showcase-finding-game.test.ts. Don't edit it by hand.
import type { Command } from "@permitzip/bim-kernel";

export const RECORDED_FINDING_GAME: readonly Command[] = ${JSON.stringify(commands)};
`);
    return;
  }
  expect(JSON.parse(JSON.stringify(RECORDED_FINDING_GAME))).toEqual(commands);
});

it("prints only what is in its box", () => {
  const far: Command = { type: "create_element", elementId: "far", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 9000 }, { x: 0, y: 9000 }] }, size: { thicknessMm: 150 } };
  const alone = after(doors, showcaseFindingGameSheet());
  const drawn = (model: ModelState) => buildViewScene(model, FINDING_GAME_VIEW).scene.primitives.length;
  expect(drawn(alone)).toBeGreaterThan(100);
  expect(drawn(after(alone, [far]))).toBe(drawn(alone));
});

it("has a stand by each selected P-109 finding and the author's own, and adds no finding", async () => {
  const model = after(doors, showcaseFindingGameSheet());
  const read = defineScript({
    kind: "layout", notes: { publicNote: "Read the game." }, reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.report("Finds", games.finds(ctx, FINDING_GAME_VIEW).flatMap((f) => f.elementIds));
      ctx.report("All", checks.clashes(ctx, { scope: "all" }).flatMap((f) => f.elementIds));
    },
  });
  const report = (await run(read, model)).report ?? [];
  const [finds, all] = ["Finds", "All"].map((label) => report.find((r) => r.label === label)?.value as readonly string[]);
  expect(finds).toEqual(expect.arrayContaining([DOOR_CLEARANCE_IDS.stack, DOOR_CLEARANCE_IDS.sinkInSwing, DOOR_CLEARANCE_IDS.sinkBeside]));
  // The cleanout and the other cabinet remain screened outside the game's selection.
  expect(all).toEqual(expect.arrayContaining([DOOR_CLEARANCE_IDS.stack, "p109-stack-co", DOOR_CLEARANCE_IDS.cabinetInApproach]));
  expect(finds).not.toContain(DOOR_CLEARANCE_IDS.cabinetInApproach);
  const stands = elementsOfKind(model.elements, "part").filter((p) => p.typeId === "games.call-stand").map((p): string => p.id);
  expect(stands).toHaveLength(4);
  expect((all ?? []).filter((id) => stands.includes(id))).toEqual([]);
});
