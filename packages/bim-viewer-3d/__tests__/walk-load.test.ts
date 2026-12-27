/**
 * @jest-environment node
 *
 * Sheet G-444's forklift lifting loads while walking, with Moves asked what
 * the forks and the load meet. Distances are worked by hand from the drawn
 * boxes: the fork tips are 2,000 ahead of the truck's middle, the carriage's
 * face 930 ahead, the fork tops 95 up and a pallet's underside 110 up.
 */
import * as THREE from "three";
import { showcaseVehicleType } from "@permitzip/bim-first-party/seed";
import type { PartTypeDefinition } from "@permitzip/bim-kernel";
import { presenceSchema, type WalkState } from "@permitzip/bim-sync";
import { boxes, CRATE, curvedTruck, DRUM, GAP, ONE, PALLET, POST, setUpYards, typeIn, unread, WIDE, yard, type Key, type Thing } from "./load-yard";

setUpYards();

describe("picking a load up", () => {
  it.each([["a solid model", PALLET], ["plain boxes", CRATE]])("lifts one drawn as %s with the forks, with no jump, and edits nothing", (_, type) => {
    const y = yard({ "LOAD-1": { at: [0, 4000], type } });
    y.to(2350);
    const before = y.model(), was = y.drawn("load-1");
    expect(was).toEqual({ x: [-600, 600], z: [0, 1010], y: [3500, 4500] });
    let low = 0;
    for (let i = 0; i < 40; i++) {
      y.tick(1 / 60, "R");
      const { z: [z = NaN], x, y: along } = y.drawn("load-1");
      const lift = Number(y.play.said()?.drive?.controls?.lift ?? 0);
      // Its underside is 15 above the fork tops as it stands, and on them from there up.
      expect(z).toBeCloseTo(Math.max(0, lift - 15), 0);
      expect(z).toBeGreaterThanOrEqual(low - 0.11);
      expect([x, along]).toEqual([was.x, was.y]);
      low = z;
    }
    expect(low).toBeGreaterThan(400);
    expect(y.name()).toContain("Forklift with LOAD-1");
    expect(y.model()).toBe(before);
  });

  it("goes along with the truck, turns with it and tilts with its mast", () => {
    const y = yard(ONE);
    y.to(2350);
    const from = y.pose().xMm;
    y.tick(1, "R");
    y.to(500);
    expect(y.drawn("load-1").y[0]).toBeCloseTo(3500 + y.pose().xMm - from, 0);
    const level = y.drawn("load-1").z;
    y.tick(0.5, "T");
    const tilted = y.drawn("load-1").z;
    // It is ahead of the hinge, so all of it comes up.
    expect(tilted[0]).toBeGreaterThan((level[0] ?? NaN) + 25);
    y.tick(1, "W", "A");
    expect(y.pose().headingDeg).toBeGreaterThan(20);
    expect(y.drawn("load-1").x[0]).toBeLessThan(-1000);
  });

  it("leaves one the forks are only half under, and says how far in they need to be", () => {
    const y = yard(ONE);
    y.to(1950);
    y.tick(1, "R");
    expect(y.says()).toBe("Get off · Go further in to lift LOAD-1: the forks need to be 67% of the way under");
    expect(y.drawn("load-1").z).toEqual([0, 1010]);
    // The forks stop at its underside.
    expect(y.play.said()?.drive?.controls?.lift).toBeCloseTo(15, 1);
    y.tick(0.2, "F");
    y.to(2350);
    y.tick(0.5, "R");
    expect(y.drawn("load-1").z[0]).toBeGreaterThan(200);
  });

  it("leaves one that is too heavy, skewed or off to one side, with the reason", () => {
    const said = (thing: Partial<Thing>) => { const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE, ...thing } }); y.to(2350); const was = y.drawn("load-1"); y.tick(0.6, "R"); expect(y.drawn("load-1")).toEqual(was); return y.says(); };
    const heavy = { ...CRATE, behaviors: [{ kind: "load", massKg: 3400 }] } as PartTypeDefinition;
    expect(said({ type: heavy })).toBe("Get off · LOAD-1 weighs 3,400 kg, and this lifts 2,000 kg");
    expect(said({ deg: 8 })).toBe("Get off · Face LOAD-1 squarely to lift it");
    expect(said({ type: DRUM })).toBe("Get off · Moves can't read LOAD-1 exactly, so it stays where it is");
    expect(said({ at: [160, 4000], type: WIDE })).toBe("Get off · The forks aren't under the middle of LOAD-1");
  });

  it.each([["G", 1], ["G", 3], ["G", 7], ["T", 1], ["T", 3], ["T", 7]] as const)("lifts with the mast a hair off level, sets it down so, and lifts it again: %s for %s frames", (key, frames) => {
    for (const type of [CRATE, PALLET]) {
      const y = yard({ "LOAD-1": { at: [0, 4000], type } });
      y.to(2350);
      y.tick(0.3, "R");
      y.tick(1, "F"); y.tick(0.3);
      expect(y.says()).toBe("Get off · LOAD-1 is down");
      y.tick(frames / 60, key);
      y.tick(1, "R");
      expect(y.drawn("load-1").z[0]).toBeGreaterThan(600);
      expect(y.says()).toBeNull();
      if (key === "T" && frames === 7) continue;
      y.tick(2, "F"); y.tick(0.3);
      expect(y.says()).toBe("Get off · LOAD-1 is down");
      expect(y.drawn("load-1").z).toEqual([0, 1010]);
      y.tick(1, "R");
      expect(y.drawn("load-1").z[0]).toBeGreaterThan(600);
    }
  });

  it("lifts again from forks that a load was stood up on, or says why not", () => {
    for (const frames of [3, 6, 7]) {
      const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE } });
      y.to(2350); y.tick(0.4, "R"); y.tick(frames / 60, "T"); y.tick(2, "F"); y.tick(0.3);
      expect(y.says()).toBe("Get off · LOAD-1 is down");
      y.tick(1, "R");
      expect(y.drawn("load-1").z[0]).toBeGreaterThan(600);
    }
    const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE } });
    y.to(2350); y.tick(9 / 60, "G"); y.tick(1, "R");
    expect(y.says()).toBe("Get off · Level the mast to lift LOAD-1");
    expect(y.drawn("load-1").z).toEqual([0, 1010]);
  });

  it.each([5, 6, 7])("says to level the mast when the forks are down and what they took on by tilting is not (%d frames of tilt)", (frames) => {
    const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE } });
    y.to(2350); y.tick(frames / 60, "T"); y.tick(0.5, "R"); y.tick(2, "F");
    expect(y.drawn("load-1").z[0]).toBeGreaterThanOrEqual(0);
    expect(y.says()).toBe("Get off · The forks go no lower. Level the mast to set LOAD-1 down");
    y.tick(0.2, "G"); y.tick(0.3);
    expect(y.says()).toBe("Get off · LOAD-1 is down");
    expect(y.drawn("load-1").z).toEqual([0, 1010]);
  });

  it("lifts nothing without Moves, since nothing could say what the load would meet", () => {
    const y = yard(ONE, { guarded: false });
    y.to(2350);
    y.tick(0.6, "R");
    expect(y.drawn("load-1").z).toEqual([0, 1010]);
  });

  it("lifts nothing from a slope, where Moves can't answer for it", () => {
    const y = yard(ONE, { slopeDeg: 0.15 });
    y.to(2350);
    y.tick(0.6, "R");
    expect(y.says()).toBe("Get off · Drive onto level floor to lift LOAD-1");
    expect(y.drawn("load-1").z).toEqual([0, 1010]);
  });

  it("leaves one that someone stands on, or that has something on it Moves can't read", () => {
    const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE } });
    y.to(2350);
    y.people.push({ id: "ann", feet: new THREE.Vector3(0.3, 1.01, -4.2) });
    y.tick(0.6, "R");
    expect(y.says()).toBe("Get off · Something is on top of LOAD-1");
    expect(y.drawn("load-1").z).toEqual([0, 1010]);

    const lid = yard({ "LOAD-1": { at: [0, 4000], type: CRATE }, "LID-1": { at: [0, 4000], type: unread("Lid", 500, 400, 1010, 60) } });
    lid.to(2350);
    lid.tick(0.6, "R");
    expect(lid.says()).toBe("Get off · LID-1 is on top of LOAD-1");
    expect(lid.drawn("load-1").z).toEqual([0, 1010]);
  });

  it("leaves one with something small on it Moves can't read, wherever that is, and not for what is beside it", () => {
    for (const [x, y] of [[250, 4000], [-420, 4310], [555, 3560]] as const) {
      const lid = yard({ "LOAD-1": { at: [0, 4000], type: CRATE }, "LID-1": { at: [x, y], type: unread("Lid", 40, 40, 1010, 60) } });
      lid.to(2350); lid.tick(0.6, "R");
      expect(lid.says()).toBe("Get off · LID-1 is on top of LOAD-1");
      expect(lid.drawn("load-1").z).toEqual([0, 1010]);
    }
    const beside = yard({ "LOAD-1": { at: [0, 4000], type: CRATE }, "WALL-1": { at: [650, 4000], type: unread("Wall", 50, 500, 0, 2000) } });
    beside.to(2350); beside.tick(0.6, "R");
    expect(beside.drawn("load-1").z[0]).toBeGreaterThan(300);
  });

  it("asks no more of Moves on a drive with loads about than on one without", () => {
    const cost = (things: Record<string, Thing>) => { const y = yard(things); const from = y.asks(); y.tick(1, "W"); return y.asks() - from; };
    expect(cost({ "LOAD-1": { at: [9000, 4000], type: PALLET } })).toBe(cost({}));
  });
});

