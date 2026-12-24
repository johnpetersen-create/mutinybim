/** @jest-environment node */
import { exampleFoldingLeaves, gripFromShape, gripOnFace, gripStill, heldGripKind, interactionGrip, type GripBox, type GripShape, type PartGrip } from "../src";

type Point = readonly [number, number, number];
type Move = GripShape["travel"];
const box = ([x, y, z]: Point, [w, d, h]: Point): GripBox => ({ min: [x - w / 2, y - d / 2, z - h / 2], max: [x + w / 2, y + d / 2, z + h / 2] });
const EYE: Point = [0, 1000, 1600];
const slide = (x: number, y: number, z: number): Move => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
/** A turn about a line along Z, or along Y, through a point. */
const about = ([x, y, z]: Point, axis: "y" | "z", degrees: number): Move => {
  const c = Math.cos((degrees * Math.PI) / 180), s = Math.sin((degrees * Math.PI) / 180);
  return axis === "z"
    ? [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x - c * x + s * y, y - s * x - c * y, 0, 1]
    : [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, x - c * x - s * z, 0, z + s * x - c * z, 1];
};
const found = (pieces: readonly GripBox[], travel: Move, facing?: Point): PartGrip => {
  const grip = gripFromShape({ pieces, travel, eye: EYE, ...(facing ? { facing } : {}) });
  if (!grip) throw new Error("there is something to hold");
  return grip;
};

describe("a grip worked out from a shape and the way it goes", () => {
  it("presses what goes straight in, on its face", () => {
    expect(found([box([0, 0, 1000], [90, 90, 30])], slide(0, 0, -18))).toMatchObject({ kind: "press", at: [0, 0, 1015], out: [0, 0, 1].map((n) => expect.closeTo(n)) });
  });

  it.each([-1, 1])("flicks a small handle over from the side it leaves (%i)", (way) => {
    const grip = found([box([0, 0, 1500], [70, 18, 36])], slide(way * 28, 0, 0));
    expect(grip).toMatchObject({ kind: "flick", at: [expect.closeTo(-way * 35), expect.closeTo(1), expect.closeTo(1500)], along: [way, 0, 0].map((n) => expect.closeTo(n)) });
  });

  it("pinches a round thing that turns, and closes on a long one", () => {
    expect(found([box([0, 0, 1200], [50, 40, 50])], about([0, 0, 1200], "y", 90))).toMatchObject({ kind: "knob", thicknessMm: 50, out: [0, 1, 0] });
    expect(found([box([0, 0, 1200], [50, 40, 50])], about([0, 0, 1200], "y", 180)).kind).toBe("knob");
    expect(found([box([60, 0, 1200], [120, 20, 20])], about([0, 0, 1200], "y", -40))).toMatchObject({ kind: "lever", along: [1, 0, 0] });
  });

  it("closes on the pull of a drawer, or hooks the free edge of a leaf that comes toward the person", () => {
    const pull = found([box([0, 0, 800], [500, 20, 200]), box([0, 40, 800], [160, 12, 12])], slide(0, 350, 0));
    expect(pull).toMatchObject({ kind: "bar", along: [1, 0, 0], thicknessMm: 12 });
    expect(found([box([0, 0, 1400], [500, 15, 800])], about([-250, 0, 0], "z", 100), [100, 0, 1500]))
      .toMatchObject({ kind: "hook", at: [250, 0, 1500], free: [1, 0, 0], along: [0, 0, 1], thicknessMm: 15 });
  });

  it("uses a cupboard's own handle by the same rules as a door's", () => {
    const leaf = box([0, 0, 1400], [500, 20, 800]);
    const swing = about([-250, 0, 0], "z", 100);
    expect(found([leaf, box([210, 35, 1400], [14, 14, 160])], swing)).toMatchObject({ kind: "bar", along: [0, 0, 1] });
    expect(found([leaf, box([210, 25, 1400], [32, 30, 32])], swing)).toMatchObject({ kind: "knob", thicknessMm: 32 });
  });

  it("puts a palm by the free edge of a leaf that goes away", () => {
    const grip = found([box([0, 0, 1400], [500, 15, 800])], about([-250, 0, 0], "z", -100));
    expect(grip).toMatchObject({ kind: "push", at: [expect.closeTo(140), expect.closeTo(7.5), expect.closeTo(1400)] });
  });

  it("says nothing of a body with no shape", () => {
    expect(gripFromShape({ pieces: [], travel: slide(0, 0, 0), eye: EYE })).toBeNull();
  });
});

describe("holding on to something that stays put", () => {
  const eye: Point = [0, 600, 1650];
  const still = (piece: GripBox, near: Point) => gripStill({ piece, eye, near });

  it("closes round what is slim, level or upright, at the height or the side the hand comes to", () => {
    expect(still(box([0, 0, 1500], [300, 26, 26]), [130, 0, 1500])).toMatchObject({ kind: "bar", at: [100, 0, 1500], out: [0, 1, 0], along: [1, 0, 0], thicknessMm: 26 });
    expect(still(box([0, 0, 1500], [40, 40, 3000]), [100, 0, 1900])).toMatchObject({ kind: "bar", at: [0, 0, 1900], along: [0, 0, 1], thicknessMm: 40 });
  });

  it("puts fingers over a small ledge, and a flat hand on a broad top or a face", () => {
    expect(still(box([0, 0, 1500], [100, 60, 50]), [0, 0, 1500])).toMatchObject({ kind: "hook", at: [0, 4, 1525], free: [0, 0, 1], out: [0, 1, 0], thicknessMm: 52 });
    expect(still(box([0, -500, 700], [3000, 1000, 1400]), [200, 0, 1400])).toMatchObject({ kind: "push", at: [200, -65, 1400], out: [0, 0, 1] });
    expect(still(box([0, -500, 2000], [3000, 1000, 4000]), [200, 0, 1700])).toMatchObject({ kind: "push", at: [200, 0, 1700], out: [0, 1, 0] });
  });
});

