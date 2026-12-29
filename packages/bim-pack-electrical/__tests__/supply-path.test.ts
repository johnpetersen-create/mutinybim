/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, canonicalJson, readModelSnapshot, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { ELECTRICAL_SCRIPT_READS, modeledSupplyPaths, outageFrom, SUPPLY_FROM_HOST_KEY, type SupplyPathRow } from "../src";
import { Building, distributionType, referenceDistribution, TYPES } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function rows(model: ModelState, sourceId: string, loadIds: string[]): readonly SupplyPathRow[] {
  const report = modeledSupplyPaths(model, { sourceId, loadIds }, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in report) throw Error(report.refused);
  expect(report).toMatchObject({ modelId: model.modelId, revision: model.revision, sourceId, scope: "complete" });
  return report.rows;
}
function paths(model: ModelState, sourceId: string, loadId: string) {
  const answer = rows(model, sourceId, [loadId])[0];
  if (!answer) throw Error("Missing row");
  return answer;
}
function links(row: SupplyPathRow) {
  return row.status === "connected" ? row.steps.flatMap(s => s.kind === "service_link" ? [s.linkId] : []) : null;
}
function radial(): Building {
  const b = new Building();
  b.place("M", "switchboard", { panel_name: "M" });
  for (const id of ["P", "Q", "R"]) b.place(id, "panel480", { panel_name: id });
  b.place("L", "mech3", { voltage: 460, load_va: 9000 });
  b.ok({ type: "create_service_link", linkId: "one", sourceId: "M", positions: [1, 3, 5], members: [{ elementId: "P" }] });
  b.ok({ type: "create_service_link", linkId: "two", sourceId: "M", positions: [2, 4, 6], members: [{ elementId: "Q" }] });
  return b;
}
const branch = (b: Building, sourceId: string) =>
  b.ok({ type: "create_service_link", linkId: "branch", sourceId, positions: [1, 3, 5], members: [{ elementId: "L" }] });

it("rejects a shared feeder in either order for both intermediate and named panels", () => {
  const b = radial();
  branch(b, "P");
  const one = b.el("one"), two = b.el("two"), q = b.el("Q"), m = b.el("M");
  if (one.kind !== "service_link" || two.kind !== "service_link" || q.kind !== "part" || m.kind !== "part") throw Error("bad fixture");
  const { two: removed, ...rest } = b.head.elements;
  expect(removed).toBe(two);
  for (const members of [[...one.members, ...two.members], [...two.members, ...one.members]]) {
    const model = { ...b.head, elements: { ...rest, M: { ...m, feeds: [one.id] }, one: { ...one, role: "feeder" as const, members },
      Q: { ...q, served: { [two.members[0]!.connector]: one.id } } } };
    for (const [source, load] of [["M", "P"], ["M", "Q"], ["M", "L"], ["P", "L"]] as const) {
      expect(paths(model, source, load)).toMatchObject({ status: "unassessed", reason: "inconsistent_link" });
    }
  }
});

it("distinguishes all six native revisions, preserves outage delta, and reopens identical witnesses", () => {
  const b = radial();
  const save = (expected: readonly string[] | null, lost: readonly boolean[]) => {
    b.valid();
    const before = canonicalJson(b.head);
    const answer = paths(b.head, "M", "L");
    expect(links(answer)).toEqual(expected);
    expect(answer.status).toBe(expected ? "connected" : "not_supplied");
    expect(paths(readModelSnapshot(JSON.stringify(b.head), "radial supply test"), "M", "L")).toEqual(answer);
    const faults = [{ linkId: asElementId("one") }, { linkId: asElementId("two") }, { partId: asElementId("M") }] as const;
    expect(faults.map(fault => outageFrom(b.head.elements, fault)?.lost.some(p => p.id === "L"))).toEqual(lost);
    expect(canonicalJson(b.head)).toBe(before);
  };
  save(null, [false, false, false]);
  expect(paths(b.head, "M", "L")).toMatchObject({ status: "not_supplied", stoppedAt: "L", reason: "no_modeled_branch" });
  branch(b, "R"); save(null, [false, false, false]);
  expect(paths(b.head, "M", "L")).toMatchObject({ status: "not_supplied", stoppedAt: "R", reason: "upstream_ends_before_source" });
  b.ok({ type: "edit_service_link", linkId: "branch", sourceId: "P", positions: [1, 3, 5] }); save(["one", "branch"], [true, false, true]);
  expect(paths(b.head, "M", "L")).toMatchObject({ status: "connected", steps: [
    { kind: "service_link", fromPartId: "M", toPartId: "P", sourcePort: "bus", memberPort: "feeder", linkId: "one" },
    { kind: "service_link", fromPartId: "P", toPartId: "L", sourcePort: "bus", memberPort: "power", linkId: "branch" },
  ] });
  b.ok({ type: "edit_service_link", linkId: "branch", sourceId: "Q", positions: [1, 3, 5] }); save(["two", "branch"], [false, true, true]);
  b.ok({ type: "edit_service_link", linkId: "branch", sourceId: "M", positions: [7, 9, 11] }); save(["branch"], [false, false, true]);
  b.ok({ type: "create_service_link", linkId: "three", sourceId: "M", positions: [13, 15, 17], members: [{ elementId: "R" }] });
  b.ok({ type: "edit_service_link", linkId: "branch", sourceId: "R", positions: [1, 3, 5] }); save(["three", "branch"], [false, false, true]);
  expect(outageFrom(b.head.elements, { linkId: asElementId("three") })?.lost.some(p => p.id === "L")).toBe(true);
});

