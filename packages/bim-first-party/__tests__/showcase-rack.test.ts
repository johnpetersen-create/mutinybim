/** @jest-environment node */
import { partConnector, executeCommand, localBounds, materialOf, partTypeDefinitionSchema, partTypeImportReport, partTypeIssues, resolveConnectors, resolveGeometry } from "@permitzip/bim-kernel";
import { RACK_FIBER, RACK_RPP, RACK_TAP, RACK_XFMR } from "../src/seed/showcase-rack-distribution";
import { createShowcaseDemoModel } from "../src/seed";
import { DC_GENERATOR_2MW, DC_SERVER_RACK_42U, DC_SWITCHBOARD_4000A, DC_UPS_1000KVA } from "../src/seed/showcase-data-hall-parts";

test("AR3150 sheet dimensions, moving rail positions and loads are independent of project access", () => {
  for (const { definition } of [DC_SERVER_RACK_42U, DC_SWITCHBOARD_4000A, DC_UPS_1000KVA, DC_GENERATOR_2MW, RACK_FIBER, RACK_RPP, RACK_TAP, RACK_XFMR]) {
    partTypeDefinitionSchema.parse(definition);
    expect(partTypeIssues(definition)).toEqual([]);
    expect(partTypeImportReport(definition).problems).toEqual([]);
  }
  const d = DC_SERVER_RACK_42U.definition;
  expect(d.typeValues.cut_sheet).toContain("/AR3150");
  expect(d.typeValues.pdu_sheet).toContain("/AP8866");
  for (const depth of [261.9, 740, 914.9]) {
    const sized = { ...d, typeValues: { ...d.typeValues, it_load_kw: 16, mounting_depth: depth } };
    const shapes = resolveGeometry(sized);
    const bounds = localBounds(shapes);
    expect(bounds.min).toEqual([-375, -535, 0]);
    expect(bounds.max[2]).toBeCloseTo(1991.4);
    expect(bounds.max.slice(0, 2)).toEqual([375, 535]);
    expect(shapes.every(s => s.material && materialOf(s.material))).toBe(true);
    const rails = shapes.filter(s => s.kind === "box" && s.size[2] === 1866.9);
    expect(rails).toHaveLength(4);
    const ys = rails.map(s => s.kind === "box" ? s.center[1] : 0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(depth);
    const pdus = shapes.filter(s => s.kind === "box" && s.size[2] === 1829);
    expect(pdus).toHaveLength(4);
    for (const pdu of pdus) {
      expect(pdu).toMatchObject({ size: [56, 51, 1829] });
      if (pdu.kind !== "box") throw new Error("Missing body");
      const center = Math.abs(pdu.center[0]);
      expect(center - 28).toBeGreaterThan(232.56 + 11); // outside the mounting rail
      expect(center + 28).toBeLessThan(369 - 6); // inside removable side panels
    }
    const inputs = resolveConnectors(sized).filter(c => c.systemKind === "power");
    expect(inputs.map(c => c.flow)).toEqual([4000, 4000, 4000, 4000]);
    for (const c of inputs) expect(c).toMatchObject({ voltage: 208, poles: 3 });
  }
});

test("all 52 rack assemblies have independent A/B circuits and upstream route assignments", () => {
  const model = createShowcaseDemoModel("rack-power");
  const racks = Object.values(model.elements).filter(e => e.kind === "part" && (e.id.startsWith("dc-rack-") || e.id.startsWith("dc-mmr-rack-")));
  expect(racks).toHaveLength(52);
  const unique = new Set<string>();
  function part(id: string) {
    const p = model.elements[id];
    if (p?.kind !== "part") throw new Error("Missing part " + id);
    return p;
  }
  function feed(id: string, connector: string) {
    const link = model.elements[part(id).served?.[connector] ?? ""];
    if (link?.kind !== "service_link") throw new Error("Missing feed " + id + " " + connector);
    expect(link.members).toEqual([{ elementId: id, connector }]);
    expect(part(link.source.elementId).feeds).toContain(link.id);
    expect(link.realizedBy?.length).toBeGreaterThan(0);
    for (const segment of link.realizedBy ?? []) expect(model.elements[segment]?.kind).toBe("run_segment");
    return link;
  }
  function drop(id: string, connector: string, expectedId: string, port: "start" | "end") {
    const p = part(id);
    expect(p.links?.[connector]).toEqual({ elementId: expectedId, port });
    const t = model.elements[p.typeId];
    const segment = model.elements[expectedId];
    if (segment?.kind !== "run_segment" || t?.kind !== "part_type") throw new Error("Missing drop or type");
    expect(segment.links[port]).toEqual({ elementId: id, port: connector });
    const anchor = partConnector(p, t, connector)!.position;
    for (const axis of ["x", "y", "z"] as const) expect(segment[port][axis]).toBeCloseTo(anchor[axis]);
  }
  for (const rack of racks) {
    const fiber = "fiber-" + rack.id;
    drop(rack.id, "data", fiber + "-s1", "end");
    drop(fiber, "drop", fiber + "-s1", "start");
    expect(model.elements[fiber + "-system"]).toMatchObject({ systemKind: "data" });
    for (const path of ["a", "b"]) {
      const tap = "tap-" + path + "-" + rack.id;
      for (const suffix of ["", "2"]) {
        const connector = "power_" + path + suffix;
        const link = feed(rack.id, connector);
        unique.add(link.id);
        expect(link.source.elementId).toBe(tap);
        const prefix = "whip-" + path + suffix + "-" + rack.id;
        expect(link.realizedBy).toEqual([1, 2, 3].map(n => prefix + "-s" + n));
        drop(tap, "load" + suffix, prefix + "-s1", "start");
        drop(rack.id, connector, prefix + "-s3", "end");
      }
      const bus = feed(tap, "feeder");
      const row = model.elements[bus.realizedBy!.at(-1)!];
      if (row?.kind !== "run_segment") throw new Error("Missing row busway");
      const box = part(tap);
      expect(box.position.y).toBe(row.start.y);
      expect(box.position.x).toBeGreaterThanOrEqual(Math.min(row.start.x, row.end.x));
      expect(box.position.x).toBeLessThanOrEqual(Math.max(row.start.x, row.end.x));
      expect(box.offsetMm + 240).toBe(row.start.z - 60);
      const panel = bus.source.elementId;
      expect(panel).toMatch(new RegExp("^dc-rpp-" + path));
      const xfmr = feed(panel, "feeder").source.elementId;
      expect(xfmr).toBe(panel.replace("rpp", "step"));
      const ups = feed(xfmr, "primary").source.elementId;
      expect(ups).toBe(panel.replace("rpp", "ups"));
      expect(feed(ups, "feeder").source.elementId).toBe("dc-swbd-" + path);
    }
  }
  expect(unique.size).toBe(208);
  const duplicate = executeCommand(model, { type: "create_service_link", linkId: "duplicate", sourceId: "tap-b-dc-rack-dh1-A1",
    members: [{ elementId: "dc-rack-dh1-A1", connector: "power_a" }] });
  expect(duplicate.ok ? "allowed" : duplicate.error.code).toBe("in_use");
}, 180000);