describe("what is fixed to a tall leaf", () => {
  const leaf = box([0, 0, 1050], [900, 45, 2100]);
  const lever = (side: 1 | -1) => box([360, side * 50, 1000], [120, 40, 25]);
  const plate = box([370, 25, 1150], [100, 3, 400]);
  const kick = box([0, 25, 150], [800, 3, 250]);
  const latch = { axis: 0, side: 1 } as const;
  const on = (fixed: readonly GripBox[], side: 1 | -1, away: boolean, free: typeof latch | null = latch) => gripOnFace({ leaf, fixed, axis: 1, side, free, away });

  it("takes the lever on the person's own side, turning about its latch end", () => {
    const pieces = [kick, lever(-1), lever(1)];
    const own = on(pieces, 1, false);
    expect(own).toMatchObject({ grip: { kind: "lever", free: [1, 0, 0], out: [0, 1, 0] }, piece: 2 });
    expect(own?.pivot?.[0]).toBeGreaterThan(380);
    expect(on(pieces, -1, false)?.piece).toBe(1);
  });

  it("pushes a plate from the side the leaf leaves, and pulls the pull from the other", () => {
    const pull = box([370, -50, 1050], [25, 25, 300]);
    expect(on([plate, pull, kick], 1, true)).toMatchObject({ grip: { kind: "push" }, piece: 0 });
    expect(on([plate, pull, kick], -1, false)).toMatchObject({ grip: { kind: "bar", along: [0, 0, 1] }, piece: 1 });
    expect(on([kick], 1, true)).toBeNull();
  });

  it("puts a palm on a push bar at its latch end", () => {
    const own = on([box([0, 60, 1000], [750, 70, 80])], 1, true);
    expect(own?.grip.kind).toBe("push");
    expect(own?.grip.at[0]).toBeGreaterThan(100);
  });

  it("closes on the low bar of one that lifts, which nobody would stoop to on one that swings", () => {
    const bar = box([0, 50, 315], [600, 40, 30]);
    expect(on([bar], 1, false, null)).toMatchObject({ grip: { kind: "bar", along: [1, 0, 0] }, piece: 0 });
    expect(on([bar], 1, false)).toBeNull();
  });
});

describe("a grip on an interaction", () => {
  const leaves = exampleFoldingLeaves();
  const use = { id: "leaves", name: "Leaves", trigger: "use", states: [{ name: "Flat", values: { fold_q: 0 } }, { name: "Folded", values: { fold_q: 1 } }] };

  it("is the part's own where it gives one, on the body it names, and is otherwise worked out without building a solid", () => {
    const guess = interactionGrip(leaves, { fold_q: 0 }, use, { at: 0, eye: [500, 1200, 1650] });
    expect(guess).not.toBeNull();
    const grip = { kind: "bar", at: [1, 2, 3] as [number, number, number], out: [0, 1, 0] as [number, number, number] };
    expect(interactionGrip(leaves, { fold_q: 0 }, { ...use, body: guess?.body, grip }, { at: 0, eye: [500, 1200, 1650] })).toEqual({ body: guess?.body, grip });
    expect(interactionGrip(leaves, { fold_q: 0 }, { ...use, body: "nothing" }, { at: 0, eye: [500, 1200, 1650] })).toBeNull();
  });

  it("on something to climb goes anywhere along it, near what the person faces", () => {
    const climb = { id: "up", name: "Post", trigger: "climb" };
    const shape = interactionGrip(leaves, { fold_q: 0 }, climb, { at: 0, eye: [0, 1200, 1650], facing: [0, 0, 1500] });
    expect(shape?.grip.kind).toBe("push");
    const grip = { kind: "bar", at: [0, 0, 300] as [number, number, number], out: [0, 1, 0] as [number, number, number], along: [0, 0, 2 / 3] as [number, number, number], thicknessMm: 30 };
    const at = (z: number) => interactionGrip(leaves, { fold_q: 0 }, { ...climb, grip }, { at: 0, eye: [0, 1200, 1650], facing: [100, 0, z] })?.grip;
    expect(at(1500)).toMatchObject({ kind: "bar", at: [0, 0, 1500], thicknessMm: 30 });
    // Not past the end of it.
    expect(at(9000)?.at[2]).toBeLessThan(4000);
    expect(at(-50)?.at[2]).toBeGreaterThan(0);
  });

  it("is held the same while it is still moving", () => {
    const reach = { at: 1, eye: [500, 1200, 1650] as const };
    const still = interactionGrip(leaves, { fold_q: 1 }, use, reach);
    expect(still).not.toBeNull();
    // Used again just as it set off: it goes back from where it was going, not from here.
    expect(interactionGrip(leaves, { fold_q: 0 }, use, reach)).toMatchObject({ body: still?.body, grip: { kind: still?.grip.kind } });
  });

  it("holds an add-on's own kind by what else it says", () => {
    const grip = { kind: "acme.crank", at: [0, 0, 0] as [number, number, number], out: [0, 1, 0] as [number, number, number] };
    expect(heldGripKind({ ...grip, thicknessMm: 30 })).toBe("bar");
    expect(heldGripKind(grip)).toBe("press");
    expect(heldGripKind({ ...grip, kind: "hook" })).toBe("hook");
  });
});