function heads(dualHost = false): Building {
  const b = referenceDistribution();
  const port = TYPES.light.connectors[0];
  if (!port) throw Error("missing fixture port");
  b.ok({ type: "place_part", partId: "rail", typeId: "rail-type", levelId: "lvl-1", position: { x: 20000, y: 5000 }, mark: "TR-1",
    partType: dualHost ? { ...TYPES.light, connectors: [port, { ...port, id: "aux" }] } : TYPES.light, values: { voltage: 120, load_va: 0 } });
  b.ok({ type: "create_service_link", linkId: "c-track", sourceId: "l1", positions: [21], members: [{ elementId: "rail", connector: "power" }] });
  if (dualHost) b.ok({ type: "create_service_link", linkId: "c-aux", sourceId: "l1", positions: [23], members: [{ elementId: "rail", connector: "aux" }] });
  for (const [i, x] of [-600, 600].entries()) withUpgradePolicy(() => true, () => b.ok({
    type: "place_part", partId: "hd-" + i, typeId: "head-type", ...(i === 0 ? { partType: TYPES.light } : {}),
    levelId: "lvl-1", position: { x: 0, y: 0 }, values: { voltage: 120, load_va: 50, [SUPPLY_FROM_HOST_KEY]: true },
    host: { kind: "part", elementId: "rail", at: { x, y: 0 }, heightMm: -50 },
  } as Command));
  return b;
}

it("inherits two seated heads once each, loses witness when unseated, and prefers the direct link", () => {
  const b = heads();
  const check = () => rows(b.head, "mdp", ["hd-0", "hd-1"]);
  const initial = check();
  expect(initial.map(r => links(r))).toEqual([["f-t1", "f-l1", "c-track"], ["f-t1", "f-l1", "c-track"]]);
  expect(initial.map(r => r.status === "connected" ? r.steps.at(-1) : null)).toEqual([
    { kind: "host_supply", hostPartId: "rail", partId: "hd-0", memberPort: "power" },
    { kind: "host_supply", hostPartId: "rail", partId: "hd-1", memberPort: "power" },
  ]);
  expect(rows(readModelSnapshot(JSON.stringify(b.head), "mounted heads"), "mdp", ["hd-0", "hd-1"])).toEqual(initial);
  const moved = withUpgradePolicy(() => true, () => b.ok({ type: "set_part_host", ids: ["hd-0"], seat: false, host: { kind: "part", elementId: "rail", at: { x: -300, y: 0 }, heightMm: -100 } }));
  expect(check()).toMatchObject([{ status: "unassessed", reason: "host_supply_unassessed" }, { status: "connected" }]);
  withUpgradePolicy(() => true, () => b.ok({ type: "undo", revision: moved.revision }));
  const direct = withUpgradePolicy(() => true, () => b.ok({ type: "create_service_link", linkId: "direct", sourceId: "l1", positions: [25], members: [{ elementId: "hd-0" }] }));
  const directRow = check()[0];
  if (!directRow) throw Error("missing direct row");
  expect(links(directRow)).toEqual(["f-t1", "f-l1", "direct"]);
  expect(check()[0]).toMatchObject({ status: "connected", steps: [{ kind: "service_link" }, { kind: "service_link" }, { kind: "service_link", toPartId: "hd-0" }] });
  withUpgradePolicy(() => true, () => b.ok({ type: "undo", revision: direct.revision }));
  expect(check()).toEqual(initial);
  const removed = withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["hd-0"], values: { [SUPPLY_FROM_HOST_KEY]: false } }));
  expect(check()).toMatchObject([{ status: "not_supplied", reason: "no_modeled_branch" }, { status: "connected" }]);
  withUpgradePolicy(() => true, () => b.ok({ type: "undo", revision: removed.revision }));
  expect(check()).toEqual(initial);
});