describe("driving with one", () => {
  it("is stopped by the load where the empty truck goes on, and names it", () => {
    // Backward to a gap 1,180 wide whose near face is 2,950 behind.
    const empty = yard(GAP);
    empty.tick(3, "S");
    expect(empty.pose().xMm).toBeLessThan(-5000);
    expect(empty.says()).toBeNull();

    const y = yard({ ...ONE, ...GAP });
    y.to(2350);
    const from = y.pose().xMm;
    y.tick(0.5, "R");
    y.tick(5, "S");
    // The load's near face was 3,500 ahead with the truck at `from`, and the posts' far face is at -2,950.
    expect(y.pose().xMm).toBeCloseTo(from - 6450, 0);
    expect(y.says()).toBe(`Get off · LOAD-1 meets ${y.says()?.includes("LEFT") ? "LEFT" : "RIGHT"}, ${Math.round(6450 - from).toLocaleString("en-US")} mm from where it was placed`);
  });

  it("stops going up where the load meets what is over it", () => {
    const roof = boxes("Roof", [[[0, 0, 2100], [3000, 2000, 200]]]);
    const y = yard({ ...ONE, ROOF: { at: [0, 5200], type: roof } });
    y.to(2350);
    y.tick(3, "R");
    // Its underside is at 2,000, and the load is 1,010 high.
    expect(y.drawn("load-1").z[0]).toBeCloseTo(990, 0);
    expect(y.says()).toBe("Get off · LOAD-1 meets ROOF");
  });

  it("stops going up under what Moves can't read: G-444's deck, a thin ceiling, a pipe and a sprinkler", () => {
    const over: readonly (readonly [string, PartTypeDefinition, number, "mast" | "load"])[] = [
      ["DECK-1", typeIn("DECK-1"), 2750, "mast"], ["CEILING-1", unread("Ceiling", 3000, 3000, 2600, 50), 2600, "mast"],
      ["PIPE-1", unread("Pipe", 3000, 20, 2400, 40), 2400, "load"], ["HEAD-1", unread("Sprinkler", 15, 15, 2300, 60), 2300, "load"],
      ["LOW-1", unread("Low deck", 900, 480, 1900, 100), 1900, "load"],
    ];
    for (const [mark, type, under, first] of over) {
      const y = yard({ ...ONE, [mark]: { at: [mark === "HEAD-1" ? 230 : 0, 4000], type } });
      y.to(2350);
      y.tick(6, "R");
      // The deck and the ceiling are over its mast too, which starts 1,100 higher and gets there first.
      const top = y.drawn(first === "mast" ? "truck" : "load-1").z[1] ?? NaN;
      expect(y.drawn("load-1").z[1]).toBeLessThan(under);
      expect(top).toBeLessThan(under);
      // One frame lifts it 11.7.
      expect(top).toBeGreaterThan(under - 12);
      expect(y.says()).toBe(`Get off · Stopped under ${mark}`);
      y.tick(6, "F"); y.tick(0.3);
      expect(y.says()).toBe("Get off · LOAD-1 is down");
      expect(y.drawn("load-1").z).toEqual([0, 1010]);
    }
  });

  it("is stopped by the load at a pipe, a duct or a hanging post Moves can't read, where the empty truck goes on", () => {
    // The load's far face is 3,630 ahead of the truck and 600 to each side. The truck is 588 wide only up to 620 high, and 515 above.
    const hanging = { at: [575, -3000] as const, type: unread("Hanger", 15, 15, 1000, 1000) };
    const empty = yard({ "POST-1": hanging });
    empty.tick(3, "S");
    expect(empty.pose().xMm).toBeLessThan(-5000);
    for (const [thing, up, face] of [[hanging, 1.4, -2985], ...[2400, 2600].map((z) => [{ at: [0, -3000] as const, type: unread("Pipe", 3000, 50, z, 100) }, 2.6, -2950] as const), [{ at: [0, -3000] as const, type: unread("Duct", 3000, 150, 2900, 300) }, 2.9, -2850]] as const) {
      const y = yard({ ...ONE, "POST-1": thing });
      y.to(2350);
      y.tick(up, "R");
      y.tick(5, "S");
      // What only the look around finds may be 20 in.
      expect(y.drawn("load-1").y[0]).toBeGreaterThan(face - 21);
      expect(y.says()).toBe("Get off · Stopped at POST-1. Moves can't say exactly where they touch");
    }
  });

  it("stops the load short of someone the truck itself would pass", () => {
    const LONG = boxes("Long crate", [[[-500, 0, 55], [100, 1000, 110]], [[500, 0, 55], [100, 1000, 110]], [[0, 0, 560], [3600, 1000, 900]]], [{ kind: "load" }]);
    const beside = { id: "ann", feet: new THREE.Vector3(1.4, 0, 3) };
    const empty = yard({});
    empty.people.push(beside);
    empty.tick(4, "S");
    expect(empty.pose().xMm).toBeLessThan(-6000);
    const y = yard({ "LOAD-1": { at: [0, 4000], type: LONG } });
    y.to(2350);
    y.tick(0.4, "R");
    y.people.push(beside);
    y.tick(5, "S");
    // They stand 3,000 behind where it started, and need 250 round them.
    expect(y.drawn("load-1").y[0]).toBeGreaterThan(-2760);
    expect(y.drawn("load-1").y[0]).toBeLessThan(-2600);
  });

  it("doesn't come down on someone", () => {
    const y = yard(ONE);
    y.to(2350);
    y.tick(2.8, "R");
    y.people.push({ id: "ann", feet: new THREE.Vector3(0, 0, -4) });
    y.tick(3, "F");
    expect(y.drawn("load-1").z[0]).toBeGreaterThan(1500);
    y.people.length = 0;
    y.tick(3, "F");
    expect(y.drawn("load-1").z[0]).toBe(0);
  });
});

