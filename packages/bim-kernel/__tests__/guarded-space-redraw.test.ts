import { DEFAULT_SETTINGS, asRevision, executeCommand, parseCommand, registerEditHook, type Command, type ModelState } from "../src";

type Redraw = Extract<Command, { type: "redraw_spaces_in_region" }>;
const rect = (x: number, y: number, w: number, h: number) =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
function commit(model: ModelState, command: Command): ModelState {
  const got = executeCommand(model, command);
  if (!got.ok) throw new Error(got.error.message);
  return { ...got.model, revision: asRevision(model.revision + 1) };
}
function fixture(modelId: string, scale = 1): ModelState {
  let model: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = commit(model, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  return commit(model, { type: "create_space", spaces: [
    { spaceId: "held", levelId: "L1", number: "01", name: "Held space", outline: rect(0, 0, 2200 * scale, 2400 * scale) },
    { spaceId: "target", levelId: "L1", number: "02", name: "Selected space", outline: rect(2200 * scale, 0, 2500 * scale, 2000 * scale) },
    { spaceId: "outside", levelId: "L1", number: "03", name: "Unselected space", outline: rect(6000 * scale, 0, 2500 * scale, 3000 * scale) },
  ] });
}
function redraw(model: ModelState, scale = 1): Redraw {
  return { type: "redraw_spaces_in_region", modelId: model.modelId, baseRevision: model.revision, levelId: "L1",
    region: { min: { x: 0, y: 0 }, max: { x: 5500 * scale, y: 3000 * scale } }, keepSpaceIds: ["held"],
    spaces: [{ spaceId: "target", outline: rect(2500 * scale, 400 * scale, 2100 * scale, 1900 * scale) }] };
}

test.each([{ id: "office-fitout", scale: 1 }, { id: "technical-workshop", scale: 1.5 }])(
  "changes only the selected drawn outline on $id", ({ id, scale }) => {
    const before = fixture(id, scale);
    const request = redraw(before, scale);
    expect(parseCommand(request).success).toBe(true);
    const got = executeCommand(before, request);
    expect(got).toMatchObject({ ok: true, changedIds: ["target"], removedIds: [], addedConnections: [], removedConnections: [] });
    if (!got.ok) throw new Error(got.error.message);
    expect(got.model.elements["target"]).toMatchObject({ kind: "space", name: "Selected space", bounds: { kind: "outline", outline: request.spaces[0]!.outline } });
    expect(got.model.elements["held"]).toBe(before.elements["held"]);
    expect(got.model.elements["outside"]).toBe(before.elements["outside"]);
    expect(got.model.elements["L1"]).toBe(before.elements["L1"]);
    expect(Object.keys(got.model.elements).sort()).toEqual(Object.keys(before.elements).sort());
  },
);

test("refuses a stale revision, a different model, escaped geometry and a held-space collision", () => {
  const before = fixture("office");
  const request = redraw(before);
  const original = JSON.stringify(before);
  const cases: { command: Redraw; reason: RegExp }[] = [
    { command: { ...request, baseRevision: before.revision - 1 }, reason: /saved revision changed/ },
    { command: { ...request, modelId: "another-office" }, reason: /saved revision changed/ },
    { command: { ...request, spaces: [{ spaceId: "target", outline: rect(4600, 400, 1500, 1900) }] }, reason: /inside the reviewed region/ },
    { command: { ...request, region: { min: { x: 2500, y: 0 }, max: request.region.max } }, reason: /existing and proposed/ },
    { command: { ...request, spaces: [{ spaceId: "target", outline: rect(2100, 400, 2200, 1900) }] }, reason: /overlap the bounds of held/ },
    { command: { ...request, keepSpaceIds: ["target"] }, reason: /separate spaces to redraw and keep/ },
  ];
  for (const { command, reason } of cases) expect(executeCommand(before, command)).toMatchObject({ ok: false, error: { message: expect.stringMatching(reason) } });
  expect(JSON.stringify(before)).toBe(original);
});

test("rejects an incidental native edit-hook mutation outside the selected IDs", () => {
  const before = fixture("scope-test");
  registerEditHook("guarded-redraw-test-dependent-effect", (base, working, touched) => {
    if (base.modelId !== "scope-test" || !touched.some((id) => id === "target")) return;
    const untouched = working["outside"];
    if (untouched?.kind !== "space") return;
    working["outside"] = { ...untouched, name: "Incidental mutation" };
    touched.push(untouched.id);
  });
  const original = JSON.stringify(before);
  expect(executeCommand(before, redraw(before))).toMatchObject({ ok: false, error: { message: expect.stringMatching(/outside the reviewed scope/) } });
  expect(JSON.stringify(before)).toBe(original);
});

test("refuses the whole redraw when the second selected outline escapes", () => {
  const before = fixture("atomic-test");
  const original = JSON.stringify(before);
  const first = redraw(before);
  const two: Redraw = { ...first, region: { min: first.region.min, max: { x: 9000, y: 3600 } },
    spaces: [first.spaces[0]!, { spaceId: "outside", outline: rect(7900, 100, 1800, 3000) }] };
  expect(executeCommand(before, two)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/outside must both fit/) } });
  expect(JSON.stringify(before)).toBe(original);
});
