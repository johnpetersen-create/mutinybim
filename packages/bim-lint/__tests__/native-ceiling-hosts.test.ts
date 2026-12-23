/** @jest-environment node */
import { builtinPartType, CEILINGS_FEATURE, withUpgradePolicy } from "@permitzip/bim-kernel";
import { lintEdit } from "../src";
import { config, engineFor, Model } from "./fixtures";

const rectangle = (x: number, y: number, width: number, depth: number) => [
  { x, y }, { x: x + width, y }, { x: x + width, y: y + depth }, { x, y: y + depth },
];
const panel = { ceilingId: "panel", levelId: "lvl-1", heightMm: 2600, outline: rectangle(0, 0, 6000, 4000) };
const options = { config: config() };
const unhosted = (m: Model) => engineFor(m.head).check(options).filter(f => f.rule === "no-host").flatMap(f => f.elementIds).sort();

it("checks each diffuser against the ceiling at its own point, ignoring holes and exposed areas as hosts", () => {
  const m = new Model();
  withUpgradePolicy(f => f === CEILINGS_FEATURE, () => m.ok({ type: "create_ceiling", ceilings: [
    { ...panel, slope: { directionDeg: 0, pitch: 0.1 }, holes: [rectangle(1500, 1000, 1000, 2000)] },
    { ...panel, ceilingId: "exposed", form: "open_to_structure", outline: rectangle(6000, 0, 2000, 4000) },
  ] }));
  m.placeDiffuser("on-slope", { x: 5000, y: 1000 }, 3100);
  m.placeDiffuser("below-slope", { x: 5000, y: 3000 }, 2600);
  m.placeDiffuser("in-hole", { x: 2000, y: 2000 }, 2800);
  m.placeDiffuser("in-open-area", { x: 7000, y: 2000 }, 2600);
  m.placeDiffuser("outside", { x: 9000, y: 2000 }, 2600);
  expect(unhosted(m)).toEqual(["below-slope", "in-hole", "in-open-area", "outside"]);
});

it("rechecks unchanged terminals when the ceiling alone moves", () => {
  const m = new Model();
  m.placeDiffuser("diffuser", { x: 2000, y: 2000 }, 2600);
  expect(unhosted(m)).toEqual([]);
  withUpgradePolicy(f => f === CEILINGS_FEATURE, () => m.ok({ type: "create_ceiling", ceilings: [panel] }));
  const engine = engineFor(m.head);
  const move = (heightMm: number) => {
    const before = m.head;
    const changedIds = withUpgradePolicy(f => f === CEILINGS_FEATURE, () => m.ok({ type: "edit_ceiling", ceilingId: "panel", heightMm }));
    return lintEdit(engine, { before, after: m.head, changedIds, options, budgetMs: Infinity });
  };
  expect(move(3300).new).toContainEqual(expect.objectContaining({ rule: "no-host", ids: ["diffuser"] }));
  expect(unhosted(m)).toEqual(["diffuser"]);
  expect(move(2600).resolved).toHaveLength(1);
  expect(unhosted(m)).toEqual([]);
});

it("accepts a higher ceiling over a cloud and excludes sidewall registers", () => {
  const m = new Model();
  withUpgradePolicy(f => f === CEILINGS_FEATURE, () => m.ok({ type: "create_ceiling", ceilings: [
    { ...panel, form: "cloud" }, { ...panel, ceilingId: "upper", heightMm: 3300 },
  ] }));
  m.placeDiffuser("upper-terminal", { x: 2000, y: 2000 }, 3300);
  const register = builtinPartType("builtin:sidewall-register-10x6@1")!;
  m.ok({ type: "place_part", partId: "register", typeId: register.id, partType: register.definition,
    levelId: "lvl-1", position: { x: 8000, y: 2000 }, offsetMm: 1800 });
  expect(unhosted(m)).toEqual([]);
});