describe("setting one down", () => {
  it("says nothing about that load once its driver boards another truck", () => {
    const y = yard({ ...ONE, "TRUCK-2": { at: [-1000, 8000], type: typeIn("TRUCK-1") } });
    y.to(2350);
    y.tick(0.5, "R");
    y.tick(1, "F");
    y.tick(0.3);
    expect(y.says()).toBe("Get off · LOAD-1 is down");
    y.use();
    y.tick(1, "W");
    y.tick(0.2);
    y.use();
    y.tick(0.6);
    expect(y.play.said()?.id).toBe("truck-2");
    expect(y.says()).toBeNull();
  });

  it("leaves it where it came down, in the way of the truck from then on", () => {
    const y = yard(ONE);
    y.to(2350);
    const from = y.pose().xMm;
    y.tick(0.5, "R");
    y.to(500);
    const at = 3500 + y.pose().xMm - from;
    y.tick(1, "F");
    y.tick(0.3);
    expect(y.says()).toBe("Get off · LOAD-1 is down");
    expect(y.name()).not.toContain("with LOAD-1");
    const down = y.drawn("load-1");
    expect(down.z).toEqual([0, 1010]);
    expect(down.y[0]).toBeCloseTo(at, 0);
    // Out backward, then ahead again: the carriage, 930 ahead, meets its face.
    y.tick(1.2, "S"); y.tick(1, "Space");
    expect(y.pose().xMm).toBeLessThan(-1000);
    expect(y.drawn("load-1")).toEqual(down);
    y.tick(4, "W");
    expect(y.pose().xMm).toBeCloseTo(at - 930, 0);
    expect(y.says()).toContain("Carriage against LOAD-1");
    // And it can be lifted again.
    y.tick(0.3, "R");
    expect(y.drawn("load-1").z[0]).toBeGreaterThan(100);
  });

  it("stands upright from forks a little off level, on a flat floor", () => {
    for (const [key, frames] of [["T", 1], ["T", 3], ["T", 6], ["G", 1], ["G", 3], ["G", 6]] as const) {
      const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE } });
      y.to(2350);
      y.tick(0.5, "R");
      y.tick(frames / 60, key);
      expect(Math.abs(Number(y.play.said()?.drive?.controls?.tilt))).toBeCloseTo((8 * frames) / 60, 3);
      y.tick(1.5, "F"); y.tick(0.4);
      expect(y.says()).toBe("Get off · LOAD-1 is down");
      expect(y.drawn("load-1").z).toEqual([0, 1010]);
    }
  });

  /** Its far or near side comes down on a plate, and the mast is off level that way. */
  const onPlate = (key: "T" | "G", frames: number, thick: number, exact: boolean) => {
    const plate = exact ? boxes("Plate", [[[0, 0, thick / 2], [3000, 300, thick]]]) : unread("Plate", 1500, 150, 0, thick);
    const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE }, "PLATE-1": { at: [0, key === "T" ? 3350 : 2650], type: plate } });
    y.to(2350); y.tick(0.5, "R"); y.to(1350); y.tick(frames / 60, key); y.tick(2, "F"); y.tick(0.3);
    return y;
  };

  it("isn't put down half on a plate, in it or over the floor, however the mast leans", () => {
    for (const exact of [true, false]) for (const [key, frames, thick] of [["T", 6, 16], ["T", 7, 16], ["T", 5, 12], ["T", 7, 12], ["G", 5, 12], ["G", 7, 12]] as const) {
      const y = onPlate(key, frames, thick, exact);
      expect(y.says()).toBe("Get off · There isn't room to set LOAD-1 down here");
      expect(y.name()).toContain("with LOAD-1");
    }
  });

  it("isn't stood up into a beam it stopped short of", () => {
    const tall = boxes("Tall", [[[-500, 0, 55], [100, 1000, 110]], [[500, 0, 55], [100, 1000, 110]], [[0, 0, 1310], [1200, 1000, 2400]]], [{ kind: "load" }]);
    for (const exact of [true, false]) for (const frames of [0, 3]) {
      // Its near face is at 7,900 and its underside at 2,250.
      const beam = exact ? boxes("Beam", [[[0, 0, 2400], [3000, 200, 300]]]) : unread("Beam", 1500, 100, 2250, 300);
      const y = yard({ "LOAD-1": { at: [0, 4000], type: tall }, "BEAM-1": { at: [0, 8000], type: beam } });
      y.to(2350); y.tick(0.15, "R"); y.tick(frames / 60, "T"); y.tick(4, "W"); y.tick(1, "F"); y.tick(0.3);
      if (frames === 0) expect(y.says()).toBe("Get off · LOAD-1 is down");
      else {
        expect(y.name()).toContain("with LOAD-1");
        expect(y.says()).not.toBeNull();
        expect(y.says()).not.toContain("is down");
      }
      if (y.name().includes("with LOAD-1")) continue;
      expect(y.drawn("load-1").y[1]).toBeLessThanOrEqual(exact ? 7900 : 7921);
    }
  });

  it("stops on a thin post between the points felt, and says so", () => {
    const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE }, "POST-1": { at: [250, 7000], type: unread("Post", 15, 15, 0, 500) } });
    y.to(2350); y.tick(1.2, "R"); y.to(5350); y.tick(2, "F");
    expect(y.says()).toContain("Stopped on POST-1");
    expect(y.name()).toContain("with LOAD-1");
    // Its deck is 110 up from its foot, and the forks are under that.
    expect((y.drawn("load-1").z[0] ?? NaN) + 110).toBeGreaterThan(500 - 25);
    y.tick(1, "S");
    expect(y.pose().xMm).toBeLessThan(4500);
  });

  it("stacks on another, takes the top one off again, and won't take the bottom one first", () => {
    const y = yard({ "LOAD-1": { at: [0, 4000], type: CRATE }, "LOAD-2": { at: [0, 7000], type: CRATE } });
    y.to(2350);
    y.tick(1.8, "R");
    expect(y.drawn("load-1").z[0]).toBeGreaterThan(1100);
    y.to(5350);
    y.tick(1, "F"); y.tick(0.3);
    expect(y.says()).toBe("Get off · LOAD-1 is down");
    expect(y.drawn("load-1").z).toEqual([1010, 2020]);
    y.to(2500);
    expect(y.drawn("load-1").z).toEqual([1010, 2020]);
    y.tick(3, "F");
    y.to(5350);
    y.tick(0.5, "R");
    expect(y.says()).toBe("Get off · LOAD-1 is on top of LOAD-2");
    expect(y.drawn("load-2").z).toEqual([0, 1010]);
    y.tick(0.2, "F");
    y.to(2500);
    y.tick(1.44, "R");
    y.to(5350);
    y.tick(0.6, "R");
    expect(y.name()).toContain("with LOAD-1");
    expect(y.drawn("load-1").z[0]).toBeGreaterThan(1050);
    expect(y.drawn("load-2").z).toEqual([0, 1010]);
  });

  it("isn't left hanging over an edge or leaning", () => {
    // The floor ends 6,000 ahead.
    const y = yard(ONE, { floorHalf: 6 });
    y.to(2350);
    y.tick(0.5, "R");
    // Its far edge is 6,130 ahead, and the forks' tips are 5,980.
    y.to(3980);
    y.tick(1, "F");
    expect(y.says()).toBe("Get off · There isn't floor under all of LOAD-1 here");
    y.to(2000);
    y.tick(0.5, "R");
    y.tick(0.4, "G");
    y.tick(1.5, "F");
    expect(y.says()).toBe("Get off · Level the mast to set LOAD-1 down");
    expect(y.name()).toContain("with LOAD-1");
  });
});

