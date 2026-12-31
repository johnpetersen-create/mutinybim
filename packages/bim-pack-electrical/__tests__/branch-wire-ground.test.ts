// SPDX-License-Identifier: Apache-2.0
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { ELECTRICAL_SCRIPT_READS } from "../src/script-reads";
import { builtinFormTemplate, measureElement, type ConductorSet } from "@permitzip/bim-kernel";

function fixture(ratingA: number, conductors?: ConductorSet) {
  const b = referenceDistribution();
  b.place("outlet", "receptacle", { voltage: 120, load_va: 180 });
  b.ok({ type: "create_service_link", linkId: "branch", sourceId: "l1", positions: [1],
    members: [{ elementId: "outlet" }], electrical: { ratingA, ...(conductors ? { conductors } : {}) } });
  const read = ELECTRICAL_SCRIPT_READS.find(row => row.id === "electrical.branch_wire");
  if (!read) throw new Error("Missing electrical.branch_wire");
  return (phaseSize: string, necEdition?: string, linkId = "branch") => read.run(b.head, { linkId, phaseSize, necEdition });
}

test.each(["2020", "2023"])("NEC %s 250.122(B) uses circular mils, not the phase size as the ground", edition => {
  // 60 A copper, 60 C terminals. #4 to #2: 10,380 x 66,360 / 41,740 ≈ 16,503 cmil, rounded up to #8.
  expect(fixture(60)("2", edition)).toMatchObject({
    minimum: "4", tableGround: "10", conductors: { phaseSize: "2", groundSize: "8", material: "cu" },
  });
});

test("a single-pole override keeps both conductors in takeoff without adding a neutral to line-to-line loads", () => {
  const b = referenceDistribution();
  b.place("lamp", "light", { voltage: 120, load_va: 75 });
  b.place("heater", "equip2", { voltage: 208, load_va: 2400 });
  const read = ELECTRICAL_SCRIPT_READS.find(row => row.id === "electrical.branch_wire");
  if (!read) throw new Error("Missing electrical.branch_wire");
  for (const [elementId, positions] of [["lamp", [1]], ["heater", [3, 5]]] as const) {
    const linkId = "branch-" + elementId;
    b.ok({ type: "create_service_link", linkId, sourceId: "l1", positions: [...positions],
      members: [{ elementId }], electrical: { ratingA: 20, lengthFt: 75 } });
    const takeoff = () => measureElement(b.head.elements, b.el(linkId))?.values;
    // Two conductors over 75 ft = 150 ft (45.72 m), plus one 75 ft ground.
    expect(takeoff()?.["qto.conductor_length"]).toBeCloseTo(45.72);
    const wire = read.run(b.head, { linkId, phaseSize: "10", necEdition: "2020" });
    const conductors = { sets: 1, phaseSize: "10", material: "cu", groundSize: "10",
      ...(elementId === "lamp" ? { neutralSize: "10" } : {}) } as const;
    expect(wire).toHaveProperty("conductors", conductors);
    b.ok({ type: "edit_service_link", linkId, electrical: { conductors } });
    expect(takeoff()?.["qto.conductor_length"]).toBeCloseTo(45.72);
    expect(takeoff()?.["qto.ground_length"]).toBeCloseTo(22.86);
  }
});

test("an incomplete single-pole override acquires a full-size neutral", () => {
  expect(fixture(20, { sets: 1, phaseSize: "12", material: "cu", groundSize: "12" })("10", "2020"))
    .toMatchObject({ conductors: { neutralSize: "10" } });
});

test("raises a stale ground and matching neutral while keeping larger independent choices", () => {
  const old = { sets: 1, phaseSize: "12", material: "cu", neutralSize: "12", groundSize: "12" } as const;
  expect(fixture(20, old)("10", "2020")).toMatchObject({ conductors: { neutralSize: "10", groundSize: "10" } });
  expect(fixture(20, { ...old, neutralSize: "6", groundSize: "8" })("10", "2020"))
    .toMatchObject({ conductors: { neutralSize: "6", groundSize: "8" } });
});

