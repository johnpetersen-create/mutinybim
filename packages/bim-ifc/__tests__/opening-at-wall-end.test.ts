/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { landImport, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { importIfc } from "../src";
import { exported } from "./a13a-ifc-support";
import { hostModel, IfcText } from "./i9-fixtures";

/**
 * A door or window that ends exactly where its wall does. Import rounds its place along the wall to 0.1 mm, and the
 * model takes nothing past a wall's end, so 0.05 mm of rounding used to drop the window and its whole wall.
 */

beforeAll(() => installFirstPartyAddOns());

type Opening = Extract<BimElement, { kind: "opening" }>;

function landed(text: string): { readonly model: ModelState; readonly walls: number; readonly openings: readonly Opening[] } {
  const host = hostModel();
  const plan = importIfc(text, { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "v1", label: "Ends", disciplines: ["architecture"] });
  const { model, dropped } = landImport(host, plan.records);
  expect(dropped).toEqual([]);
  const all = Object.values(model.elements);
  return { model, walls: all.filter((e) => e.kind === "wall").length, openings: all.flatMap((e) => (e.kind === "opening" ? [e] : [])) };
}

/** A wall `length` long at `angle` with a window `width` wide centred at `s`. */
function walled(length: number, angle: number, s: number, width: number, start = { x: 0, y: 0 }): Log {
  const m = twoLevels("wall-end");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3500 },
    placement: { kind: "line", start, end: { x: start.x + length * Math.cos(angle), y: start.y + length * Math.sin(angle) } } });
  m.ok({ type: "create_hosted", elementId: "o", mark: "W1", kind: "opening", openingType: "window", hostId: "wall", s, side: 1, size: { widthMm: width, heightMm: 1200 } });
  return m;
}

const wallLength = (m: ModelState, id: string) => {
  const w = m.elements[id];
  if (w?.kind !== "wall") throw new Error("no wall");
  return Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
};

it.each([
  ["the start", 60000, 0, 601.85, 1203.7],
  ["the end", 60000, 0, 60000 - 601.85, 1203.7],
  ["the end of a turned wall", 60000, 0.7123, 59700, 600],
  ["both ends, as wide as a turned wall", 1500, 0.7123, 750, 1499.98],
] as const)("a window at %s comes back with its wall", (_where, length, angle, s, width) => {
  const { model, walls, openings: [window, ...more] } = landed(exported(walled(length, angle, s, width, { x: 123.4, y: 77.7 }).head).text);
  expect([walls, more.length]).toEqual([1, 0]);
  expect(Math.abs(window!.offset - s)).toBeLessThan(0.11);
  expect(Math.abs(window!.width - width)).toBeLessThan(0.11);
  expect(window!.offset).toBeGreaterThanOrEqual(window!.width / 2);
  expect(window!.offset).toBeLessThanOrEqual(wallLength(model, window!.hostId) - window!.width / 2);
});

/** A 6 m wall and a door the file puts `past` mm beyond its end. */
function doorPast(past: number): string {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  const wall = f.product("Level 1", "IFCWALL", "Wall", [0, 0, 0], f.body([f.extrude(f.rect(6000, 200, [3000, 0]), 3000)]), ".STANDARD.");
  const door = f.product("Level 1", "IFCDOOR", "D1", [5550 + past, 0, 0], f.body([f.extrude(f.rect(900, 60), 2100)]), "2100.,900.", { tag: "D1" });
  const at = f.place(f.storeyPlacements.get("Level 1") ?? null, f.axis3([5550 + past, 0, 0]));
  const hole = f.add("IFCOPENINGELEMENT", `${f.guid()},$,'Hole',$,$,#${at},#${f.body([f.extrude(f.rect(900, 200), 2100)])},$,.OPENING.`);
  f.add("IFCRELVOIDSELEMENT", `${f.guid()},$,$,$,#${wall},#${hole}`);
  f.add("IFCRELFILLSELEMENT", `${f.guid()},$,$,$,#${hole},#${door}`);
  return f.text();
}

it("brings a door the file puts within 1 mm of its wall's end back onto the wall, and leaves one further out linked", () => {
  const near = landed(doorPast(0.8));
  expect(near.walls).toBe(1);
  expect(near.openings).toMatchObject([{ offset: 5550, width: 900, position: { x: 5550, y: 0 } }]);
  const far = landed(doorPast(1.5));
  expect(far.walls).toBe(1);
  expect(far.openings).toEqual([]);
});

// Native placement uses the shared 0.5 mm tolerance. The IFC reader alone can repair up to 1 mm.
it.each([0.05, 0.5])("seats a manually placed jamb %s mm past the end exactly on its wall", (past) => {
  const { head } = walled(6000, 0, 5550 + past, 900);
  expect(head.elements["o"]).toMatchObject({ kind: "opening", offset: 5550, width: 900, position: { x: 5550, y: 0 } });
});

it("refuses a manual overrun that only the IFC reader may repair", () => {
  const m = walled(6000, 0, 3000, 900);
  const before = m.head;
  expect(m.refused({ type: "create_hosted", elementId: "past", mark: "W2", kind: "opening", openingType: "window", hostId: "wall", s: 5550.8, side: 1, size: { widthMm: 900, heightMm: 1200 } })).toMatch(/fit|past the end/);
  expect(m.head).toBe(before);
  expect(m.head.elements["past"]).toBeUndefined();
});