describe("while it is on the forks", () => {
  const carrying = (more: Record<string, Thing> = {}) => { const y = yard({ ...ONE, ...more }); y.to(2350); y.tick(0.5, "R"); y.to(0); return y; };

  it("stays there through a change elsewhere, and goes home when its own place in the model does", () => {
    const y = carrying({ AWAY: { at: [9000, 0], type: POST } });
    const at = y.drawn("load-1");
    y.change("away", { x: 9500 });
    y.tick(0.1);
    expect(y.drawn("load-1")).toEqual(at);
    y.change("load-1", null);
    y.tick(0.1);
    expect(y.name()).not.toContain("LOAD-1");
    y.tick(0.5, "S");
    expect(y.pose().xMm).toBeLessThan(-100);
  });

  it("goes back to where the model has it when the truck is taken out", () => {
    const y = carrying();
    y.change("truck", null);
    y.tick(0.1);
    expect(y.play.driving()).toBeNull();
    expect(y.drawn("load-1")).toEqual({ x: [-600, 600], z: [0, 1010], y: [3500, 4500] });
  });

  it("goes back when they leave the walk", () => {
    const y = carrying();
    expect(y.play.drove("load-1")).toBe(true);
    y.leave();
    expect(y.play.drove("load-1")).toBe(false);
    expect(y.drawn("load-1")).toEqual({ x: [-600, 600], z: [0, 1010], y: [3500, 4500] });
  });

  it("is never what they get off into", () => {
    const long = boxes("Long", [[[-500, 0, 55], [100, 1550, 110]], [[500, 0, 55], [100, 1550, 110]], [[0, 0, 560], [1200, 1550, 900]]], [{ kind: "load" }]);
    const wall = (w: number, d: number) => boxes("Wall", [[[0, 0, 1500], [w, d, 3000]]]);
    // Walls on both sides and behind leave only the way ahead, over the forks.
    const dead = { LEFT: { at: [-1000, -5000] as const, type: wall(200, 6000) }, RIGHT: { at: [1000, -5000] as const, type: wall(200, 6000) }, BACK: { at: [0, -5000] as const, type: wall(3000, 200) } };
    for (const loaded of [true, false]) {
      const y = yard({ ...dead, ...(loaded ? { "LOAD-1": { at: [0, 4275], type: long } } : {}) });
      y.to(2560); y.tick(0.17, "R"); y.to(-3500);
      if (loaded) expect(y.name()).toContain("with LOAD-1");
      expect(y.pose().xMm).toBeCloseTo(-3500, -1);
      y.use(); y.tick(0.2);
      expect(y.play.driving() !== null).toBe(loaded);
      if (loaded) expect(y.says()).toBe("Get off · There isn't room to get off here");
    }
  });

  it("stays on them when the driver gets off", () => {
    const y = carrying();
    const at = y.drawn("load-1");
    y.tick(0.5, "Space");
    y.play.use(y.walk, y.camera);
    expect(y.play.driving()).toBeNull();
    y.tick(0.3);
    expect(y.drawn("load-1")).toEqual(at);
  });
});

