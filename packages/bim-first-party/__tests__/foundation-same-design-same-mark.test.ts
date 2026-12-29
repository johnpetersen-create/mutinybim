/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";

installFirstPartyAddOns();

const BARS = '#6 @ 12" OC EW';
const run = (model: ModelState, command: object): ModelState => withUpgradePolicy(() => true, () => {
  const result = executeCommand(model, command as Command);
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: (model.revision + 1) as Revision };
});
const level = (): ModelState => run({ modelId: "marks", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
const pad = (model: ModelState, id: string, x: number, more: { size?: number; thickness?: number; values?: Record<string, string> } = {}): ModelState =>
  run(model, { type: "create_element", elementId: id, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad", placement: { kind: "point", position: { x, y: 0 } }, size: { widthMm: more.size ?? 1524, depthMm: more.size ?? 1524 }, values: { "struct.footing_thickness_mm": more.thickness ?? 457.2, ...more.values } });
const typeId = (model: ModelState, id: string): string => (model.elements[id] as { typeId: string }).typeId;
const mark = (model: ModelState, id: string): unknown => (model.elements[typeId(model, id)] as unknown as { values: Record<string, unknown> }).values["struct.fnd_mark"];
const scheduled = (model: ModelState, id: string, name: string, bars?: string): ModelState => run(model, {
  type: "create_element_type", typeId: id, name, classId: "struct.foundation_type", forKinds: ["component"],
  values: { "struct.fnd_family": "pad", "struct.fnd_mark": name, "struct.fnd_width_mm": 1524, "struct.fnd_depth_mm": 1524, "struct.footing_thickness_mm": 457.2, "struct.fnd_source": "manual", ...(bars ? { "struct.fnd_bottom_reinf": bars } : {}) },
});

it("takes F5.0 and its bars after they were added to the type", () => {
  let model = pad(level(), "a", 0);
  model = run(model, { type: "set_element_values", elementIds: [typeId(model, "a")], values: { "struct.fnd_bottom_reinf": BARS } });
  model = pad(model, "b", 4000, { values: { "struct.fnd_mark": "F5.0" } });
  expect(typeId(model, "b")).toBe(typeId(model, "a"));
});

it("can select either same-sized design by schedule mark, never by a loose instance mark", () => {
  let model = scheduled(level(), "variant", "F5.0A", '#5 @ 12" OC EW');
  model = scheduled(model, "base", "F5.0", BARS);
  expect(typeId(pad(model, "b", 4000, { values: { "struct.fnd_mark": "F5.0" } }), "b")).toBe("base");
  expect(typeId(pad(model, "v", 4000, { values: { "struct.fnd_mark": " f5.0a " } }), "v")).toBe("variant");
  expect(mark(pad(model, "n", 4000, { values: { mark: "F5.0" } }), "n")).toBe("F5.0B");
  expect(mark(pad(model, "c", 4000, { values: { "struct.fnd_mark": "F5.0", "struct.fnd_bottom_reinf": "#8" } }), "c")).toBe("F5.0B");
  const ambiguous = scheduled(model, "duplicate", "F5.0", BARS);
  expect(mark(pad(ambiguous, "d", 4000, { values: { "struct.fnd_mark": "F5.0" } }), "d")).toBe("F5.0B");
});

it("ignores a difference of rounding", () => {
  const model = pad(pad(level(), "a", 0), "b", 4000, { size: 1524.0000001, thickness: 457.2000001 });
  expect(typeId(model, "b")).toBe(typeId(model, "a"));
});

it("gives a different depth or different bars the next mark", () => {
  const model = scheduled(level(), "base", "F5.0", BARS);
  expect(mark(pad(model, "deep", 4000, { thickness: 609.6 }), "deep")).not.toBe("F5.0");
  expect(mark(pad(model, "bars", 4000, { values: { "struct.fnd_bottom_reinf": '#5 @ 12" OC EW' } }), "bars")).toBe("F5.0A");
});
