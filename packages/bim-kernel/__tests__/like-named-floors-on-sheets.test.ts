/**
 * @jest-environment node
 *
 * "Level -1" and "Level 1" read the same once simplified, and so do any two names without Latin letters or digits. A
 * plan draws the floor it names exactly, so approvals, question holds and changed sheets must find an object's floor by
 * its exact name too. Fails when the last level with a similar name wins.
 */
import { DEFAULT_SETTINGS, asRevision, buildViewScene, commandSchema, executeCommand, findImpactedSheets, levelOf, sheetMembership, viewShowsQuestion, type BimElement, type ModelState, type Question, type ViewElement } from "../src";

const GLOBAL = { level: "*", zone: "*", discipline: "*" };
const META = { version: 1, authoredRev: {} };
const level = (id: string, name: string, elevationMm: number) => ({ ...META, id, kind: "level", name, elevationMm, partition: GLOBAL });
const wall = (id: string, at: string) => ({ ...META, id, kind: "wall", partition: { level: at, zone: "Z1", discipline: "architecture" }, start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 200, height: 3000, baseOffset: 0 });
const plan = (id: string, at: string, elevationMm: number) => ({ ...META, id, kind: "view", partition: GLOBAL, name: id, viewType: "floor_plan", cropMin: { x: -9000, y: -9000 }, cropMax: { x: 9000, y: 9000 }, props: { scale: 48, level: at, levelElevationMm: elevationMm } });
const modelOf = (records: readonly { readonly id: string }[]) => ({ modelId: "m", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS, elements: Object.fromEntries(records.map((r) => [r.id, r])) }) as unknown as ModelState;
/** Each floor's plan on a sheet of its own. */
const onSheets = (start: ModelState): ModelState =>
  ["lower", "upper"].flatMap((floor, i) => [
    { type: "create_sheet", sheetId: `sheet-${floor}`, number: `A-10${i}`, name: floor },
    { type: "place_viewport", viewportId: `vp-${floor}`, viewId: `plan-${floor}`, sheetId: `sheet-${floor}`, center: { x: 310, y: 285 } },
  ]).reduce((model, command) => {
    const r = executeCommand(model, commandSchema.parse(command));
    if (!r.ok) throw new Error(r.error.message);
    return { ...r.model, revision: asRevision(model.revision + 1) };
  }, start);

describe.each([["Level -1", "Level 1"], ["地下", "一层"]])("%s below %s", (below, above) => {
  const levels = [level("lower", below, -3500), level("upper", above, 0)];
  const rest = [wall("wall-lower", below), wall("wall-upper", above), plan("plan-lower", below, -3500), plan("plan-upper", above, 0)];

  describe.each([["listed upwards", levels], ["listed downwards", [...levels].reverse()]])("%s", (_order, listed) => {
    const model = onSheets(modelOf([...listed, ...rest]));
    const at = (id: string) => model.elements[id] as BimElement;
    const lines = (m: ModelState, view: string) => buildViewScene(m, view).scene.primitives.length;

    it.each(["lower", "upper"])("an object on the %s floor is on that level", (floor) => {
      expect(levelOf(model.elements, at(`wall-${floor}`))?.id).toBe(floor);
    });

    it.each(["lower", "upper"])("the %s wall: the drawing, the question hold, the approver and the changed sheets agree", (floor) => {
      const id = `wall-${floor}`;
      const without = onSheets(modelOf([...listed, ...rest].filter((r) => r.id !== id)));
      const longer = { ...model, revision: asRevision(model.revision + 1), elements: { ...model.elements, [id]: { ...at(id), version: 2, end: { x: 7000, y: 0 } } as unknown as BimElement } };
      const changed = findImpactedSheets(model, longer).map((s) => s.sheetId);
      const answers = ["lower", "upper"].map((f) => ({
        drawn: lines(without, `plan-${f}`) !== lines(model, `plan-${f}`),
        held: viewShowsQuestion(model, at(`plan-${f}`) as ViewElement, { anchor: { elementIds: [id] } } as unknown as Question),
        approved: sheetMembership(model)(at(id)).includes(`sheet-${f}`),
        changed: changed.some((s) => s === `sheet-${f}`),
      }));
      const all = (is: boolean) => ({ drawn: is, held: is, approved: is, changed: is });
      expect(answers).toEqual([all(floor === "lower"), all(floor === "upper")]);
    });
  });
});

describe("other names find their level as before", () => {
  const on = (at: string, ...levels: readonly ReturnType<typeof level>[]) => levelOf(modelOf(levels).elements, wall("w", at) as unknown as BimElement)?.id;

  it("a name spelled another way", () => {
    expect(on("LEVEL 01", level("a", "Level 1", 0), level("b", "Level 2", 3500))).toBe("a");
    expect(on("LEVEL 01", level("a", "Level -1", -3500), level("b", "Level 1", 0))).toBe("b");
  });

  it("a level's id", () => {
    expect(on("lvl_9", level("lvl_9", "Roof", 9000), level("b", "Level 2", 3500))).toBe("lvl_9");
  });

  it("two levels with one name: the last", () => {
    expect(on("Level 1", level("old", "Level 1", 900), level("kept", "Level 1", 0))).toBe("kept");
  });
});
