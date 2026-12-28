/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision, executeCommand, withUpgradePolicy } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SHOWCASE_PLUG_CHECK } from "@permitzip/bim-first-party/seed";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { defineScript, parts, runScript, sliceModel, units } from "../src";
import review from "../examples/equipment-interface-registration";

const base: ModelState = {
  modelId: "synthetic-equipment-registration", revision: 1 as Revision,
  elements: { L2: { id: "L2", version: 1, authoredRev: {}, kind: "level", name: "Level 2", elevationMm: 3048 } as unknown as BimElement },
  connections: [], settings: DEFAULT_SETTINGS,
};
function fixture(boardTurn = 0, hostTurn = 0, hostShift = 0, omitHost = false): ModelState {
  let model = base;
  for (const [id, rotationDeg] of [["equipment", boardTurn], ["host", hostTurn]] as const) {
    if (id === "host" && omitHost) continue;
    const builder = parts.part("Synthetic interface " + id, { category: "generic", type: "Reference" });
    builder.box({ length: units.mm(68), width: units.mm(40), height: units.mm(4) });
    builder.connectorAt({ id: "interface", label: "Outward reference", domain: "electrical", systemKind: "power", shape: "none",
      at: [units.mm(34), units.mm(12), units.mm(2)], facing: [1, 0, 0] });
    const result = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "place_part", partId: id, typeId: id + "-type", partType: builder.build(),
      levelId: "L2", position: { x: 5000 + (id === "host" ? hostShift : 0), y: 4000 }, offsetMm: 10, rotationDeg,
    }));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  return model;
}
const values = { equipment_id: "equipment", equipment_connectors: "interface", host_id: "host", host_connectors: "interface", facing: "same" };
async function report(model: ModelState, args: Partial<typeof values> = {}) {
  const saved = JSON.stringify(model);
  const out = await runScript(review, {
    slice: sliceModel(model, review.manifest.reads, [], Object.values(PROTOCOL_FEATURES)),
    values: { equipment_connectors: "power, network, sensors", host_connectors: "power, network, sensors", equipment_id: "", host_id: "", facing: "same", ...args }, scriptHash: "sha256:" + "a".repeat(64),
  });
  // It only reads.
  expect(JSON.stringify(model)).toBe(saved);
  expect(out).toMatchObject({ kind: "edits", steps: 0, batches: [] });
  return out.report ?? [];
}
const check = async (model: ModelState, args = values) => (await report(model, args))[1]?.value;

beforeAll(() => installFirstPartyAddOns());