const ANA = { connection: "ana", name: "Ana" };
/** What arrives of a state after it goes out with a walker's pose. */
function wire(states: readonly (WalkState | undefined)[]): readonly WalkState[] {
  const walk = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.65, states: states.flatMap((s) => (s ? [s] : [])) };
  const { activity } = presenceSchema.parse(JSON.parse(JSON.stringify({ actor: { id: "ana", name: "Ana", kind: "human" }, activity: { kind: "idle", walk } })));
  return activity.kind === "idle" ? activity.walk?.states ?? [] : [];
}

describe("someone else's load", () => {
  /** What someone says who has it on the forks. */
  const yardSaid = (): WalkState => {
    const y = yard(ONE);
    y.to(2350); y.tick(0.5, "R");
    const said = y.play.said();
    if (!said) throw new Error("it should say so");
    return said;
  };

  it("is seen going with their truck and staying where they set it down, by who is there and who joins later", () => {
    const ana = yard(ONE);
    const said: (readonly WalkState[])[] = [];
    const go = (n: number, ...keys: Key[]) => { for (let i = 0; i < n; i++) { ana.tick(0.08, ...keys); said.push(wire([ana.play.said()])); } };
    ana.to(2350);
    go(8, "R"); go(12, "S"); go(8, "Space");
    const carried = ana.drawn("load-1"), up = said.length;
    go(12, "F"); go(4);
    const down = ana.drawn("load-1");
    const greeting = wire(ana.play.driveStates());

    const ben = yard(ONE, { ride: false });
    for (const [i, states] of said.entries()) {
      ben.play.hear(states, ANA);
      ben.tick(0.08);
      if (i !== up - 1) continue;
      ben.tick(0.5);
      const at = ben.drawn("load-1");
      for (const way of ["x", "y", "z"] as const) expect(at[way][0]).toBeCloseTo(carried[way][0] ?? NaN, 0);
    }
    ben.tick(0.5);
    expect(ben.drawn("load-1")).toEqual(down);

    const cat = yard(ONE, { ride: false });
    cat.play.hear(greeting, ANA);
    cat.tick(0.5);
    expect(cat.drawn("load-1")).toEqual(down);
  });

  it("is dropped by a page or hub that can't read it, and the truck still moves", () => {
    const ana = yard(ONE);
    ana.to(2350); ana.tick(0.5, "R"); ana.to(500);
    const said = ana.play.said();
    if (!said?.drive?.loads?.[0]) throw new Error("it should say so");
    const bent = { ...said, drive: { ...said.drive, loads: [{ ...said.drive.loads[0], at: said.drive.loads[0].at.map((n) => n * 2) }] } };
    const [heard] = wire([bent]);
    expect(heard?.drive).toMatchObject({ pose: said.drive.pose });
    expect(heard?.drive?.loads).toBeUndefined();
  });

  it("is solid to walk into and drive into where they left it, and gone from where it was", () => {
    const y = yard({ ...ONE, "ATRUCK": { at: [9000, 0], type: typeIn("TRUCK-1") } });
    const heard = y.play.said();
    if (!heard?.drive) throw new Error("it should say so");
    const near = (z: number) => y.walk.collidersNear(0, -z, 0.3).some((o) => new THREE.Box3().setFromObject(o).containsPoint(new THREE.Vector3(0, 0.5, -z)));
    expect([near(4), near(12)]).toEqual([true, false]);
    // Set down 8,000 further on.
    y.play.hear([{ ...heard, id: "atruck", value: 0, drive: { ...heard.drive, loads: [{ id: "load-1", when: 1, at: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 12_000, 0, 1] }] } }], ANA);
    y.tick(0.4);
    expect([near(4), near(12)]).toEqual([false, true]);
    y.tick(5, "W");
    expect(y.says()).toBe("Get off · Carriage against LOAD-1, 10,570 mm from where it was placed");
  });

  it("can be backed away from when they set it down against your truck, which still can't drive on through it", () => {
    const other = yard(ONE).play.said();
    if (!other?.drive) throw new Error("it should say so");
    for (const { still, middle } of [1000, 1100, 1200, 1300, 1395].flatMap((middle) => [{ still: true, middle }, { still: false, middle }])) {
      const y = yard({ "LOAD-1": { at: [0, 12_000], type: CRATE }, ATRUCK: { at: [9000, 0], type: typeIn("TRUCK-1") } });
      // Standing, or on its way when it hears.
      if (!still) y.tick(1, "W");
      const from = y.pose().xMm;
      y.play.hear([{ ...other, id: "atruck", value: 0, drive: { ...other.drive, loads: [{ id: "load-1", when: 1, at: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, from + middle, 0, 1] }] } }], ANA);
      y.tick(1, "W");
      // Its face is 500 nearer than its middle, and the truck's front is 930 ahead: it goes no further than that, but for the bodies the load was put in.
      expect(y.pose().xMm - from).toBeLessThan(160);
      expect(y.says()).toContain("LOAD-1");
      const at = y.pose().xMm;
      y.tick(1.5, "S");
      expect(y.pose().xMm).toBeLessThan(at - 1500);
      // Once clear, it is as solid as anything.
      y.tick(4, "W");
      expect(y.pose().xMm).toBeLessThan(from + middle - 500 - 930 + 21);
    }
  });

  it("stays on one truck when two lift it at once: the one whose id comes first", () => {
    const y = yard({ ...ONE, "ATRUCK": { at: [9000, 0], type: typeIn("TRUCK-1") }, "ZTRUCK": { at: [-9000, 0], type: typeIn("TRUCK-1") } });
    y.to(2350); y.tick(0.5, "R");
    const mine = y.drawn("load-1"), said = y.play.said();
    if (!said) throw new Error("it should say so");
    y.play.hear([{ ...said, id: "ztruck" }], ANA);
    y.tick(0.4);
    expect(y.drawn("load-1")).toEqual(mine);
    y.play.hear([{ ...said, id: "atruck" }], { connection: "zoe", name: "Zoe" });
    y.tick(0.4);
    expect(y.name()).not.toContain("LOAD-1");
    expect(y.drawn("load-1").x[0]).toBeGreaterThan(8000);
  });

  it("is on that same truck for whoever watches, whichever they hear last", () => {
    // One walk has the keys at a time.
    const ana = yardSaid();
    const y = yard({ ...ONE, "ATRUCK": { at: [9000, 0], type: typeIn("TRUCK-1") }, "ZTRUCK": { at: [-9000, 0], type: typeIn("TRUCK-1") } }, { ride: false });
    const hear = (id: string, connection: string) => { y.play.hear([{ ...ana, id }], { connection, name: connection }); y.tick(0.4); return Math.sign(y.drawn("load-1").x[0] ?? NaN); };
    expect(hear("ztruck", "zoe")).toBe(-1);
    expect(hear("atruck", "ana")).toBe(1);
    expect(hear("ztruck", "zoe")).toBe(1);
  });

  it("is said by whoever has the forks, empty ones too, and never by a machine without any", () => {
    const y = yard({});
    y.tick(0.5, "W");
    expect(y.play.said()?.drive?.loads).toEqual([]);
    y.tick(1, "Space"); y.use();
    expect(y.play.said()).toMatchObject({ value: 0 });
    expect(y.play.said()?.drive).not.toHaveProperty("loads");
    // The same machine, with nothing said about forks.
    const plain = typeIn("TRUCK-1");
    const other = yard({ PLAIN: { at: [0, -6000], type: { ...plain, behaviors: plain.behaviors?.map((b) => { if (b.kind !== "drive") return b; const { forks: _, ...rest } = b; return rest; }) } as typeof plain } }, { ride: false });
    other.camera.position.set(-1.8, 1.65, 6.3); other.camera.lookAt(0, 0.9, 6.3);
    other.tick(0.1); other.use();
    expect(other.play.driving()).not.toBeNull();
    expect(other.play.said()).toMatchObject({ id: "plain", value: 1 });
    expect(other.play.said()?.drive).not.toHaveProperty("loads");
  });
});

