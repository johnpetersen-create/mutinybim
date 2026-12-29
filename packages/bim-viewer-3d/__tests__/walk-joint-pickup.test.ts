/** @jest-environment node */
import * as THREE from "three";
import { boxes, CRATE, DRUM, ONE, PALLET, WIDE, yard, setUpYards } from "./load-yard";
setUpYards();
describe("G-444 with installed joint guard", () => {
  it.each([PALLET, CRATE])("picks up a square readable load without jumping", type => {
    const y = yard({ "LOAD-1": { at: [0, 4000], type } }, { jointGuarded: true });
    y.to(2350);
    const before = y.model();
    y.tick(1, "R");
    expect(y.name()).toContain("Forklift with LOAD-1");
    expect(y.drawn("load-1").z[0]).toBeGreaterThan(600);
    expect(y.model()).toBe(before);
  });
  it.each([{ at: [160, 4000] as const, type: WIDE }, { at: [0, 4000] as const, type: DRUM }])("does not acquire offset or unreadable loads", thing => {
    const y = yard({ "LOAD-1": thing }, { jointGuarded: true });
    y.to(2350);
    const before = y.drawn("load-1");
    y.tick(1, "R");
    expect(y.drawn("load-1")).toEqual(before);
    expect(y.name()).not.toContain("with LOAD-1");
  });
  it("does not acquire a partially inserted load", () => {
    const y = yard(ONE, { jointGuarded: true }); y.to(1950); y.tick(1,"R");
    expect(y.drawn("load-1").z[0]).toBe(0);
    expect(y.name()).not.toContain("with LOAD-1");
  });
  it("does not acquire when an earlier solid meets a fork", () => {
    const y = yard({ ...ONE, STOP: { at: [250, 3350], type: boxes("Stop", [[[0, 0, 102.5], [80, 50, 5]]]) } }, { jointGuarded: true });
    y.to(2350);
    y.tick(1, "R");
    expect(y.drawn("load-1").z[0]).toBe(0);
    expect(Number(y.play.said()?.drive?.controls?.lift ?? 0)).toBeLessThan(15);
    expect(y.name()).not.toContain("with LOAD-1");
  });
  it("holds before a later elevated pallet when a person blocks the rising tine", () => {
    const y = yard({ "LOAD-1": { at: [0, 4000, 500], type: PALLET } }, { jointGuarded: true });
    y.to(2350);
    y.people.push({ id: "guest", feet: new THREE.Vector3(0.25, 0.45, -3.4) });
    const before = y.drawn("load-1");
    y.tickFrame(1, "R");
    expect(y.drawn("load-1")).toEqual(before);
    expect(Number(y.play.said()?.drive?.controls?.lift ?? 0)).toBeLessThan(515);
    expect(y.name()).not.toContain("with LOAD-1");
    y.people.length = 0;
    y.tick(1, "R");
    expect(y.name()).toContain("with LOAD-1");
  });
  it("stops the acquired load under the roof", () => {
    const y = yard({ ...ONE, ROOF: { at: [0, 5200], type: boxes("Roof", [[[0, 0, 2100], [3000, 2000, 200]]]) } }, { jointGuarded: true });
    y.to(2350);
    y.tick(3, "R");
    expect(y.name()).toContain("Forklift with LOAD-1");
    expect(y.drawn("load-1").z[0]).toBeCloseTo(990, 0);
    expect(y.says()).toContain("ROOF");
  });
});