test("a plug on its place passes, measured in the model with its level's height", async () => {
  expect(await check(fixture())).toMatchObject({ result: "pass", offByMm: 0, turnedDeg: 0, landsAtMm: [5034, 4012, 3060], belongsAtMm: [5034, 4012, 3060] });
});
test("a board turned around lands 72.111 mm away and faces the other way", async () => {
  expect(await check(fixture(180))).toMatchObject({ result: "fail", offByMm: expect.closeTo(Math.hypot(68, 24), 3), turnedDeg: 180 });
});
test("a plug can be on its place and still face the wrong way, or face the right way and be off", async () => {
  // Turned about the plug itself: the plug stays where it was.
  const turned = fixture(90), part = turned.elements["equipment"];
  if (part?.kind !== "part") throw new Error("Missing equipment");
  const about: ModelState = { ...turned, elements: { ...turned.elements, equipment: { ...part, position: { x: 5000 + 34 + 12, y: 4000 + 12 - 34 } } } };
  expect(await check(about)).toMatchObject({ result: "fail", offByMm: expect.closeTo(0, 5), turnedDeg: expect.closeTo(90, 5) });
  expect(await check(fixture(0, 0, 0.5))).toMatchObject({ result: "fail", offByMm: expect.closeTo(0.5, 5), turnedDeg: 0 });
});
test("turning the board and its box together changes nothing", async () => {
  expect(await check(fixture(180, 180))).toMatchObject({ result: "pass", offByMm: 0, turnedDeg: 0 });
});
test("a missing enclosure, or a distance right on the limit, is unknown", async () => {
  expect(await check(fixture(0, 0, 0, true))).toMatchObject({ result: "unknown", reason: expect.stringContaining("host") });
  expect(await check(fixture(0, 0, 0.1))).toMatchObject({ result: "unknown" });
  expect(await check(fixture(0, 0, 0.09))).toMatchObject({ result: "pass" });
});
test("a saved and reopened copy gives the same answer", async () => {
  const m = fixture(180);
  expect(await report(JSON.parse(JSON.stringify(m)) as ModelState, values)).toEqual(await report(m, values));
});
test("it never pairs a part with itself, or guesses at a connector", async () => {
  expect(await check(fixture(), { ...values, host_id: "equipment" })).toMatchObject({ result: "unknown" });
  expect(await check(fixture(), { ...values, host_connectors: "absent" })).toMatchObject({ result: "unknown" });
  expect(await report(fixture(), { ...values, host_connectors: "interface, interface" })).toMatchObject([{ label: "Nothing checked" }]);
  expect(await report(fixture(), { ...values, equipment_connectors: " , ", host_connectors: "" })).toMatchObject([{ label: "Nothing checked" }]);
});
test("an unsuccessful connector lookup cannot select the first port and pass", async () => {
  const script = defineScript({
    kind: "report", reads: { kinds: ["part", "part_type", "level"] }, parameters: {},
    run(ctx) {
      // An unchecked lookup in a user script can supply undefined at runtime.
      const ports = new Map([["ok", "interface"]]);
      for (const key of ["missing", "ok"]) {
        const from = { partId: "equipment", connectorId: ports.get(key)! };
        const to = { partId: "host", connectorId: "interface" };
        ctx.report(key, parts.connectorFit(ctx, { from, to, facing: "same", within: units.mm(0.1), withinDeg: 1 }));
      }
    },
  });
  const out = await runScript(script, { slice: sliceModel(fixture(), script.manifest.reads), values: {}, scriptHash: "connector-lookup" });
  expect(out.report).toMatchObject([
    { label: "missing", value: { result: "unknown", reason: expect.stringContaining("connector ID") } },
    { label: "ok", value: { result: "pass", turnedDeg: 0 } },
  ]);
});

test("runtime non-number angle tolerances cannot certify connector alignment", async () => {
  const script = defineScript({
    kind: "report", reads: { kinds: ["part", "part_type", "level"] }, parameters: {},
    run(ctx) {
      // Script execution strips types rather than enforcing them. Only a finite number is an angle tolerance.
      const requested: readonly unknown[] = [true, "1", [1], null, 0, 1];
      for (const [i, request] of requested.entries()) {
        ctx.report(String(i), parts.connectorFit(ctx, {
          from: { partId: "equipment", connectorId: "interface" }, to: { partId: "host", connectorId: "interface" },
          facing: "same", within: units.mm(0.1), withinDeg: request as number,
        }));
      }
    },
  });
  const out = await runScript(script, { slice: sliceModel(fixture(), script.manifest.reads), values: {}, scriptHash: "connector-fit-runtime-tolerance" });
  expect(out.report?.map(({ value }) => (value as { result: string }).result)).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown", "pass"]);
});

test("runtime non-number distance measures cannot certify connector alignment", async () => {
  const script = defineScript({
    kind: "report", reads: { kinds: ["part", "part_type", "level"] }, parameters: {},
    run(ctx) {
      const requested: readonly unknown[] = [true, "0.0001", [0.0001], null, 0, 0.0001];
      for (const [i, request] of requested.entries()) {
        ctx.report(String(i), parts.connectorFit(ctx, {
          from: { partId: "equipment", connectorId: "interface" }, to: { partId: "host", connectorId: "interface" },
          facing: "same", within: { kind: "length", value: request as number }, withinDeg: 1,
        }));
      }
    },
  });
  const out = await runScript(script, { slice: sliceModel(fixture(), script.manifest.reads), values: {}, scriptHash: "connector-fit-runtime-distance" });
  expect(out.report?.map(({ value }) => (value as { result: string }).result)).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown", "pass"]);
});

