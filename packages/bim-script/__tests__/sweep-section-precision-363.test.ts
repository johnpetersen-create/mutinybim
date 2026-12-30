// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
/** A sweep's section keeps the size it was given, on either side of its path, and through save and reopen (#363). */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CREATE_LONG_VALUES_FEATURE, asRevision, canonicalJson, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { SWEEP_KIND, SWEEP_SECTION_KEY, asSweep, sweepSectionSize } from "@permitzip/bim-pack-architecture";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type ScriptDefinition } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();
const { ft, in: inch, mm } = units;
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const fresh = () => new Log({ modelId: "sweep-precision", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
type Len = ReturnType<typeof mm>;

async function sweep(w: Len, h: Len, side: "left" | "right" | "outside" | "inside", features: readonly string[] = FEATURES): Promise<ModelState> {
  const closed = side === "outside" || side === "inside";
  const def: ScriptDefinition = defineScript({ kind: "layout", reads: { levels: true, kinds: [SWEEP_KIND] }, run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.sweep(ctx, { id: "s", level, side, closed, points: closed ? [{ x: ft(0), y: ft(0) }, { x: ft(10), y: ft(0) }, { x: ft(10), y: ft(10) }, { x: ft(0), y: ft(10) }] : [{ x: ft(0), y: ft(0) }, { x: ft(10), y: ft(0) }],
      section: [{ x: mm(0), y: mm(0) }, { x: w, y: mm(0) }, { x: w, y: h }, { x: mm(0), y: h }] });
  } });
  const log = fresh();
  const out = await runScript(def, { slice: sliceModel(log.head, def.manifest.reads, [], features), values: {}, scriptHash: "sha256:sweep-precision" });
  if (out.kind === "edits") for (const batch of out.batches) log.ok(batch);
  return log.head;
}
const sizeOf = (model: ModelState) => {
  const el = model.elements.s, s = el ? asSweep(el) : null;
  if (!s) throw new Error("no sweep");
  return sweepSectionSize(s);
};

it.each(["left", "right", "outside", "inside"] as const)("keeps 6.35 mm and its neighbours, drawn on the %s", async (side) => {
  for (const v of [6.35, 6.349, 6.351, 6.3, 6.4, 12.7, 0.125]) {
    expect(sizeOf(await sweep(mm(v), mm(v), side))).toEqual({ widthMm: v, heightMm: v });
  }
});

it("keeps a size typed in inches, and what it kept survives a save", async () => {
  const model = await sweep(inch(0.25), inch(0.375), "right");
  expect(sizeOf(model)).toEqual({ widthMm: 6.35, heightMm: 9.525 });
  const back = JSON.parse(JSON.stringify(model)) as ModelState;
  expect(sizeOf(back)).toEqual({ widthMm: 6.35, heightMm: 9.525 });
  expect(canonicalJson(back.elements.s)).toBe(canonicalJson(model.elements.s));
});

it("keeps it on a server that only takes short values", async () => {
  expect(sizeOf(await sweep(mm(6.35), mm(6.35), "right", FEATURES.filter((f) => f !== ELEMENTS_CREATE_LONG_VALUES_FEATURE)))).toEqual({ widthMm: 6.35, heightMm: 6.35 });
});

it("keeps it when the command is written by hand, and in a ready-made profile", () => {
  const log = fresh();
  log.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  log.ok({ type: "create_element", elementId: "s", levelId: "L1", kind: SWEEP_KIND, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, values: { [SWEEP_SECTION_KEY]: "0,0;-6.35,0;-6.35,9.525;0,9.525" } });
  expect(sizeOf(log.head)).toEqual({ widthMm: 6.35, heightMm: 9.525 });
  expect(building.trimProfile("band", { projection: inch(0.25), height: inch(1) })[1]?.x.value).toBeCloseTo(0.00635, 9);
});

it("leaves a stored section as it is", () => {
  const log = fresh();
  log.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  log.ok({ type: "create_element", elementId: "s", levelId: "L1", kind: SWEEP_KIND, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, values: { [SWEEP_SECTION_KEY]: "0,0;-6.3,0;-6.3,6.4;0,6.4" } });
  expect(sizeOf(log.head)).toEqual({ widthMm: 6.3, heightMm: 6.4 });
});
