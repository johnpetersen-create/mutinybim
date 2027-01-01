// SPDX-License-Identifier: Apache-2.0
import { thermal, type ScriptContext } from "../src";

const spec = { spaceId: "hall", caseId: "winter", start: 0, intervals: 2, substeps: 30, maxCellM: 1 };
const mesh = { originM: [1,2,3], dimensionsM: [4,3,3], counts: [4,3,3], cells: 36, blockMeshDict: "private" };
const read = jest.fn(() => ({ mesh }));
const ctx = { edit: jest.fn(), model: { revision: 4, find: () => ({ kind: "space" }) }, read } as unknown as ScriptContext;

it("reuses the native mesh without returning executable inputs or approving a run", () => {
  const plan = thermal.planRoomExchange(ctx, spec);
  expect(read).toHaveBeenCalledWith("mechanical.room-mesh", { spaceId: "hall", maxCellM: 1, maxCells: 50000 });
  expect(plan).toMatchObject({ status: "review", spec, revision: 4, cells: 3600, counts: [16,15,15] });
  expect(JSON.stringify(plan)).not.toContain("private");
});

it("returns a useful refusal on a new model or wrong element without requesting a mesh", () => {
  for (const element of [undefined, { kind: "wall" }]) {
    const request = jest.fn();
    const partial = { edit: jest.fn(), model: { find: () => element }, read: request } as unknown as ScriptContext;
    expect(thermal.planRoomExchange(partial, spec)).toMatchObject({ refused: expect.stringContaining("space ID") });
    expect(request).not.toHaveBeenCalled();
  }
});

it("preserves shell refusals and rejects excessive or malformed requests", () => {
  const invalid = { model: ctx.model, edit: jest.fn(), read: () => ({ refused: "Open wall" }) } as unknown as ScriptContext;
  expect(thermal.planRoomExchange(invalid, spec)).toEqual({ refused: "Open wall" });
  for (const bad of [{ start: -1 }, { intervals: 49 }, { substeps: 0.5 }, { caseId: "" }, { maxCellM: NaN }]) {
    expect(thermal.planRoomExchange(ctx, { ...spec, ...bad })).toHaveProperty("refused");
  }
  read.mockReturnValueOnce({ mesh: { ...mesh, counts: [25,25,25] } });
  expect(thermal.planRoomExchange(ctx, spec)).toHaveProperty("refused");
  read.mockReturnValueOnce({ mesh: { ...mesh, dimensionsM: [101, 3, 3] } });
  expect(thermal.planRoomExchange(ctx, spec)).toMatchObject({ refused: expect.stringContaining("100 m") });
  const extra = { ...spec, approved: true };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/approved/);
});

it("requests a terminal case without accepting solver inputs from the script", () => {
  const plan = thermal.planRoomExchange(ctx, { ...spec, withTerminals: true });
  expect(plan).toMatchObject({ status: "review", spec: { ...spec, withTerminals: true } });
  if ("review" in plan) expect(plan.review.join(" ")).toContain("supply temperatures");
  const extra = { ...spec, terminals: [] };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/terminals/);
  expect(thermal.planRoomExchange(ctx, { ...spec, withTerminals: 1 as unknown as boolean })).toHaveProperty("refused");
});

it("prompts for sampling review and leaves seat selection to the host", () => {
  for (const withTerminals of [false, true]) {
    expect(thermal.planRoomExchange(ctx, { ...spec, withTerminals })).toMatchObject({
      review: expect.arrayContaining([expect.stringContaining("seat locations")]),
    });
  }
  const extra = { ...spec, occupied: { seats: [] } };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/occupied/);
});

it("requires explicit radiant intent without accepting protected clothing inputs", () => {
  const requested = { ...spec, withRadiation: true, withTerminals: true };
  expect(thermal.planRoomExchange(ctx, requested)).toMatchObject({
    spec: requested, review: expect.arrayContaining([expect.stringContaining("clothing")]),
  });
  expect(thermal.planRoomExchange(ctx, { ...spec, withRadiation: "yes" as unknown as boolean })).toHaveProperty("refused");
  const extra = { ...requested, radiation: { clothingSurfaceK: 306 } };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/radiation/);
});

it("requests variable-flow jet review only with terminals", () => {
  const requested = { ...spec, withLiveJets: true, withTerminals: true };
  expect(thermal.planRoomExchange(ctx, requested)).toMatchObject({
    spec: requested, review: expect.arrayContaining([expect.stringContaining("operating points")]),
  });
  expect(thermal.planRoomExchange(ctx, { ...spec, withLiveJets: true })).toHaveProperty("refused");
  const extra = { ...requested, operatingPoints: [] };
  expect(() => thermal.planRoomExchange(ctx, extra)).toThrow(/operatingPoints/);
});

it("plans an ordered closed loop on one clock without disclosing host data", () => {
  const rooms = [{ spaceId: "A", caseId: "first" }, { spaceId: "B", caseId: "second" }] as const;
  const group = { rooms, maxCellM: 1, intervals: 1, start: 0, substeps: 900 };
  read.mockReturnValueOnce({ mesh }).mockReturnValueOnce({ mesh: { ...mesh, originM: [9,2,3] } });
  expect(thermal.planInterzoneExchange(ctx, group)).toMatchObject({
    status: "review", plans: rooms.map(room => ({ spec: { ...room, withTerminals: true, substeps: 900 } })),
  });
  expect(thermal.planInterzoneExchange(ctx, group)).toHaveProperty("refused");
  expect(thermal.planInterzoneExchange(ctx, { ...group, rooms: [rooms[0],rooms[0]] })).toHaveProperty("refused");
  const unsafe = { ...group, rooms: [{ ...rooms[0], approved: true }, rooms[1]] };
  expect(() => thermal.planInterzoneExchange(ctx, unsafe)).toThrow(/approved/);
});

it("plans outdoor air with terminals and leaves the node binding to the operator", () => {
  const request = { ...spec, withTerminals: true, withOutdoorAir: true };
  expect(thermal.planRoomExchange(ctx, request)).toMatchObject({
    spec: request, review: expect.arrayContaining([expect.stringContaining("relief path")]),
  });
  expect(thermal.planRoomExchange(ctx, { ...spec, withOutdoorAir: true })).toHaveProperty("refused");
  expect(() => thermal.planRoomExchange(ctx, { ...request, ...{ outdoorNode: "script" } })).toThrow(/outdoorNode/);
});