it("refuses multiple device ports or feeds through a dual rail rather than choosing one", () => {
  const b = heads(true);
  expect(paths(b.head, "mdp", "hd-0")).toMatchObject({ status: "unassessed", reason: "host_supply_unassessed" });
  const port = TYPES.light.connectors[0];
  if (!port) throw Error("missing fixture port");
  withUpgradePolicy(() => true, () => b.ok({ type: "place_part", partId: "dual", typeId: "dual-type", levelId: "lvl-1", position: { x: 0, y: 0 },
    partType: { ...TYPES.light, connectors: [port, { ...port, id: "aux" }] }, values: { voltage: 120, [SUPPLY_FROM_HOST_KEY]: true },
    host: { kind: "part", elementId: "rail", at: { x: 0, y: 0 }, heightMm: -50 } }));
  expect(paths(b.head, "mdp", "dual")).toMatchObject({ status: "unassessed", reason: "ambiguous_input" });
});

it("never follows a generator accessory branch through generator output", () => {
  const b = radial();
  const base = distributionType("Generator, diesel", "150 kW 480Y/277V", 480, "3", 0, 225, "");
  const connector = base.connectors[0];
  if (!connector) throw Error("missing generator connector");
  const generator: PartTypeDefinition = { ...base, connectors: [{ ...connector, id: "heater" }] };
  b.ok({ type: "place_part", partId: "gen", typeId: "type-gen", partType: generator, levelId: "lvl-1", position: { x: 10000, y: 0 }, values: { panel_name: "GEN" } });
  b.ok({ type: "create_service_link", linkId: "gen-out", sourceId: "gen", members: [{ elementId: "R" }] });
  branch(b, "R");
  // The same stored-accessory boundary tested by standby-read: branch to
  // heater, not feeder of generator output. Modify only that synthetic case.
  const source = b.el("M"), gen = b.el("gen"), link = b.el("one");
  if (source.kind !== "part" || gen.kind !== "part" || link.kind !== "service_link") throw Error("bad fixture");
  const accessory = { ...link, id: asElementId("heater-branch"), role: "branch" as const, source: { ...link.source, positions: [7, 9, 11] }, members: [{ elementId: gen.id, connector: "heater" }] };
  const model = { ...b.head, elements: { ...b.head.elements,
    M: { ...source, feeds: [...source.feeds ?? [], accessory.id] },
    gen: { ...gen, served: { ...gen.served, heater: accessory.id } },
    [accessory.id]: accessory,
  } };
  expect(paths(model, "M", "L")).toMatchObject({ status: "unassessed", reason: "generator_accessory_boundary", stoppedAt: "gen" });
  expect(outageFrom(model.elements, { linkId: accessory.id })?.linksDown.map(l => l.id)).toEqual([accessory.id]);
});

it("requires complete scope and rejects ambiguous or broken reciprocal records instead of supplying false zeroes", () => {
  const b = radial(); branch(b, "P");
  const query = { sourceId: "M", loadIds: ["L"] };
  const read = ELECTRICAL_SCRIPT_READS.find(x => x.id === "electrical.supply_path");
  if (!read) throw Error("missing registered read");
  expect(read.run(b.head, query, WHOLE_MODEL_READ_SCOPE)).toEqual(modeledSupplyPaths(b.head, query, WHOLE_MODEL_READ_SCOPE));
  for (const scope of [undefined, { complete: false, holdsAll: () => true }, { complete: true, holdsAll: (kind: string) => kind !== "service_link" }])
    expect(read.run(b.head, query, scope)).toMatchObject({ scope: "incomplete", rows: [{ status: "unassessed", reason: "incomplete_scope" }] });
  expect(paths(b.head, "unknown", "L")).toMatchObject({ status: "unassessed", reason: "source_not_supported" });
  expect(read.run(b.head, { ...query, loadIds: ["L", "L"] }, WHOLE_MODEL_READ_SCOPE)).toMatchObject({ refused: "Give one sourceId and one to 100 distinct loadIds." });
  const p = b.el("P"), load = b.el("L"), one = b.el("one"), source = b.el("M");
  if (p.kind !== "part" || load.kind !== "part" || one.kind !== "service_link" || source.kind !== "part") throw Error("bad fixture");
  const broken = [
    { ...b.head.elements, L: { ...load, served: {} } },
    { ...b.head.elements, P: { ...p, served: {} } },
    { ...b.head.elements, one: { ...one, source: { ...one.source, port: "wrong" } } },
    { ...b.head.elements, M: { ...source, feeds: (source.feeds ?? []).filter(id => id !== "one") } },
    { ...b.head.elements, L: { ...load, levelId: asElementId("missing-level") } },
    { ...b.head.elements, L: { ...load, served: { power: asElementId("missing-link") } } },
  ];
  for (const elements of broken) expect(paths({ ...b.head, elements }, "M", "L").status).toBe("unassessed");
  const cycle = { ...b.head, elements: { ...b.head.elements,
    M: { ...source, feeds: (source.feeds ?? []).filter(id => id !== "one") },
    P: { ...p, feeds: [...p.feeds ?? [], asElementId("one")] },
    one: { ...one, source: { ...one.source, elementId: asElementId("P") } },
  } };
  expect(paths(cycle, "M", "L")).toMatchObject({ status: "unassessed", reason: "cycle" });
});