test("no invented code, undersized wire, feeder or parallel set", () => {
  const read = fixture(20);
  expect(read("10")).toMatchObject({ refused: expect.stringContaining("NEC edition") });
  expect(read("14", "2020")).toMatchObject({ refused: expect.stringContaining("smaller") });
  expect(read("10", "2020", "f-h1")).toMatchObject({ refused: expect.stringContaining("branch") });
  expect(fixture(20, { sets: 2, phaseSize: "1/0", material: "cu" })("2/0", "2023"))
    .toMatchObject({ refused: expect.stringContaining("parallel") });
});

test("all registered panel variants must agree before inferring a code", () => {
  const b = referenceDistribution();
  b.ok({ type: "create_service_link", linkId: "branch", sourceId: "l1", positions: [1], members: [], electrical: { ratingA: 20 } });
  const panel = (rules: string) => b.ok({ type: "create_view", viewId: rules, viewType: "schedule", name: rules,
    props: { formSchedule: { kind: "panel", elementId: "l1", template: builtinFormTemplate("panel"), rules } } });
  const read = ELECTRICAL_SCRIPT_READS.find(row => row.id === "electrical.branch_wire");
  const result = () => read?.run(b.head, { linkId: "branch", phaseSize: "10" });
  panel("nec-2023-hospital");
  expect(result()).toMatchObject({ edition: "2023" });
  panel("nec-2023-dwelling-optional");
  expect(result()).toMatchObject({ edition: "2023" });
  panel("nec-2020");
  expect(result()).toMatchObject({ refused: expect.stringContaining("NEC edition") });
});

test("open electrical records cannot supply invalid sizes or a guessed material", () => {
  const b = referenceDistribution();
  b.ok({ type: "create_service_link", linkId: "branch", sourceId: "l1", positions: [1], members: [], electrical: { ratingA: 20 } });
  const read = ELECTRICAL_SCRIPT_READS.find(row => row.id === "electrical.branch_wire");
  const branch = b.el("branch");
  if (branch.kind !== "service_link") throw new Error("missing branch");
  const result = (patch: object) => {
    const conductors = { sets: 1, phaseSize: "12", material: "cu", ...patch };
    const link = { ...branch, design: { electrical: { ratingA: 20, conductors } } };
    return read?.run({ ...b.head, elements: { ...b.head.elements, branch: link } }, { linkId: "branch", phaseSize: "10", necEdition: "2023" });
  };
  for (const bad of [{ groundSize: 10 }, { groundSize: "" }, { material: "steel" }, { neutralSize: false }, { phaseSize: 12 }]) {
    expect(result(bad)).toMatchObject({ refused: expect.any(String) });
  }
  expect(result({ neutralSize: "#12" })).toMatchObject({ conductors: { neutralSize: "10" } });
});

test("aluminum, small-conductor limits and kcmil sizes use the same breaker basis as a panel", () => {
  const aluminum = fixture(20, { sets: 1, material: "al", phaseSize: "10" });
  expect(aluminum("#12", "2023")).toMatchObject({ refused: expect.stringContaining("#10") });
  expect(aluminum("8 AWG", "2023")).toMatchObject({ minimum: "10", tableGround: "10", conductors: { groundSize: "8" } });
  expect(fixture(60)("6", "2020")).toMatchObject({ refused: expect.stringContaining("#4") });
  expect(fixture(250)("4/0", "2023")).toMatchObject({ refused: expect.stringContaining("250 kcmil") });
  expect(fixture(250)("500 kcmil", "2023")).toMatchObject({ minimum: "250", tableGround: "4", conductors: { groundSize: "1" } });
});

test("matching wire sizes do not turn a supply-side bonding jumper into an equipment ground", () => {
  const set = { sets: 1, phaseSize: "4", groundSize: "10", material: "cu" } as const;
  expect(fixture(60, { ...set, groundRole: "egc" })("2", "2023"))
    .toMatchObject({ conductors: { groundSize: "8", groundRole: "egc" } });
  expect(fixture(60, { ...set, groundRole: "ssbj" })("2", "2023"))
    .toMatchObject({ refused: expect.stringContaining("bonding jumper") });
});