describe("a truck with a curved piece, which Moves can't read whole", () => {
  it("lifts a load and takes it along, since its forks can be read by themselves", () => {
    const y = yard(ONE, { truck: curvedTruck("roof") });
    y.to(2350);
    y.tick(1, "R");
    expect(y.name()).toContain("with LOAD-1");
    expect(y.drawn("load-1").z[0]).toBeGreaterThan(400);
    const from = y.pose().xMm;
    y.to(500);
    expect(y.drawn("load-1").y[0]).toBeCloseTo(3500 + y.pose().xMm - from, 0);
  });

  it("still stops where that piece meets something, with no exact claim about it", () => {
    // The beam's near face is 2,950 ahead and it hangs over everything but the beacon.
    const y = yard({ BEAM: { at: [0, 3000], type: boxes("Beam", [[[0, 0, 2350], [4000, 100, 200]]]) } }, { truck: curvedTruck("roof") });
    y.tick(4, "W");
    // What only the look around finds may be 20 into it.
    expect(y.pose().xMm).toBeGreaterThan(2950 + 96 - 80);
    expect(y.pose().xMm).toBeLessThan(2950 + 96 + 21);
    expect(y.says()).toBe("Get off · Stopped at BEAM. Moves can't say exactly where they touch");
  });

  it("lifts nothing with forks it can't read, and says so", () => {
    const y = yard(ONE, { truck: curvedTruck("forks") });
    y.to(2350);
    y.tick(1, "R");
    expect(y.says()).toBe("Get off · Moves can't read these forks exactly, so they don't lift LOAD-1");
    expect(y.drawn("load-1").z).toEqual([0, 1010]);
    // They stop at its underside, 15 above their tops.
    expect(Number(y.play.said()?.drive?.controls?.lift ?? 0)).toBeLessThan(16);
  });
});

