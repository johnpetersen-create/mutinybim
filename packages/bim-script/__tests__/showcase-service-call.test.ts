// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The games and answers on Showcase sheet G-464 are what `games.serviceCall` makes of G-459's two units. The
 * seed runs no scripts, so its commands are recorded here: RECORD_SERVICE_CALLS=1
 * writes them again.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { asRevision, DEFAULT_SETTINGS, executeCommand, simulateWalkGame, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { showcaseLadderSheet, SHOWCASE_LADDER } from "../../bim-first-party/src/seed/showcase-ladder";
import { showcaseServiceSheet, SHOWCASE_SERVICE } from "../../bim-first-party/src/seed/showcase-service";
import { serviceCallGround, SHOWCASE_SERVICE_CALL } from "../../bim-first-party/src/seed/showcase-service-call";
import { RECORDED_SERVICE_ANSWERS, RECORDED_SERVICE_CALLS } from "../../bim-first-party/src/seed/showcase-service-call.recorded";
import { showcaseSiteVehiclesSheet } from "../../bim-first-party/src/seed/showcase-site-vehicles";
import { defineScript, games, runScript, sliceModel, units, type ServiceStep } from "../src";

const { mm } = units, { origin, units: placed } = SHOWCASE_SERVICE, { calls, control, from: truck } = SHOWCASE_SERVICE_CALL;
const [LADDER, , BAG, MOTOR] = SHOWCASE_LADDER.things;
const after = (from: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
  const result = executeCommand(m, command);
  if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
  return result.model;
}, from));
const at = (x: number, y: number) => ({ x: mm(origin.x + x), y: mm(origin.y + y) });

const make = defineScript({
  kind: "layout", notes: { publicNote: "Made the Showcase's service calls." }, reads: { all: true }, parameters: {},
  async run(ctx) {
    const decide = (x: number, y: number, level: string): ServiceStep => ({
      label: "Decide what is wrong", at: { ...at(x, y), level },
      decide: [
        { says: "Low on refrigerant", because: "The pressures read normal. Look at what isn't turning." },
        { says: "The fan motor has failed", right: true, because: "The fan is called for, has power and isn't turning." },
        { says: "The filter is dirty", because: "It is clean. That would slow the air, not stop the fan." },
      ],
    });
    const things = [LADDER, BAG, MOTOR].map(({ id: part, name, hands, kg }) => ({ name, part, hands, kg, ...(part === LADDER.id ? { at: { ...at(truck.x, truck.y - 700), level: "L1" } } : {}) })), from = { ...at(truck.x, truck.y), level: "L1" };
    const one = await games.serviceCall(ctx, {
      id: calls[0], name: "Service RTU-21", intro: "RTU-21 isn't cooling. Find out why, on the roof or at its control by the ground.", from, things,
      ways: [
        { label: "On the roof", needs: [LADDER.name, BAG.name], steps: [
          { label: "Bring the tool bag up to RTU-21", bring: BAG.name, to: { ...at(1200, 3000), level: "L2" } },
          { label: "Open RTU-21", open: placed[0].id, use: "panel" }, decide(5600, 4200, "L2"),
        ] },
        { label: "At its control by the ground", needs: [], steps: [{ label: "Look at TC-21", open: control, use: "cover" }, decide(9200, -500, "L1")] },
      ],
    });
    const two = await games.serviceCall(ctx, {
      id: calls[1], name: "Service RTU-22", intro: "Put a new fan motor in RTU-22.", from, things,
      ways: [{ label: "On the roof", needs: things.map((t) => t.name), steps: [{ label: "Open RTU-22", open: placed[1].id, use: "panel" }, { label: "Bring the motor to it", bring: MOTOR.name, to: { ...at(5600, 3000), level: "L2" } }] }],
    });
    ctx.report("Calls", [one, two].map(({ stops, notChecked, ways }, i) => ({ unit: placed[i]?.mark, stops: stops.map(({ says }) => says), notChecked: notChecked.length, ways })));
  },
});

let ground: ModelState;
beforeAll(() => {
  const empty: ModelState = { modelId: "g459", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  ground = after(empty, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 144 * 25.4 }, ...showcaseSiteVehiclesSheet(), ...showcaseServiceSheet(), ...showcaseLadderSheet(), ...serviceCallGround()]);
});

it("records the games the kit makes of G-459's two units", async () => {
  const out = await runScript(make, { slice: sliceModel(ground, { all: true }, [], serverProtocol().features, {}, { moveLinkInventoryComplete: true }), values: {}, scriptHash: "sha256:g459" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  const answers: unknown = JSON.parse(JSON.stringify(out.report?.[0]?.value));
  expect(answers).toMatchObject([
    { unit: "RTU-21", stops: [], notChecked: 0, ways: [{ possible: true, trips: [[LADDER.name], [BAG.name]] }, { possible: true, trips: [] }] },
    { unit: "RTU-22", stops: [SHOWCASE_SERVICE.says.panel[1]], notChecked: 0, ways: [{ possible: false, trips: [[LADDER.name], [BAG.name, MOTOR.name]] }] },
  ]);
  const commands: unknown = JSON.parse(JSON.stringify(out.batches.flatMap((b) => b.commands)));
  if (process.env.RECORD_SERVICE_CALLS === "1") {
    writeFileSync(join(__dirname, "../../bim-first-party/src/seed/showcase-service-call.recorded.ts"), `// SPDX-License-Identifier: Apache-2.0
// Recorded from games.serviceCall by packages/bim-script/__tests__/showcase-service-call.test.ts. Don't edit it by hand.
import type { Command } from "@permitzip/bim-kernel";

export const RECORDED_SERVICE_CALLS: readonly Command[] = ${JSON.stringify(commands)};

/** What it answered. */
export const RECORDED_SERVICE_ANSWERS: readonly { readonly unit: string; readonly stops: readonly string[]; readonly notChecked: number; readonly ways: readonly { readonly label: string; readonly possible: boolean | null; readonly trips: readonly (readonly string[])[] }[] }[] = ${JSON.stringify(answers)};
`);
    return;
  }
  expect(JSON.parse(JSON.stringify(RECORDED_SERVICE_CALLS))).toEqual(commands);
  expect(RECORDED_SERVICE_ANSWERS).toEqual(answers);
});

it("one can be done and the other can't, as the sheet says", () => {
  const model = after(ground, RECORDED_SERVICE_CALLS);
  const played = calls.map((id) => {
    const view = Object.values(model.elements).find((el) => el.id === id);
    if (view?.kind !== "view" || !view.props?.walkGame) throw new Error(`no game on ${id}`);
    return simulateWalkGame(view.props.walkGame, model.elements);
  });
  expect(played).toMatchObject([{ phase: "complete" }, { phase: "lost", stops: [{ say: SHOWCASE_SERVICE.says.panel[1] }] }]);
});
