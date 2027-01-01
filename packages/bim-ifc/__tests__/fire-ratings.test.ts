/**
 * @jest-environment node
 *
 * A wall's fire resistance leaves with its unit, and walls and doors carry the standard `FireRating` other tools read.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { readDurationText } from "@permitzip/bim-units";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc, readStep } from "../src";
import { ofType, PROJECT, ref, refs, text } from "./a13a-ifc-support";

installFirstPartyAddOns();

type Values = Record<string, string | number>;

/** What the file says of a wall and the door in it: each property as `measure value`, by `set.property`. */
function write(wall: Values, door: Values, doorType: Values = {}, typeDeleted = false) {
  const m = twoLevels();
  m.ok({ type: "create_element_type", typeId: "dt", name: "HM door", forKinds: ["opening"], values: doorType });
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, values: wall });
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", typeId: "dt", hostId: "wall", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 }, values: door });
  const type = m.head.elements.dt;
  const model = typeDeleted && type ? { ...m.head, elements: { ...m.head.elements, dt: { ...type, deleted: true } } } as typeof m.head : m.head;
  const { text: step, report } = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-30T00:00:00" });
  const file = readStep(step);
  const of = (key: string): Record<string, string> => {
    const id = [...file.entities.values()].find((e) => text(e, 0) === report.globalIds[key])?.id ?? -1;
    return Object.fromEntries(ofType(file, "IFCRELDEFINESBYPROPERTIES").filter((r) => refs(r, 4).includes(id)).flatMap((r) => {
      const set = file.entities.get(ref(r, 5));
      return set?.type !== "IFCPROPERTYSET" ? [] : refs(set, 4).flatMap((n) => {
        const p = file.entities.get(n);
        const v = p?.args[2];
        return v?.kind === "typed" && (v.value.kind === "number" || v.value.kind === "string") ? [[`${text(set, 2)}.${text(p, 0)}`, `${v.type} ${v.value.value}`] as const] : [];
      });
    }));
  };
  const seconds = ofType(file, "IFCSIUNIT").some((u) => text(u, 1) === "TIMEUNIT" && text(u, 3) === "SECOND" && text(u, 2) === null);
  return { wall: of("wall"), door: of("door"), seconds };
}

it("a 1.5-hour wall writes 5,400 seconds with its unit, and the rating in words", () => {
  const { wall, seconds } = write({ "arch.fire_resistance": 1.5 }, {});
  expect(wall["MutinyBIM_Parameters.arch.fire_resistance"]).toBe("IFCTIMEMEASURE 5400");
  expect(seconds).toBe(true);
  expect(wall["Pset_WallCommon.FireRating"]).toBe("IFCLABEL 1.5-hour");
  expect(readDurationText("1.5-hour")).toMatchObject({ s: "minutes", minutes: 90 });
});

it("a 90 min door comes back as 90 minutes, from the door or its type", () => {
  for (const { door } of [write({}, { "arch.fire_rating": "90 min" }), write({}, {}, { "arch.fire_rating": "90 min" })]) {
    expect(door["Pset_DoorCommon.FireRating"]).toBe("IFCLABEL 90 min");
  }
  expect(readDurationText("90 min")).toMatchObject({ s: "minutes", minutes: 90 });
});

it("a label that isn't a time is written as typed and never becomes a number", () => {
  const { door } = write({}, { "arch.fire_rating": "B-label" });
  expect(door["Pset_DoorCommon.FireRating"]).toBe("IFCLABEL B-label");
  expect(door["MutinyBIM_Parameters.arch.fire_rating"]).toBe("IFCLABEL B-label");
});

it("preserves declared NR wording on export without treating it as a duration", () => {
  const { door } = write({}, { "arch.fire_rating": "NR" });
  expect(door["Pset_DoorCommon.FireRating"]).toBe("IFCLABEL NR");
});

it("an element with no rating writes none", () => {
  const { wall, door } = write({}, { "arch.fire_rating": " " });
  expect(Object.keys({ ...wall, ...door }).filter((k) => k.endsWith(".FireRating"))).toEqual([]);
});

it.each<Values>([{ "arch.fire_rating": "90 min" }, { "arch.fire_resistance": 1.5 }])("a deleted type gives its door no rating, and the door's own still counts (%j)", (rating) => {
  expect(write({}, {}, rating, true).door["Pset_DoorCommon.FireRating"]).toBeUndefined();
  expect(write({}, { "arch.fire_rating": "45 min" }, rating, true).door["Pset_DoorCommon.FireRating"]).toBe("IFCLABEL 45 min");
});