test("a blank keeps its place in the list, and is unknown", async () => {
  const model = fixture(), said = async (equipment_connectors: string, host_connectors: string) =>
    (await report(model, { ...values, equipment_connectors, host_connectors })).slice(1).map(({ label, value }) => [label, (value as { result?: string }).result]);
  // Dropping the blanks would pair the last two and pass both.
  expect(await said("interface,,interface", "interface,interface,")).toEqual([["equipment (blank, number 2)", "unknown"], ["equipment interface", "unknown"], ["equipment interface", "pass"]]);
});
test("a socket that looks back at the plug passes when you say so, and an opening doesn't", async () => {
  const model = fixture(180);
  // Turned around, with the host moved to where the plug went: it lands there and faces it.
  const met: ModelState = { ...model, elements: { ...model.elements, host: { ...model.elements["host"], position: { x: 5000 - 68, y: 4000 - 24 } } as BimElement } };
  expect(await check(met, { ...values, facing: "opposed" })).toMatchObject({ result: "pass", offByMm: 0, turnedDeg: 0 });
  expect(await check(met)).toMatchObject({ result: "fail", offByMm: 0, turnedDeg: 180 });
});
test("with more connectors than a run can list, the count is whole and what fails comes first", async () => {
  const ids = Array.from({ length: 60 }, (_, i) => `p${i}`);
  let model = base;
  for (const id of ["equipment", "host"]) {
    const builder = parts.part("Synthetic row " + id, { category: "generic", type: "Reference" });
    builder.box({ length: units.mm(300), width: units.mm(40), height: units.mm(4) });
    // The last one is 5 mm off its place.
    ids.forEach((port, i) => builder.connectorAt({ id: port, label: port, domain: "electrical", systemKind: "power", shape: "none", at: [units.mm(2 * i + (id === "host" && i === 59 ? 5 : 0)), units.mm(0), units.mm(0)], facing: [1, 0, 0] }));
    const result = withUpgradePolicy(() => true, () => executeCommand(model, { type: "place_part", partId: id, typeId: id + "-type", partType: builder.build(), levelId: "L2", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0 }));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const out = await report(model, { ...values, equipment_connectors: ids.join(","), host_connectors: ids.join(",") });
  expect(out[0]).toMatchObject({ label: "Checked", value: { fail: 1, unknown: 0, pass: 59, allowed: { mm: 0.1, degrees: 1 }, notChecked: expect.stringContaining("wiring") } });
  expect(out[1]).toMatchObject({ label: "equipment p59", value: { result: "fail", offByMm: 5 } });
});
test("one connector whose formula has no value is unknown, and the run still answers for the rest", async () => {
  let model = base;
  for (const [id, n] of [["equipment", 0], ["host", 4]] as const) {
    const builder = parts.part("Synthetic sizes " + id, { category: "generic", type: "Reference" });
    builder.box({ length: units.mm(68), width: units.mm(40), height: units.mm(4) });
    builder.instanceParam("n", { label: "Count", kind: "number", default: 4 });
    for (const [port, x] of [["fixed", units.mm(0)], ["divided", { formula: "100 / n" }]] as const) builder.connectorAt({ id: port, label: port, domain: "electrical", systemKind: "power", shape: "none", at: [x, units.mm(0), units.mm(0)], facing: [1, 0, 0] });
    const result = withUpgradePolicy(() => true, () => executeCommand(model, { type: "place_part", partId: id, typeId: id + "-type", partType: builder.build(), levelId: "L2", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, values: { n } }));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  expect(await report(model, { ...values, equipment_connectors: "fixed,divided", host_connectors: "fixed,divided" })).toMatchObject([
    { label: "Checked", value: { fail: 0, unknown: 1, pass: 1 } },
    { value: { plug: "divided", result: "unknown", reason: expect.stringContaining("Division by zero") } },
    { value: { plug: "fixed", result: "pass" } },
  ]);
  const script = defineScript({
    kind: "report", reads: review.manifest.reads, parameters: {},
    run(ctx) { parts.connectorAt(ctx, "equipment", "missing"); },
  });
  await expect(runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "connector-list" }))
    .rejects.toThrow(/no connector "missing"; its connectors are "fixed", "divided"/);
});
test("each answer names its plug, however long the part's mark is", async () => {
  const model = fixture(), part = model.elements["equipment"];
  const long: ModelState = { ...model, elements: { ...model.elements, equipment: { ...part, mark: "M".repeat(130) } as BimElement } };
  const out = await report(long, { ...values, equipment_connectors: "interface,absent,", host_connectors: "interface,interface,interface" });
  expect(out.slice(1).map(({ value }) => (value as { plug?: string }).plug)).toEqual(["absent", "(blank, number 3)", "interface"]);
});
test("with no parts named and no Showcase, it says to open it", async () => {
  expect(await report(base)).toMatchObject([{ label: "Open Showcase" }]);
});

