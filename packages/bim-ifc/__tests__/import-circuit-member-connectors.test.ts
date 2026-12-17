/**
 * @jest-environment node
 *
 * A circuit or feeder onto a member with several connectors of its kind comes back on the connector it served. A
 * switchboard section has three bus connectors and none is its input, so `create_service_link` can't pick one and
 * refused the link on import ("has 3 electrical connectors ...; say which one"). The export writes which connector
 * of each member the link serves in `MutinyBIM_Circuit` (`MemberPorts`: the member's IfcDistributionPort;
 * `MemberConnectors`: the connector's id), and the import passes it to the command. A file without them imports as
 * before.
 */
import { DEFAULT_SETTINGS, asRevision, landImport, type ModelState, type PartConnector, type PartTypeDefinition, type ParamDef, type ServiceLink } from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";

/** The GlobalId a record came in from, if it has one. */
const gidOf = (e: unknown): string | undefined => (e as { readonly provenance?: { readonly ifcGlobalId?: string } } | undefined)?.provenance?.ifcGlobalId;

const PROJECT = { id: "5f1c3a7e-2b4d-4e69-8a0f-9c7d6b5e4a32", name: "Member connectors" };

const num = (name: string, label: string, unit: ParamDef["unit"]): ParamDef => ({ name, label, kind: "number", unit, min: 0 });
const power = (id: string): PartConnector => ({ id, label: id, domain: "electrical", systemKind: "power", position: [0, 0, 300], direction: [0, 0, 1], shape: "none", voltage: { param: "voltage" }, poles: 3 });
const board = (typeName: string, connectors: PartConnector[]): PartTypeDefinition => ({
  familyName: "Switchboard",
  typeName,
  category: "electrical_equipment",
  typeParams: [num("voltage", "Voltage", "v"), { name: "phases", label: "Phases", kind: "choice", choices: ["1", "3"] }, num("circuits", "Circuits", "count"), num("bus_rating", "Bus", "a")],
  typeValues: { voltage: 208, phases: "3", circuits: 42, bus_rating: 1200 },
  instanceParams: [{ name: "panel_name", label: "Panel name", kind: "text" }],
  connectors,
  geometry: [{ kind: "box", center: [0, 0, 1143], size: [900, 600, 2286] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [900, 600] }],
  tagFields: ["panel_name"],
  source: { kind: "builtin", libraryVersion: "test" },
});

function lineup(): ModelState {
  const m = new Log({ modelId: "lineup", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "place_part", partId: "swbd-x", typeId: "type-swbd-main", partType: board("Main section", [power("feeder")]), levelId: "L1", position: { x: 0, y: 0 }, mark: "", values: { panel_name: "SWBD-X" } });
  m.ok({ type: "place_part", partId: "swbd-x1", typeId: "type-swbd-section", partType: board("Distribution section", ["bus_left", "bus_in", "bus_right"].map(power)), levelId: "L1", position: { x: 900, y: 0 }, mark: "", values: { panel_name: "SWBD-X1" } });
  m.ok({ type: "place_part", partId: "swbd-x2", typeId: "type-swbd-section", levelId: "L1", position: { x: 1800, y: 0 }, mark: "", values: { panel_name: "SWBD-X2" } });
  m.ok({ type: "create_service_link", linkId: "xbus-x1", sourceId: "swbd-x", members: [{ elementId: "swbd-x1", connector: "bus_in" }], electrical: { feederType: "bus", ratingA: 1200 }, description: "Cross-bus to SWBD-X1" });
  m.ok({ type: "create_service_link", linkId: "xbus-x2", sourceId: "swbd-x", members: [{ elementId: "swbd-x2", connector: "bus_right" }], electrical: { feederType: "bus", ratingA: 1200 }, description: "Cross-bus to SWBD-X2" });
  return m.head;
}

const empty = (): ModelState => ({ modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const readBack = (text: string) => {
  const plan = importIfc(text, { model: empty(), referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture", "electrical"] });
  return { plan, landed: landImport(empty(), plan.records) };
};

describe("a link's member connectors round-trip through IFC", () => {
  const model = lineup();
  const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-10T00:00:00Z" });
  const gid = out.report.globalIds;

  it("writes which connector of each member the link serves", () => {
    expect(out.text).toContain(`IFCPROPERTYSINGLEVALUE('MemberConnectors',$,IFCLABEL('{"${gid["swbd-x1"]}":"bus_in"}'),$)`);
    expect(out.text).toContain(`IFCPROPERTYSINGLEVALUE('MemberConnectors',$,IFCLABEL('{"${gid["swbd-x2"]}":"bus_right"}'),$)`);
    expect(out.text).toMatch(/IFCPROPERTYSINGLEVALUE\('MemberPorts',\$,IFCLABEL\('\{"[^"]+":"[^"]+"\}'\),\$\)/);
  });

  it("brings each link back onto the connector it served, named back by the section", () => {
    const { plan, landed } = readBack(out.text);
    expect(plan.report.notes.filter((n) => n.includes("wasn't brought in ("))).toEqual([]);
    expect(landed.dropped).toEqual([]);
    const els = landed.model.elements;
    const back = (id: string) => Object.values(els).find((e): e is ServiceLink => e.kind === "service_link" && e.provenance?.ifcGlobalId === gid[id]);
    for (const [link, section, connector] of [["xbus-x1", "swbd-x1", "bus_in"], ["xbus-x2", "swbd-x2", "bus_right"]] as const) {
      const after = back(link);
      expect(after?.members).toHaveLength(1);
      const member = after?.members[0];
      expect(member?.connector).toBe(connector);
      const part = els[member?.elementId ?? ""];
      expect(gidOf(part)).toBe(gid[section]);
      expect(part?.kind === "part" ? part.served?.[connector] : undefined).toBe(after?.id);
    }
  });

  it("imports a file without them as before: the command can't pick a bus connector and says so", () => {
    const older = out.text.replace(/IFCPROPERTYSINGLEVALUE\('Member(Connectors|Ports)'/g, "IFCPROPERTYSINGLEVALUE('Other$1'");
    const { plan } = readBack(older);
    const refused = plan.report.notes.filter((n) => n.includes("wasn't brought in (Cross-bus"));
    expect(refused).toHaveLength(2);
    for (const n of refused) expect(n).toContain("has 3 electrical connectors (bus_left, bus_in, bus_right); say which one");
  });
});
