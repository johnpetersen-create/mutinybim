/**
 * @jest-environment node
 *
 * NEC 314.16(B) box fill against volumes worked by hand from the per-wire
 * allowances: 18 AWG 1.50, 16 1.75, 14 2.00, 12 2.25, 10 2.50, 8 3.00 and 6 AWG 5.00 in³.
 */
import { builtinCalcRegistry, type CalcRun } from "@permitzip/bim-calc";
import type { BoxFillResult } from "../src";

const registry = builtinCalcRegistry();
/** Every part stated and empty, so each test adds only what it is about. */
const EMPTY = { conductors: [], devices: [], internal_clamps: 0, luminaire_studs: 0, luminaire_hickeys: 0, equipment_grounds: [], terminal_blocks: [] };
type Inputs = Record<string, unknown>;

const ask = (inputs: Inputs, necEdition: "2020" | "2023" = "2023") => registry.run({ calc: "nec.box_fill", inputs, necEdition });
function run(inputs: Inputs, necEdition: "2020" | "2023" = "2023"): CalcRun {
  const r = ask(inputs, necEdition);
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
const fill = (inputs: Inputs, edition?: "2020" | "2023") => run({ box_volume_in3: 100, ...EMPTY, ...inputs }, edition).detail as BoxFillResult;
const volume = (inputs: Inputs, edition?: "2020" | "2023") => fill(inputs, edition).requiredIn3;
const value = (r: CalcRun, key: string) => r.values.find((v) => v.key === key)?.value;

it("matches Minnesota DLI 2023 residential checklist 046 and counts the fifth ground separately", () => {
  const inventory = {
    ...EMPTY, box_volume_in3: 28, conductors: [{ size: "14", count: 8 }], internal_clamps: 1,
    devices: ["Switch", "Receptacle"].map((label) => ({ label, largest_conductor: "14", gangs: 1 })),
  };
  const withGrounds = (count: number) => run({ ...inventory, equipment_grounds: [{ size: "14", count }] });
  const four = withGrounds(4);
  expect(value(four, "required_in3")).toBe(28);
  expect(value(four, "result")).toBe("Within the limit");
  const five = withGrounds(5);
  expect(value(five, "required_in3")).toBe(28.5);
  expect(value(five, "result")).toBe("Over the limit");
});

describe("worked example: a duplex receptacle mid-run in an 18 in³ box", () => {
  // Hand: 4 x 2.25 = 9; device 2 x 2.25 = 4.5; clamps 2.25; two grounds 2.25. Total 18.
  const inputs = { box_volume_in3: 18, ...EMPTY, conductors: [{ size: "#12", count: 4 }], devices: [{ label: "Duplex", largest_conductor: "12 AWG", gangs: 1 }], internal_clamps: 2, equipment_grounds: [{ size: "12", count: 2 }] };

  it("reports each part, and a box filled exactly to its volume is within the limit", () => {
    const r = run(inputs);
    expect(Object.fromEntries(r.values.map((v) => [v.key, v.value]))).toEqual({
      conductors_in3: 9, clamps_in3: 2.25, support_fittings_in3: 0, devices_in3: 4.5, equipment_grounds_in3: 2.25, terminal_blocks_in3: 0,
      required_in3: 18, available_in3: 18, utilization_pct: 100, result: "Within the limit",
    });
    expect(r.issues).toEqual([]);
    for (const v of r.values.filter((x) => x.key.endsWith("_in3"))) expect(v.unit).toBe("in3");
  });

  it("compares before rounding: a shortfall too small to print is still over", () => {
    const r = run({ ...inputs, box_volume_in3: 17.99999 });
    expect(value(r, "utilization_pct")).toBe(100);
    expect(value(r, "result")).toBe("Over the limit");
    expect(r.issues[0]?.severity).toBe("error");
  });

  it("accepts a volume that only misses by a unit conversion's last digit", () => {
    expect(value(run({ ...inputs, box_volume_in3: 18 - 4e-15 }), "result")).toBe("Within the limit");
  });
});

describe("each rule", () => {
  it.each([["18", 1.5], ["16", 1.75], ["14", 2], ["12", 2.25], ["10", 2.5], ["8", 3], ["6", 5]])("one %s AWG conductor takes %f in³", (size, each) => {
    expect(volume({ conductors: [{ size, count: 1 }] })).toBe(each);
  });

  it("a long uncut loop counts twice", () => {
    expect(volume({ conductors: [{ size: "12", count: 2, long_loop: true }] })).toBe(9);
  });

  it("a device goes by its own largest conductor, clamps by the largest in the box", () => {
    // 10 AWG passes through beside a 14 AWG switch: 2 x 2.5 + 2 x 2 + 2 x 2 (device) + 2.5 (clamps) = 15.5.
    expect(volume({ conductors: [{ size: "10", count: 2 }, { size: "14", count: 2 }], devices: [{ label: "Switch", largest_conductor: "14", gangs: 1 }], internal_clamps: 1 })).toBe(15.5);
  });

  it("two straps take two pairs of allowances, and one two-gang device takes the same", () => {
    const conductors = [{ size: "10", count: 3 }];
    const one = { largest_conductor: "10", gangs: 1 };
    expect(volume({ conductors, devices: [{ label: "A", ...one }, { label: "B", ...one }] })).toBe(17.5);
    expect(volume({ conductors, devices: [{ label: "Range outlet", largest_conductor: "10", gangs: 2 }] })).toBe(17.5);
  });

  it("any number of clamps takes one allowance, and an equipment ground can be the largest conductor", () => {
    const conductors = [{ size: "14", count: 1 }];
    expect(volume({ conductors, internal_clamps: 1 })).toBe(4);
    expect(volume({ conductors, internal_clamps: 6 })).toBe(4);
    expect(volume({ conductors, internal_clamps: 1, equipment_grounds: [{ size: "10", count: 1 }] })).toBe(2 + 2.5 + 2.5);
  });

  it("studs and hickeys take one allowance for each kind, not for each piece", () => {
    const conductors = [{ size: "14", count: 1 }];
    expect(volume({ conductors, luminaire_studs: 3 })).toBe(4);
    expect(volume({ conductors, luminaire_studs: 3, luminaire_hickeys: 1 })).toBe(6);
  });

  it.each([[1, 2.25], [4, 2.25], [5, 2.8125], [6, 3.375], [17, 9.5625]])("%i grounds of 12 AWG take %f in³ (one for the first four, a quarter for each more)", (count, in3) => {
    for (const edition of ["2020", "2023"] as const) expect(volume({ equipment_grounds: [{ size: "12", count }] }, edition)).toBe(in3);
  });

  it("mixed grounds all go by the largest", () => {
    expect(volume({ equipment_grounds: [{ size: "14", count: 4 }, { size: "10", count: 1 }] })).toBe(2.5 * 1.25);
  });

  it("a terminal block takes one allowance by its own wire under 2023, and can't be verified under 2020", () => {
    const inputs = { conductors: [{ size: "10", count: 1 }], terminal_blocks: [{ label: "TB-1", largest_conductor: "14" }] };
    expect(volume(inputs)).toBe(4.5);
    expect(fill(inputs, "2020")).toMatchObject({ status: "unverified", requiredIn3: null, unsupported: [expect.stringContaining("NEC 2020 has no volume rule")] });
  });

  it("cites the edition it ran under", () => {
    const cites = (edition: "2020" | "2023") => run({ box_volume_in3: 20, ...EMPTY, conductors: [{ size: "12", count: 1 }] }, edition).citations.map((c) => c.text);
    expect(cites("2023")).toContain("NEC 2023 Table 314.16(B)(1)");
    expect(cites("2020")).toContain("NEC 2020 Table 314.16(B)");
    const none = registry.run({ calc: "nec.box_fill", inputs: {} });
    expect(none).toMatchObject({ ok: false, reason: expect.stringContaining("which NEC edition") });
  });
});

describe("never passes a box it doesn't know enough about", () => {
  const known = { ...EMPTY, conductors: [{ size: "12", count: 2 }] };

  it("keeps a counted stud without reporting a total until hickeys are stated", () => {
    const inputs = { box_volume_in3: 100, ...known, luminaire_studs: 1 };
    const partial = run({ ...inputs, luminaire_hickeys: undefined });
    expect(value(partial, "support_fittings_in3")).toBeNull();
    expect(value(partial, "required_in3")).toBeNull();
    expect(partial.detail).toMatchObject({ countedIn3: 6.75, missing: ["luminaire_hickeys"] });
    expect(value(run(inputs), "support_fittings_in3")).toBe(2.25);
    expect(value(run({ ...inputs, luminaire_hickeys: 1 }), "support_fittings_in3")).toBe(4.5);
  });

  it("withholds largest-wire totals when an unknown size could change them", () => {
    const r = run({ ...known, box_volume_in3: 100, internal_clamps: 1, luminaire_studs: 1, devices: [{ label: "Dimmer", gangs: 1 }] });
    expect(value(r, "clamps_in3")).toBeNull();
    expect(value(r, "support_fittings_in3")).toBeNull();
    expect(value(r, "conductors_in3")).toBe(4.5);
  });

  it.each(["box_volume_in3", ...Object.keys(EMPTY)])("%s left out", (field) => {
    const inputs: Inputs = { box_volume_in3: 100, ...known };
    delete inputs[field];
    const r = run(inputs);
    expect(value(r, "result")).toBe("Not verified");
    expect(value(r, "utilization_pct")).toBeNull();
    expect(r.issues).toEqual([expect.objectContaining({ severity: "error", message: expect.stringContaining(field) })]);
  });

  it("a device or terminal block without its wire size", () => {
    expect(fill({ ...known, devices: [{ label: "Dimmer", gangs: 1 }] })).toMatchObject({ status: "unverified", missing: ['devices "Dimmer" largest_conductor'] });
    expect(fill({ ...known, terminal_blocks: [{ label: "TB-1" }] }).status).toBe("unverified");
  });

  it("shows a part it couldn't size as unknown, not 0, and an empty list as 0", () => {
    // A sized duplex (2 x 2.25 = 4.5 in³) and a dimmer with no wire size: the devices' total isn't known.
    const mixed = run({ box_volume_in3: 100, ...known, devices: [{ label: "Duplex", largest_conductor: "12", gangs: 1 }, { label: "Dimmer", gangs: 1 }] });
    expect(value(mixed, "devices_in3")).toBeNull();
    expect(value(mixed, "required_in3")).toBeNull();
    expect((mixed.detail as BoxFillResult).unknownParts).toEqual(["devices"]);
    // Only the dimmer: still unknown, never 0.
    expect(value(run({ box_volume_in3: 100, ...known, devices: [{ label: "Dimmer", gangs: 1 }] }), "devices_in3")).toBeNull();
    // A terminal block under 2020, which has no rule for it: unknown, though its wire size is given.
    const r2020 = run({ box_volume_in3: 100, ...known, terminal_blocks: [{ label: "TB-1", largest_conductor: "14" }] }, "2020");
    expect(value(r2020, "terminal_blocks_in3")).toBeNull();
    // Clamps with no conductor anywhere to size them by.
    expect(value(run({ box_volume_in3: 100, ...EMPTY, internal_clamps: 1 }), "clamps_in3")).toBeNull();
    // Stated and empty, the parts are 0; the sized parts keep their volumes.
    const plain = run({ box_volume_in3: 100, ...known });
    expect([value(plain, "devices_in3"), value(plain, "terminal_blocks_in3"), value(plain, "conductors_in3")]).toEqual([0, 0, 4.5]);
    expect((plain.detail as BoxFillResult).unknownParts).toEqual([]);
  });

  it("an empty box, or clamps with no wire to size them by", () => {
    expect(fill({}).status).toBe("unverified");
    expect(fill({ internal_clamps: 1 }).status).toBe("unverified");
  });

  it("a conductor larger than 6 AWG anywhere", () => {
    for (const more of [{ conductors: [{ size: "4", count: 1 }] }, { equipment_grounds: [{ size: "4", count: 1 }] }, { devices: [{ label: "Lug", largest_conductor: "1/0", gangs: 1 }] }]) {
      const r = fill({ ...known, ...more });
      expect(r).toMatchObject({ status: "unverified", requiredIn3: null });
      expect(r.unsupported[0]).toContain("314.28");
    }
  });

  it("but still says over when what is known is already too much", () => {
    const r = run({ box_volume_in3: 10, conductors: [{ size: "12", count: 5 }] });
    expect(value(r, "result")).toBe("Over the limit");
    expect(value(r, "required_in3")).toBeNull();
    expect(r.issues[0]?.message).toContain("at least 11.25 in³");
  });

  it.each<[string, Inputs]>([
    ["zero volume", { box_volume_in3: 0 }], ["negative volume", { box_volume_in3: -1 }], ["NaN volume", { box_volume_in3: Number.NaN }], ["infinite volume", { box_volume_in3: Number.POSITIVE_INFINITY }],
    ["a size that doesn't exist", { conductors: [{ size: "13", count: 1 }] }], ["zero wires in a row", { conductors: [{ size: "12", count: 0 }] }], ["half a wire", { conductors: [{ size: "12", count: 1.5 }] }],
    ["a device with no gangs", { devices: [{ label: "A", largest_conductor: "12", gangs: 0 }] }], ["gangs not given", { devices: [{ label: "A", largest_conductor: "12" }] }],
    ["negative clamps", { internal_clamps: -1 }], ["a misspelled field", { grounds: 2 }],
  ])("refuses %s", (_what, bad) => {
    expect(ask({ box_volume_in3: 100, ...known, ...bad }).ok).toBe(false);
  });
});
