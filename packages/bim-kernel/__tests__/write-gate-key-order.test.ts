/**
 * @jest-environment node
 *
 * The model server keeps elements as jsonb, which gives an object's keys back in its own order: the shortest first,
 * then by letter. A value sent back unchanged is still unchanged, so an older app being connected must not refuse it.
 */
import { executeCommand, exampleFloorDrain, PARTS_CONNECTOR_VALUES_FEATURE, PARTS_DATUM_FRAMES_FEATURE, PARTS_SUPPORT_SOLIDS_FEATURE, partTypeFeatureRefusal, withUpgradePolicy, type PartTypeDefinition, type PartTypeElement } from "../src";
import { twoLevels } from "./a13a-fixtures";

/** A value as it comes back from jsonb. */
function stored<T>(value: T): T {
  const read = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(read);
    if (v === null || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)).map(([k, x]) => [k, read(x)]));
  };
  return read(value) as T;
}
const type = (definition: PartTypeDefinition): PartTypeElement => ({ id: "t", kind: "part_type", version: 0, authoredRev: {}, partition: { level: "project", zone: "*", discipline: "plumbing" }, definition }) as unknown as PartTypeElement;
/** What an up-to-date app is told when it saves `next` over `prior` while an app without `feature` is connected. */
const refusal = (feature: string, next: PartTypeDefinition, prior: PartTypeDefinition) =>
  partTypeFeatureRefusal(type(next), type(prior), (f) => f !== feature, "write", () => true);

const { model: _sketched, ...simple } = exampleFloorDrain();
const frame = (name: string, x: number) => ({ name, originMm: [x, 0, 0] as [number, number, number], yawDeg: 0 });

describe("a stored value whose keys come back in another order", () => {
  it("the helper gives a frame's keys in the order jsonb does", () => {
    expect(Object.keys(stored(frame("Axis", 0)))).toEqual(["name", "yawDeg", "originMm"]);
  });

  it("datum frames: taking Outlet off and sending Axis back as it was is allowed; moving or reordering isn't", () => {
    const prior = stored({ ...simple, datumFrames: [frame("Axis", 0), frame("Outlet", 50)] });
    const save = (...datumFrames: ReturnType<typeof frame>[]) => refusal(PARTS_DATUM_FRAMES_FEATURE, { ...simple, datumFrames }, prior);
    expect(save(frame("Axis", 0))).toBeNull();
    expect(save(frame("Axis", 0), frame("Outlet", 50))).toBeNull();
    expect(save(frame("Axis", 1))).toMatch(/can't be saved yet/);
    expect(save(frame("Outlet", 50), frame("Axis", 0))).toMatch(/can't be saved yet/);
  });

  it("support marks: the same solids are allowed; a changed one or another order isn't", () => {
    const body = { kind: "box" as const, center: [0, 0, 0] as [number, number, number], size: [300, 300, 100] as [number, number, number] };
    const rod = { ...body, center: [0, 0, 500] as [number, number, number], size: [10, 10, 900] as [number, number, number], support: true as const };
    const prior = stored({ ...simple, geometry: [body, rod] });
    const save = (geometry: PartTypeDefinition["geometry"]) => refusal(PARTS_SUPPORT_SOLIDS_FEATURE, { ...simple, description: "Renamed", geometry }, prior);
    expect(save([body, rod])).toBeNull();
    expect(save([body, { ...rod, size: [12, 10, 900] }])).toMatch(/can't be saved yet/);
    expect(save([rod, body])).toMatch(/can't be saved yet/);
  });

  it("connector values: a rename is allowed; a changed value isn't", () => {
    const drain = exampleFloorDrain();
    const valued = (flow: number): PartTypeDefinition => ({ ...drain, connectors: drain.connectors.map((c, i) => (i === 0 ? { ...c, values: { "plumbing.slope": 0.02, "plumbing.flow": flow } } : c)) });
    const m = twoLevels("stored-key-order");
    withUpgradePolicy(() => true, () => m.ok({ type: "save_part_types", types: [{ typeId: "t", definition: valued(3) }] }));
    const head = { ...m.head, elements: { ...m.head.elements, t: stored(m.head.elements["t"]) } } as typeof m.head;
    const save = (definition: PartTypeDefinition) => withUpgradePolicy((f) => f !== PARTS_CONNECTOR_VALUES_FEATURE, () => executeCommand(head, { type: "save_part_types", types: [{ typeId: "t", definition }] }), () => true);
    expect(save({ ...valued(3), description: "Renamed" })).toMatchObject({ ok: true });
    expect(save(valued(4))).toMatchObject({ ok: false, error: { message: expect.stringMatching(/values can't be saved yet/) } });
  });
});
