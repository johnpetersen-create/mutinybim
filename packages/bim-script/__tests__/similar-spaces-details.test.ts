/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  asRevision,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type LinkedSurfaceSource,
  type ModelState,
} from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel } from "../src";

function makeModel(): ModelState {
  const els = [
    { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    {
      id: "sp-101",
      version: 1,
      authoredRev: {},
      kind: "space",
      number: "101",
      name: "Office 101",
      levelId: "L1",
      origin: { kind: "drawn" },
      use: { libraryId: "test", useId: "office", name: "Office" },
      ceilingHeightMm: 3000,
      bounds: {
        kind: "outline",
        outline: [
          { x: 0, y: 0 },
          { x: 6000, y: 0 },
          { x: 6000, y: 4000 },
          { x: 0, y: 4000 },
        ],
      },
    },
    {
      id: "sp-102",
      version: 1,
      authoredRev: {},
      kind: "space",
      number: "102",
      name: "Storage 102",
      levelId: "L1",
      origin: { kind: "drawn" },
      use: { libraryId: "test", useId: "storage", name: "Storage" },
      ceilingHeightMm: 3000,
      bounds: {
        kind: "outline",
        outline: [
          { x: 10000, y: 0 },
          { x: 13000, y: 0 },
          { x: 13000, y: 3000 },
          { x: 10000, y: 3000 },
        ],
      },
    },
  ] as unknown as BimElement[];
  let m: ModelState = {
    modelId: "script-similar-test",
    revision: asRevision(1),
    elements: Object.fromEntries(els.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
    if (!res.ok) throw new Error(res.error.message);
    m = res.model;
  };
  apply({ type: "create_view", viewId: "d-1", name: "Curb Detail Alpha", viewType: "detail", props: { discipline: "mechanical", scale: 16 } });
  apply({ type: "add_drawing_item", itemId: "di-1", ownerId: "d-1", shape: "component", points: [{ x: 0, y: 0 }], component: { symbolId: "flow_arrow" }, detailGroup: "grp-a" });
  apply({ type: "add_drawing_item", itemId: "di-2", ownerId: "d-1", shape: "region", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], fill: { pattern: "concrete" }, detailGroup: "grp-a" });
  apply({ type: "create_view", viewId: "d-2", name: "Curb Detail Beta", viewType: "detail", props: { discipline: "mechanical", scale: 16 } });
  apply({ type: "add_drawing_item", itemId: "di-3", ownerId: "d-2", shape: "component", points: [{ x: 0, y: 0 }], component: { symbolId: "flow_arrow" }, detailGroup: "grp-b" });
  apply({ type: "add_drawing_item", itemId: "di-4", ownerId: "d-2", shape: "region", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], fill: { pattern: "concrete" }, detailGroup: "grp-b" });
  return m;
}

const LINKED: readonly LinkedSurfaceSource[] = [
  {
    modelId: "arch-ifc",
    label: "Architect.ifc",
    elements: [
      {
        globalId: "ifc-office-301",
        name: "Linked Office",
        number: "301",
        ifcClass: "IfcSpace",
        kind: "space",
        storey: "Level 1",
        occupancyType: "Office",
        box: [30000, 0, 0, 36000, 4000, 3000],
        footprint: [30000, 0, 36000, 0, 36000, 4000, 30000, 4000],
        footprintSource: "mesh",
      },
    ],
  },
];

describe("building.similarSpaces (linked) and building.similarDetails via runScript", () => {
  const model = makeModel();

  it("compares native and linked IFC rooms when reads.linked and includeLinked are set", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true, linked: true },
      parameters: {},
      run(ctx) {
        ctx.report("similar", building.similarSpaces(ctx, { to: "101", by: { use: 1, area: 1, aspect: 1, ceilingHeight: 1 }, includeLinked: true }));
      },
    });
    const slice = sliceModel(model, { all: true, linked: true }, [], [], {}, { linkedSources: LINKED });
    const out = await runScript(script, { slice, values: {}, scriptHash: "test" });
    if (out.kind !== "edits") throw new Error("expected edits output");
    expect(out.steps).toBe(0);
    const similar = out.report?.[0]?.value as ReturnType<typeof building.similarSpaces>;
    expect(similar.results[0]).toMatchObject({
      number: "301",
      source: "linked",
      linkedModelId: "arch-ifc",
      linkedModelName: "Architect.ifc",
      weighted: 1,
    });
    expect(similar.results[1]).toMatchObject({ number: "102", source: "native" });
  });

  it("refuses includeLinked when reads.linked is not declared", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        building.similarSpaces(ctx, { to: "101", by: { use: 1 }, includeLinked: true });
      },
    });
    const slice = sliceModel(model, { all: true });
    await expect(runScript(script, { slice, values: {}, scriptHash: "test" })).rejects.toThrow(/reads: \{ all: true, linked: true \}/);
  });

  it("resolves building.similarDetails by view name and by detail group name", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        ctx.report("byName", building.similarDetails(ctx, { to: "Curb Detail Alpha", by: { components: 1, discipline: 1, scale: 1 } }));
        ctx.report("byGroup", building.similarDetails(ctx, { to: "grp-a", by: { components: 1 } }));
      },
    });
    const slice = sliceModel(model, { all: true });
    const out = await runScript(script, { slice, values: {}, scriptHash: "test" });
    if (out.kind !== "edits") throw new Error("expected edits output");
    expect(out.steps).toBe(0);
    const byName = out.report?.find((r) => r.label === "byName")?.value as ReturnType<typeof building.similarDetails>;
    expect(byName.results[0]).toMatchObject({ detailId: "d-2", weighted: 1 });
    const byGroup = out.report?.find((r) => r.label === "byGroup")?.value as ReturnType<typeof building.similarDetails>;
    expect(byGroup.results[0]).toMatchObject({ detailId: "group:d-2:grp-b", weighted: 1 });
  });
});