describe("a pallet jack, whose front wheels go in under the load", () => {
  /** G-446's jack facing -x from the origin, whoever has it on foot behind the handle, and its pallet with its near face 590 ahead. */
  const jackYard = (type = showcaseVehicleType("pallet")) => {
    const y = yard({ "LOAD-1": { at: [-1200, 0], type } }, { truck: showcaseVehicleType("jack"), ride: false });
    const from = y.walk.pose();
    if (!from) throw new Error("someone should be walking");
    y.walk.adopt({ ...from, x: 2.3, y: 0, z: 0, yaw: Math.PI / 2, pitch: -0.35 });
    y.tick(0.3);
    y.use();
    y.tick(0.6);
    return y;
  };

  it("stays level over the pallet's boards, which are no floor, and goes in until the frame meets the load", () => {
    const y = jackYard();
    y.tick(4, "W");
    // The frame starts 1,050 behind where the forks are measured from. What only the look around finds may be 20 into it.
    expect(y.pose().xMm).toBeGreaterThan(590 + 1050 - 10);
    expect(y.pose().xMm).toBeLessThan(590 + 1050 + 21);
    expect(y.play.said()?.drive?.floor).toEqual({ backMm: 0, frontMm: 0 });
    expect(y.drawn("load-1").z[0]).toBe(0);
  });

  it("pumps it off the floor, tows it, sets it down and comes back out", () => {
    const y = jackYard();
    y.tick(4, "W");
    y.tick(6, "R");
    expect(y.name()).toContain("with LOAD-1");
    const up = y.drawn("load-1");
    expect(up.z[0]).toBeGreaterThan(50);
    const from = y.pose().xMm;
    y.tick(1.5, "S");
    y.tick(1, "Space");
    const towed = y.drawn("load-1"), went = from - y.pose().xMm;
    expect(went).toBeGreaterThan(1000);
    expect(Number(towed.x[0]) - Number(up.x[0])).toBeCloseTo(went, 0);
    y.tick(9, "F");
    expect(y.drawn("load-1")).toEqual({ ...towed, z: [0, 1027] });
    const down = y.pose().xMm;
    y.tick(4, "S");
    // Clear of it: the blades are 1,236 long.
    expect(down - y.pose().xMm).toBeGreaterThan(2000);
    expect(y.drawn("load-1").x).toEqual(towed.x);
    expect(y.play.said()?.drive?.floor).toEqual({ backMm: 0, frontMm: 0 });
  });

  it("goes in under an empty pallet too, whose deck is low enough to roll onto", () => {
    const boards = [-562, 0, 562].map((x) => [[x, 0, 8.5], [96, 1016, 17]] as const), deck = [-560, -280, 0, 280, 560].map((x) => [[x, 0, 113], [90, 1016, 14]] as const);
    const y = jackYard(boxes("Empty pallet", [...boards, ...[-489, 0, 489].map((at) => [[0, at, 61.5], [1220, 38, 89]] as const), ...deck], [{ kind: "load", massKg: 20 }]));
    y.to(1500);
    expect(y.pose().xMm).toBeCloseTo(1500, -1);
    expect(y.play.said()?.drive?.floor).toEqual({ backMm: 0, frontMm: 0 });
    y.tick(6, "R");
    expect(y.name()).toContain("with LOAD-1");
    expect(y.drawn("load-1").z[0]).toBeGreaterThan(50);
  });
});

