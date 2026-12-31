/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * An elbow brought in from an IFC file lands with no library family and both openings at its centre, so it has no shape
 * of its own. A door that swings nowhere near it is still checked. One it stands in the way of never comes out clear.
 *
 * Fails before the change: one such elbow anywhere in the model left every door swing unchecked.
 */
import { asElementId, landImport, partTravelContact, planIfcImport, type BimElement, type ImportProduct, type ModelState, type RunFitting } from "@permitzip/bim-kernel";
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

  it("reaches past its own width where no runs in the model fill its legs", () => {
    const { [stop.id]: _stop, ...rest } = model.elements;
    /** The elbow at another size, `mm` off to the side the door swings past, which starts 80 mm out. */
    const at = (mm: number, diameter: number, links: "joined" | "loose" | "gone", more: Partial<RunFitting> = {}) => {
      const position = { x: door.position.x, y: door.position.y - mm, z: door.offsetMm + 1000 };
      const ports = elbow.ports.map(({ link, ...port }) => ({
        ...port, position, size: { shape: "round" as const, diameter },
        ...(link && links !== "loose" ? { link: links === "gone" ? { ...link, elementId: asElementId("gone") } : link } : {}),
      }));
      const near: RunFitting = { ...elbow, id: asElementId("near-elbow"), levelId: door.levelId, position, ports, ...more };
      return partTravelContact({ ...model, elements: { ...rest, [near.id]: near } }, door, sweep, 1).kind;
    };
    expect([at(470, 400, "joined"), at(490, 400, "joined")]).toEqual(["not-checked", "clear"]);
    // With a radius of 1.5 times its size it ends 600 mm from its centre, so from 670 mm it still meets the door.
    for (const links of ["loose", "gone"] as const) expect([at(670, 400, links), at(870, 400, links), at(890, 400, links)]).toEqual(["not-checked", "not-checked", "clear"]);
    // Other kinds of run bend wider, joined or not.
    expect([at(1_070, 100, "joined", { domain: "conduit" }), at(1_090, 100, "joined", { domain: "conduit" })]).toEqual(["not-checked", "clear"]);
    // A size or insulation that can't be right says nothing about its reach.
    for (const diameter of [0, -200, NaN]) expect([at(470, diameter, "joined"), at(60_000, diameter, "joined")]).toEqual(["not-checked", "not-checked"]);
    expect(at(470, 400, "joined", { insulation: { kind: "wrap", thicknessMm: -5_000 } as RunFitting["insulation"] })).toBe("not-checked");
  });
});