describe("Showcase sheet G-457", () => {
  const freshShowcase = withShowcaseFixture();
  const [a, b] = SHOWCASE_PLUG_CHECK.pairs;

  it("BOARD-A passes, and BOARD-B's plugs are as far off as the board's own sizes give", async () => {
    const model = freshShowcase(), [checked, ...answers] = await report(model);
    expect(checked).toMatchObject({ label: "Checked", value: { fail: 3, unknown: 0, pass: 3 } });
    // Half a turn puts each plug as far the other side of the middle: twice its own distance from there.
    const off = [[12, 34], [10, 34], [6, 34]].map(([x = 0, y = 0]) => 2 * Math.hypot(x, y));
    expect(answers).toEqual([
      ...SHOWCASE_PLUG_CHECK.connectors.map((id, i) => ({ label: `BOARD-B ${id}`, value: expect.objectContaining({ result: "fail", offByMm: expect.closeTo(off[i] ?? NaN, 3), turnedDeg: 180 }) })),
      ...SHOWCASE_PLUG_CHECK.connectors.map((id) => ({ label: `BOARD-A ${id}`, value: expect.objectContaining({ result: "pass", offByMm: 0, turnedDeg: 0 }) })),
    ]);
    // The one number the sheet's own words give.
    expect(JSON.stringify(model.elements["note-g457-plugs"])).toContain(`BOARD-B's power plug is ${off[0]?.toFixed(1)} mm from its opening`);
  }, 120_000);

  it("says a missing board is unknown, and still checks the other", async () => {
    const { [a.board]: _gone, ...elements } = freshShowcase().elements;
    const out = await report({ ...freshShowcase(), elements });
    expect(out[0]?.value).toMatchObject({ fail: 3, unknown: 3, pass: 0 });
    expect(out[4]).toMatchObject({ label: `${a.board} power`, value: { result: "unknown", reason: expect.stringContaining(a.board) } });
  }, 120_000);

  it("passes once BOARD-B is turned back, as the sheet says", async () => {
    const model = freshShowcase(), part = model.elements[b.board];
    if (part?.kind !== "part") throw new Error("Missing BOARD-B");
    const back: ModelState = { ...model, elements: { ...model.elements, [b.board]: { ...part, rotationDeg: 0 } } };
    expect((await report(back))[0]?.value).toMatchObject({ fail: 0, unknown: 0, pass: 6 });
  }, 120_000);

  it("keeps each part small enough for every reader", () => {
    const types = Object.values(freshShowcase().elements).flatMap((el) => (el.kind === "part_type" && el.definition.familyName === "Plug check" ? [el.definition] : []));
    expect(types).toHaveLength(3);
    for (const { typeName, geometry } of types) expect([typeName, geometry.length <= 64]).toEqual([typeName, true]);
  });

  it("draws each opening round its place, so a plug on it goes through", () => {
    const { elements } = freshShowcase(), placed = elements[a.box], type = placed?.kind === "part" ? elements[placed.typeId] : undefined;
    if (type?.kind !== "part_type") throw new Error("Missing the box");
    for (const { position: [x, y, z], id } of type.definition.connectors) {
      // No solid of the box has the middle of an opening in it, a hair into the wall from the place.
      const inWall = Number(y) + Math.sign(Number(y)) * 1;
      const hit = type.definition.geometry.filter((s) => s.kind === "box" && [Number(x), inWall, Number(z)].every((v, k) => Math.abs(v - Number(s.center[k])) < Number(s.size[k]) / 2));
      expect([id, hit]).toEqual([id, []]);
    }
  });
});