describe("a low load is still a floor to whoever is on top of it", () => {
  /** An empty pallet, its top `high`, with room for the truck's forks. */
  const low = (high: number, behaviors: readonly object[] = [{ kind: "load", massKg: 20 }]) => boxes("Empty pallet", [[[-500, 0, (high - 30) / 2], [100, 1000, high - 30]], [[500, 0, (high - 30) / 2], [100, 1000, high - 30]], [[0, 0, high - 15], [1200, 1000, 30]]], behaviors);

  it.each(["on the forks", "set down"])("lets a person step onto it %s", (where) => {
    const y = yard({ "LOAD-1": { at: [0, 4000], type: low(140) } });
    y.to(2350);
    y.tick(0.2, "R");
    expect(y.name()).toContain("with LOAD-1");
    if (where === "set down") {
      y.to(1000);
      y.tick(1, "F");
      expect(y.says()).toBe("Get off · LOAD-1 is down");
    }
    y.use();
    expect(y.play.driving()).toBeNull();
    const { x, y: along, z } = y.drawn("load-1"), from = y.walk.pose();
    if (!from) throw new Error("someone should be walking");
    // From 600 to its right, facing it.
    y.walk.adopt({ ...from, x: Number(x[1]) / 1000 + 0.6, y: 0, z: -(Number(along[0]) + 500) / 1000, yaw: Math.PI / 2, pitch: 0 });
    y.tick(0.4, "W");
    y.tick(1);
    const at = y.walk.pose();
    expect(Number(at?.x) * 1000).toBeLessThan(Number(x[1]));
    expect(Number(at?.y) * 1000).toBeCloseTo(Number(z[1]), 0);
  });

  it.each([100, 140])("is met by a truck with its forks up as anything %d high is", (high) => {
    const way = (behaviors: readonly object[]) => {
      const y = yard({ "LOW-1": { at: [0, 4000], type: low(high, behaviors) } });
      y.tick(1, "R");
      return Array.from({ length: 40 }, () => { y.tick(0.1, "W"); const drive = y.play.said()?.drive; return [drive?.pose, drive?.floor, y.says()]; });
    };
    const over = way([{ kind: "load", massKg: 20 }]);
    expect(over).toEqual(way([]));
    // It gets as far as the low one, and rolls up onto what is under 120 high.
    expect(over.some(([, floor]) => typeof floor === "object" && floor !== null && "frontMm" in floor && floor.frontMm > 50)).toBe(high < 120);
  });
});
