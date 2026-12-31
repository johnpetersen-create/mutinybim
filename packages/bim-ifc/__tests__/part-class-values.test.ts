/**
 * @jest-environment node
 *
 * A part's class fields reach the file whatever shape the part has, and a value the file can't hold is named in the report.
 */
import { asElementId, type ModelState } from "@permitzip/bim-kernel";
import { withPackSet } from "@permitzip/bim-kernel/packs";
import { syntheticSiteModel, CIVIL_SET } from "../../bim-pack-civil/__tests__/fixtures/synthetic-site";
import { exportIfc, readStep } from "../src";
import { ofType, ref, refs, text } from "./a13a-ifc-support";

const site = syntheticSiteModel("part-class-values");
const PROJECT = { id: "9d2c4b1a-7e6f-4a5b-9c8d-1e2f3a4b5c6d", name: "Synthetic" };

/** The same model with inlet I1's type drawn as a box, and more values stored on I1. */
function changed({ box = false, values = {} }: { box?: boolean; values?: Record<string, number | string> }): ModelState {
  const inlet = site.elements.I1;
  if (inlet?.kind !== "part") throw new Error("I1 is a part");
  const type = site.elements[inlet.typeId];
  if (type?.kind !== "part_type") throw new Error("I1 has a type");
  const boxed = { ...type, definition: { ...type.definition, geometry: [{ kind: "box" as const, center: [0, 0, 500] as const, size: [600, 600, 1000] as const }] } };
  return { ...site, elements: { ...site.elements, ...(box ? { [type.id]: boxed } : {}), I1: { ...inlet, values: { ...inlet.values, ...values } } } } as ModelState;
}

function write(model: ModelState) {
  return withPackSet(CIVIL_SET, () => {
    const { text: step, report } = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-30T00:00:00" });
    const file = readStep(step);
    const id = [...file.entities.values()].find((e) => text(e, 0) === report.globalIds.I1)?.id ?? -1;
    const storm: Record<string, unknown> = {};
    for (const rel of ofType(file, "IFCRELDEFINESBYPROPERTIES").filter((r) => refs(r, 4).includes(id))) {
      const set = file.entities.get(ref(rel, 5));
      if (!set || text(set, 2) !== "MutinyBIM_StormStructure") continue;
      for (const p of refs(set, 4).map((n) => file.entities.get(n))) storm[text(p, 0) ?? ""] = p?.args[2];
    }
    return { storm, step, warnings: report.warnings, id: report.globalIds.I1 };
  });
}

it("a box-shaped inlet keeps the capacity and elevations a round one does", () => {
  const round = write(changed({}));
  expect(Object.keys(round.storm).sort()).toEqual(["InletCapacity", "InvertElevation", "RimElevation"]);
  const box = write(changed({ box: true }));
  expect(box.storm).toEqual(round.storm);
  expect([...round.warnings, ...box.warnings].filter((w) => w.includes("civil."))).toEqual([]);
});

it.each([{ box: false }, { box: true }])("a value no add-on registers is named in the report, not written (box: $box)", ({ box }) => {
  const out = write(changed({ box, values: { "acme.mystery": "zz-not-in-file" } }));
  expect(out.step).not.toContain("zz-not-in-file");
  expect(out.warnings.filter((w) => w.includes("acme.mystery"))).toEqual([expect.stringContaining("I1")]);
});

it("a part whose type is missing keeps the values its class has, and names the rest", () => {
  const model = changed({ values: { "acme.mystery": "zz-not-in-file" } });
  const inlet = model.elements.I1;
  if (inlet?.kind !== "part") throw new Error("I1 is a part");
  const { [inlet.typeId]: _type, ...elements } = model.elements;
  const out = write({ ...model, elements } as ModelState);
  expect(out.id).toBeDefined();
  expect(out.warnings.filter((w) => w.includes("acme.mystery"))).toEqual([expect.stringContaining("I1")]);
  // Each stored value is in the file or named, never neither.
  const named = out.warnings.filter((w) => w.includes("civil.") && w.includes("is not in the file")).length;
  expect(named + Object.keys(out.storm).length).toBeGreaterThanOrEqual(3);
});

it("reports prototype-like own keys and ignores inherited values", () => {
  const values = Object.fromEntries(["constructor", "toString", "__proto__"].map(key => [key, "unmapped"]));
  const model = changed({ values });
  const part = model.elements.I1;
  if (part?.kind !== "part") throw new Error("I1 is a part");
  const own = Object.assign(Object.create({ "inherited.unknown": "no" }), Object.fromEntries(Object.entries(part.values).filter(([k]) => k !== "__proto__")));
  Object.defineProperty(own, "__proto__", { value: "unmapped", enumerable: true });
  const out = write({ ...model, elements: { ...model.elements, I1: { ...part, values: own } } });
  for (const key of Object.keys(values)) expect(out.warnings.filter(w => w.startsWith(key + " is stored on "))).toHaveLength(1);
  expect(out.warnings.join(" ")).not.toContain("inherited.unknown");
  expect(Object.keys(out.storm)).toHaveLength(3);
});

it("counts every surviving part but samples only five IDs per unknown key", () => {
  const model = changed({ values: { "acme.mystery": "unknown" } });
  const part = model.elements.I1;
  if (part?.kind !== "part") throw new Error("I1 is a part");
  const copies = Object.fromEntries(Array.from({ length: 16 }, (_, i) => {
    const id = asElementId("copy-" + i);
    return [id, { ...part, id, mark: id }];
  }));
  const report = write({ ...model, elements: { ...model.elements, ...copies } });
  expect(report.warnings.filter(w => w.startsWith("acme.mystery is stored on "))).toEqual([
    expect.stringMatching(/^acme\.mystery is stored on 17 parts \((?:[^,]+, ){5}…\)/),
  ]);
});

it("carries a flow rate in the project’s cubic metres per second", () => {
  const out = write(changed({ box: true }));
  const file = readStep(out.step);
  expect(ofType(file, "IFCDERIVEDUNIT").map(u => u.args[1])).toContainEqual({ kind: "enum", value: "VOLUMETRICFLOWRATEUNIT" });
  const property = out.storm.InletCapacity;
  expect(property).toEqual({ kind: "typed", type: "IFCVOLUMETRICFLOWRATEMEASURE", value: { kind: "number", value: expect.closeTo(2.5 * 0.3048 ** 3, 10) } });
});

it.each([{ box: false }, { box: true }])("a handover value the file holds isn't reported as left out, and one it can't hold is (box: $box)", ({ box }) => {
  const out = write(changed({ box, values: { serial_number: "SN-4471", manufacturer: "Sample Works", warranty_start: "not a date", part_number: "PN-1", sku: "SKU-2" } }));
  const left = out.warnings.flatMap((w) => /^(\S+) is stored on /.exec(w)?.[1] ?? []);
  expect(out.step).toContain("SN-4471");
  expect(out.step).toContain("Sample Works");
  // Both are an article number, and the file has room for one.
  expect([out.step.includes("SKU-2"), out.step.includes("PN-1")]).toEqual([true, false]);
  expect(left.sort()).toEqual(["part_number", "warranty_start"]);
});
