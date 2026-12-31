/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * An elbow brought in from an IFC file lands with no library family and both openings at its centre, so it has no shape
 * of its own. A door that swings nowhere near it is still checked. One it stands in the way of never comes out clear.
 *
 * Fails before the change: one such elbow anywhere in the model left every door swing unchecked.
 */
import { asElementId, landImport, partTravelContact, planIfcImport, type BimElement, type ImportProduct, type ModelState, type RunFitting, type RunSize } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { IFC_FITTINGS_ELBOW_ID, ifcFittingsSource } from "../src/seed/showcase-ifc-fittings";

const showcase = createShowcaseDemoModel();
const partOf = (id: string) => {
  const part = showcase.elements[id];
  if (part?.kind !== "part") throw new Error(`Missing ${id}`);
  return part;
};
const door = partOf("showcase-hinge-door");
const stop = partOf("showcase-hinge-stop");
const type = showcase.elements[door.typeId];
const sweep = type?.kind === "part_type" ? type.definition.positions?.find((p) => p.id === "swing")?.sweep : undefined;
if (!sweep) throw new Error("Missing the door's swing");

/** Only the door, its stop and their level. */
const bare: ModelState = { ...showcase, elements: Object.fromEntries([door.id, door.typeId, stop.id, stop.typeId, door.levelId].map((id) => [id, showcase.elements[id] as BimElement])) };

/** A plain block round the elbow: a shape the reader does read. */
function readable(p: ImportProduct): ImportProduct {
  const { x, y, z } = p.placement!.origin;
  const at = (dx: number, dy: number, dz: number) => ({ x: x + dx, y: y + dy, z: z + dz });
  const bounds = { min: at(-150, -100, -100), max: at(100, 150, 100) };
  const base = [at(-150, -100, -100), at(100, -100, -100), at(100, 150, -100), at(-150, 150, -100)];
  return { ...p, geometry: { extrusions: [{ base, along: { x: 0, y: 0, z: 200 }, rectangle: { x: 250, y: 250 } }], bounds, unread: null }, placement: { ...p.placement!, bounds } };
}

function landed(change: (p: ImportProduct) => ImportProduct): { model: ModelState; elbow: RunFitting } {
  const source = ifcFittingsSource();
  const sourceId = IFC_FITTINGS_ELBOW_ID.split(".").pop();
  const plan = planIfcImport({ ...source, products: source.products.map((p) => (p.sourceId === sourceId ? change(p) : p)) }, { model: bare, referenceId: "elbow-travel", sourceKey: source.id });
  const { model } = landImport(bare, plan.records);
  const elbow = model.elements[IFC_FITTINGS_ELBOW_ID];
  if (elbow?.kind !== "run_fitting") throw new Error("The elbow didn't land");
  return { model, elbow };
}

