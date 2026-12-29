// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, landImport, validateModel, withUpgradePolicy, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource } from "../src";

const empty = (): ModelState => ({ modelId: "pipes-rt", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const input = { referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Pipe heading round trip", disciplines: ["plumbing", "mechanical"] };
const system = { id: "sys-skew", kind: "domestic_cold_water" as const, name: "Skew water" };
const headings = [10, 15, 21.3];
const ids = headings.map((_, i) => `p140-spoke-${i + 1}-s1`);
const route = (idPrefix: string, deg: number, sys: typeof system & { planHeadings?: "any" }, y: number): Command => ({
  type: "route_run", idPrefix, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
  system: sys, elevationMm: 2500, points: [{ x: 0, y }, { x: 6000 * Math.cos(deg * Math.PI / 180), y: y + 6000 * Math.sin(deg * Math.PI / 180) }],
});
let fixture: ReturnType<typeof exportIfc>;

beforeAll(() => {
  installFirstPartyAddOns();
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...headings.map((deg, i) => route(`p140-spoke-${i + 1}`, deg, { ...system, ...(i === 0 ? { planHeadings: "any" as const } : {}) }, i * 4000)),
    route("standard", 0, { ...system, id: "sys-default", name: "Default water" }, 16000),
    route("reset", 0, { ...system, id: "sys-reset", name: "Reset water" }, 20000),
    { type: "set_system_design", systemId: "sys-reset", design: { pipe: { planHeadings: "any" } } },
    { type: "set_system_design", systemId: "sys-reset", design: { pipe: { planHeadings: null } } },
    { type: "route_run", idPrefix: "duct", levelId: "L1", domain: "duct", size: { shape: "rect", width: 300, height: 200 }, system: { id: "sys-duct", kind: "supply_air", name: "Test duct" }, elevationMm: 2600, points: [{ x: 0, y: 24000 }, { x: 6000, y: 24000 }] },
  ];
  const model = withUpgradePolicy(() => true, () => commands.reduce((m, cmd) => {
    const result = executeCommand(m, cmd);
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, empty()));
  expect(validateModel(model)).toEqual([]);
  fixture = exportIfc({ model, project: { id: "8e4b2d17-3c6a-4f95-b0d1-5a7e9c2f4b31", name: "Native skew pipes" }, timeStamp: "2026-12-28T00:00:00Z" });
});

const read = (text: string, feature = true) => withUpgradePolicy(f => feature || f !== "routing:pipe_plan_headings", () => {
  const model = empty();
  const plan = importIfc(text, { model, ...input });
  return { plan, landed: landImport(model, plan.records) };
});
const byGid = (model: ModelState, id: string) => Object.values(model.elements).find(e => "provenance" in e && e.provenance?.ifcGlobalId === fixture.report.globalIds[id]);
const policyOf = (model: ModelState, id: string) => {
  const system = byGid(model, id);
  if (system?.kind !== "mep_system") throw new Error("Missing system " + id);
  return system.design?.pipe?.planHeadings;
};
const markerLine = () => {
  const line = fixture.text.split("\n").find(l => l.includes("IFCPROPERTYSINGLEVALUE('PipePlanHeadings'") && l.includes("'any'"));
  if (!line) throw new Error("Missing any heading property");
  return line;
};

it("exports and lands all three native pipe headings by their stable IFC GlobalIds, keeping explicit standard separate from absent", () => {
  const source = readIfcSource(fixture.text, input);
  expect(source.groups.find(g => g.sourceId === fixture.report.globalIds["sys-skew"])?.stated?.pipePlanHeadings).toBe("any");
  const { landed } = read(fixture.text);
  expect(landed.dropped).toEqual([]);
  expect(landed.dependents).toEqual([]);
  expect(policyOf(landed.model, "sys-skew")).toBe("any");
  expect(policyOf(landed.model, "sys-reset")).toBeNull();
  expect(policyOf(landed.model, "sys-default")).toBeUndefined();
  expect(policyOf(landed.model, "sys-duct")).toBeUndefined();
  const saved = JSON.parse(JSON.stringify(landed.model)) as ModelState;
  expect(validateModel(saved)).toEqual([]);
  ids.forEach((id, i) => {
    const piece = byGid(saved, id) as RunSegment | undefined;
    expect(piece?.kind).toBe("run_segment");
    if (!piece) throw new Error("Missing run");
    const heading = Math.atan2(piece.end.y - piece.start.y, piece.end.x - piece.start.x) * 180 / Math.PI;
    expect(heading).toBeCloseTo(headings[i]!, 3);
    expect(piece.size).toMatchObject({ shape: "pipe", nominalMm: 25.4, material: "copper" });
  });
});

it.each(["missing", "malformed", "duplicate"] as const)("does not opt in from %s marker evidence; all skew pipes remain unlanded", kind => {
  const line = markerLine();
  const ref = line.match(/^#\d+/)?.[0];
  if (!ref) throw new Error("Missing marker ref");
  let text = fixture.text;
  if (kind === "duplicate") {
    const set = text.split("\n").find(l => l.includes("IFCPROPERTYSET(") && l.includes("'MutinyBIM_System'") && new RegExp(`${ref}(?=[,)])`).test(l));
    if (!set) throw new Error("Missing system property set");
    text = text.replace(set, set.replace(new RegExp(`${ref}(?=[,)])`), `${ref},${ref}`));
  } else {
    text = text.replace(line, kind === "missing" ? line.replace("'PipePlanHeadings'", "'UnknownPolicy'") : line.replace("'any'", "'ANY'"));
  }
  const { landed } = read(text);
  for (const id of ids) expect(byGid(landed.model, id)).toBeUndefined();
  expect(policyOf(landed.model, "sys-skew")).toBeUndefined();
  expect(byGid(landed.model, "standard-s1")?.kind).toBe("run_segment");
  expect(landed.dropped).toHaveLength(3);
});

it("old peers refuse raw imported heading-policy records and their dependents instead of silently clearing the field", () => {
  const { plan, landed } = read(fixture.text, false);
  expect(plan.records.find(r => r.kind === "mep_system" && r.name === "Skew water")).toMatchObject({ design: { pipe: { planHeadings: "any" } } });
  expect(landed.dropped.some(d => d.reason.includes("does not store pipe plan headings yet"))).toBe(true);
  for (const id of ids) expect(byGid(landed.model, id)).toBeUndefined();
  expect(byGid(landed.model, "standard-s1")?.kind).toBe("run_segment");
});

it("does not grant any-heading to a non-pipe group with an otherwise exact marker", () => {
  const marker = markerLine().match(/^#\d+/)?.[0];
  const ductKind = fixture.text.split("\n").find(l => l.includes("IFCPROPERTYSINGLEVALUE('Kind'") && l.includes("'supply_air'"))?.match(/^#\d+/)?.[0];
  if (!marker || !ductKind) throw new Error("Missing exported native property");
  const set = fixture.text.split("\n").find(l => l.includes("IFCPROPERTYSET(") && l.includes("'MutinyBIM_System'") && new RegExp(`${ductKind}(?=[,)])`).test(l));
  if (!set) throw new Error("Missing duct group");
  const forged = fixture.text.replace(set, set.replace(new RegExp(`${ductKind}(?=[,)])`), `${ductKind},${marker}`));
  const { landed } = read(forged);
  expect(landed.dropped).toEqual([]);
  expect(policyOf(landed.model, "sys-duct")).toBeUndefined();
  expect(byGid(landed.model, "duct-s1")?.kind).toBe("run_segment");
});

it("does not infer arbitrary headings when the own group policy lacks a stated native kind", () => {
  const marker = markerLine().match(/^#\d+/)?.[0];
  const set = fixture.text.split("\n").find(l => l.includes("IFCPROPERTYSET(") && l.includes("'MutinyBIM_System'") && marker && new RegExp(`${marker}(?=[,)])`).test(l));
  if (!set) throw new Error("Missing opted-in group");
  const kind = fixture.text.split("\n").find(l => l.includes("IFCPROPERTYSINGLEVALUE('Kind'") && /^#\d+/.test(l) && new RegExp(`${l.match(/^#\d+/)?.[0]}(?=[,)])`).test(set));
  if (!kind) throw new Error("Missing stated native kind");
  const { landed } = read(fixture.text.replace(kind, kind.replace("'Kind'", "'UnknownKind'")));
  for (const id of ids) expect(byGid(landed.model, id)).toBeUndefined();
  expect(byGid(landed.model, "standard-s1")?.kind).toBe("run_segment");
});

it("keeps an opted-in gravity system's heading policy whether its separate slope bands are reviewed or not", () => withUpgradePolicy(() => true, () => {
  const slopeBands = [{ maxNominalIn: 2.5, inPerFt: 0.25 }, { maxNominalIn: 12, inPerFt: 0.125 }];
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "route_run", idPrefix: "drain", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50.8, material: "pvc" },
      system: { id: "sys-drain", kind: "sanitary", name: "Skew drain", planHeadings: "any" }, elevationMm: 2500, slopeInPerFt: 0.25,
      points: [{ x: 0, y: 0 }, { x: 6000, y: 1500 }] },
    { type: "set_system_design", systemId: "sys-drain", design: { pipe: { slopes: slopeBands } } },
  ];
  const model = commands.reduce((m, cmd) => {
    const result = executeCommand(m, cmd);
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, empty());
  const out = exportIfc({ model, project: { id: "8e4b2d17-3c6a-4f95-b0d1-5a7e9c2f4b31", name: "Skew drain" }, timeStamp: "2026-12-28T00:00:00Z" });
  const sourceId = out.report.globalIds["sys-drain"];
  if (!sourceId) throw new Error("Missing drain system GlobalId");
  for (const reviewedPipeSlopeGroups of [[], [sourceId]]) {
    const target = empty();
    const plan = importIfc(out.text, { model: target, ...input, reviewedPipeSlopeGroups });
    const landed = landImport(target, plan.records);
    expect(landed.dropped).toEqual([]);
    const sys = Object.values(landed.model.elements).find(r => r.kind === "mep_system" && r.provenance?.ifcGlobalId === sourceId);
    if (sys?.kind !== "mep_system") throw new Error("Missing imported drain system");
    expect(sys.design?.pipe?.planHeadings).toBe("any");
    expect(sys.design?.pipe?.slopes).toEqual(reviewedPipeSlopeGroups.length ? slopeBands : undefined);
    expect(plan.report.pipeSlopeReview?.groups).toEqual([expect.objectContaining({ sourceGroupId: sourceId, status: reviewedPipeSlopeGroups.length ? "planned" : "not_reviewed" })]);
  }
}));
