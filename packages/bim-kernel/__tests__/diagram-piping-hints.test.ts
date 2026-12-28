/**
 * @jest-environment node
 *
 * A piping diagram's viewing corner, floor marks and ceiling levels are saved
 * with the view, and not while a model server from before them is connected
 * (its strict schema would refuse the view).
 */
import { DEFAULT_SETTINGS, DIAGRAM_PIPING_HINTS_FEATURE, asRevision, commandSchema, executeCommand, withUpgradePolicy, type Command, type DiagramHints, type ModelState } from "../src";

const META = { actorId: "test", at: "2026-12-27T00:00:00Z" };
const EMPTY: ModelState = { modelId: "iso", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const create = (hints: DiagramHints): Command => ({ type: "create_view", viewId: "v-iso", name: "Isometric", viewType: "detail", props: { diagram: { kind: "plumbing_isometric", hints } } });
const ALL: DiagramHints = { azimuth: "se", showFloorDatums: true, showCeilingLevels: true };

describe("piping diagram settings", () => {
  it("are saved with the view", () => {
    const res = withUpgradePolicy(() => true, () => executeCommand(EMPTY, create(ALL), META));
    if (!res.ok) throw new Error(JSON.stringify(res));
    const view = res.model.elements["v-iso"];
    expect(view?.kind === "view" && view.props?.diagram?.hints).toEqual(ALL);
  });

  it("refuse a corner that is not one of the four", () => {
    expect(commandSchema.safeParse(create({ azimuth: "north" } as unknown as DiagramHints)).success).toBe(false);
    expect(commandSchema.safeParse(create(ALL)).success).toBe(true);
  });

  it.each(Object.entries(ALL))("%s waits for an updated model server", (key, value) => {
    const older = (hints: DiagramHints) => withUpgradePolicy((f) => f !== DIAGRAM_PIPING_HINTS_FEATURE, () => executeCommand(EMPTY, create(hints), META));
    const res = older({ [key]: value });
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).toContain("older version");
    // The rest of the diagram still saves.
    expect(older({ systemKinds: ["sanitary"] }).ok).toBe(true);
  });
});