describe.each<[string, (p: ImportProduct) => ImportProduct]>([
  ["read from its arc", (p) => p],
  ["with a shape the reader reads", readable],
])("an imported elbow %s", (_, change) => {
  const { model, elbow } = landed(change);

  it("lands with no family and its openings at its centre", () => {
    expect(elbow.fittingType).toBe("elbow");
    expect(elbow.family).toBeUndefined();
    for (const port of elbow.ports) expect(port.position).toEqual(elbow.position);
  });

  it("leaves a door far away checked", () => {
    const alone = partTravelContact(bare, door, sweep, 1);
    expect(alone).toMatchObject({ kind: "contact-bracket", obstacleId: stop.id });
    expect(partTravelContact(model, door, sweep, 1)).toEqual(alone);
  });

  it("never lets a door it stands in the way of come out clear", () => {
    const position = { ...door.position, z: door.offsetMm + 300 };
    const near: RunFitting = { ...elbow, id: asElementId("near-elbow"), levelId: door.levelId, position, ports: elbow.ports.map((port) => ({ ...port, position })) };
    const both = { ...model, elements: { ...model.elements, [near.id]: near } };
    expect(partTravelContact(both, door, sweep, 1)).toEqual({ kind: "not-checked", reason: "Unresolved obstacle: near-elbow" });
    // With the stop gone, the near elbow is all that is left to meet.
    const { [stop.id]: _stop, ...rest } = both.elements;
    expect(partTravelContact({ ...both, elements: rest }, door, sweep, 1).kind).toBe("not-checked");
    const { [near.id]: _near, ...open } = rest;
    expect(partTravelContact({ ...both, elements: open }, door, sweep, 1).kind).toBe("clear");
  });

  it("reaches past its own width where no runs in the model fill its legs, or where its bend can be wide", () => {
    const { [stop.id]: _stop, ...rest } = model.elements;
    const round = (diameter: number): RunSize => ({ shape: "round", diameter });
    const pipe = (nominalMm: number): RunSize => ({ shape: "pipe", nominalMm, material: "steel" });
    const conduit = (tradeSizeMm: number): RunSize => ({ shape: "conduit", tradeSizeMm, conduitType: "emt" });
    /** The elbow at another size, `mm` off to the side the door swings past, which starts 80 mm out. `links`: what its openings are joined to, if anything. */
    const at = (mm: number, size: RunSize, links: "runs" | "nothing" | string, more: Partial<RunFitting> = {}) => {
      const position = { x: door.position.x, y: door.position.y - mm, z: door.offsetMm + 1000 };
      const ports = elbow.ports.map(({ link, ...port }) => ({
        ...port, position, size,
        ...(link && links !== "nothing" ? { link: ["runs", "stale", "moved"].includes(links) ? link : { ...link, elementId: asElementId(links) } } : {}),
      }));
      const near: RunFitting = { ...elbow, id: asElementId("near-elbow"), levelId: door.levelId, position, ports, ...more };
      const elements: Record<string, BimElement> = { ...rest, [near.id]: near };
      if (links === "runs" || links === "moved") for (const port of ports) {
        const ref = port.link;
        const run = ref && elements[ref.elementId];
        if (!ref || run?.kind !== "run_segment") throw Error("Expected a connected run");
        const joint = links === "runs" ? position : { ...position, y: position.y - 500 };
        const away = { ...joint, y: joint.y - 1000 };
        elements[run.id] = { ...run, levelId: near.levelId, domain: near.domain, size,
          start: ref.port === "start" ? joint : away, end: ref.port === "end" ? joint : away,
          links: { [ref.port]: { elementId: near.id, port: port.id } } };
      }
      return partTravelContact({ ...model, elements }, door, sweep, 1).kind;
    };
    const edge = (mm: number, ...how: [RunSize, string, Partial<RunFitting>?]) => [at(mm - 10, ...how), at(mm + 10, ...how)];
    const HERE = ["not-checked", "clear"];
    expect(edge(80 + 400, round(400), "runs")).toEqual(HERE);
    // Its bend radius isn't known, so a loose end counts as far away as the widest usual bend. One joined to a run that has gone, or to a part, has no leg there either.
    for (const links of ["nothing", "gone", "stale", "moved", door.id]) expect(edge(80 + 4_000, round(400), links)).toEqual(HERE);
    expect(edge(80 + 2_000, pipe(200), "nothing", { domain: "pipe" })).toEqual(HERE);
    expect(edge(80 + 2_000, conduit(200), "nothing", { domain: "conduit" })).toEqual(HERE);
    // Joined, the inside of a wide bend is all its runs leave.
    expect(edge(80 + 600, pipe(200), "runs", { domain: "pipe" })).toEqual(HERE);
    // Insulation adds its own thickness, once.
    expect(edge(80 + 600 + 50, pipe(200), "runs", { domain: "pipe", insulation: { kind: "wrap", thicknessMm: 50 } as RunFitting["insulation"] })).toEqual(HERE);
    expect(edge(80 + 600, conduit(200), "runs", { domain: "conduit" })).toEqual(HERE);
    // A size or insulation that can't be right says nothing about its reach.
    for (const diameter of [0, -200, NaN]) for (const mm of [470, 60_000]) expect(at(mm, round(diameter), "runs")).toBe("not-checked");
    expect(at(470, round(400), "runs", { insulation: { kind: "wrap", thicknessMm: -5_000 } as RunFitting["insulation"] })).toBe("not-checked");
  });
});
