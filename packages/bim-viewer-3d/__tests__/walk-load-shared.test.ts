/**
 * @jest-environment node
 *
 * Loads in a walk that several people share. Every word goes out through the
 * real `WalkTogether.step`, over the wire's own schema and past the server's
 * own rule for who drives what, and comes in through `WalkTogether.receive`:
 * late, doubled and out of order. A line that drops ends the shared walk, as in
 * the editor, and one that comes back is a new connection.
 */
import * as THREE from "three";
import { MAX_SAID_LOADS } from "@permitzip/bim-kernel";
import { presenceSchema } from "@permitzip/bim-sync";
import { WalkDrivers } from "../../bim-sync/src/walk-drivers";
import { WalkTogether, type WalkPose } from "../src/walk-together";
import { boxes, CRATE, setUpYards, stopAll, typeIn, yard, type Key, type Thing } from "./load-yard";

setUpYards();

const HOME = { x: [-600, 600], z: [0, 1010], y: [3500, 4500] };
const TRUCK = typeIn("TRUCK-1");
/** Two crates, one of them on a shelf that forks reach. */
const SHELVED: Record<string, Thing> = {
  "LOAD-1": { at: [0, 4000], type: CRATE },
  SHELF: { at: [0, 4000], type: boxes("Shelf", [[[0, 0, 1550], [3000, 1000, 100]]]) },
  "LOAD-2": { at: [0, 4000, 1600], type: CRATE },
};

interface Post { readonly at: number; readonly from: string; readonly name: string; readonly to: string; readonly pose: WalkPose }
/** How long, in milliseconds, the word that `from` says takes to get to `to`. More than one: it comes that often. */
type Delay = (from: string, to: string, count: number) => readonly number[];

function* hold(seconds: number, ...keys: Key[]): Generator<readonly Key[]> {
  for (let t = 0; t < seconds - 1e-9; t += 1 / 60) yield keys;
}

/** A server and everyone joined to it, on one clock. */
function hub(delay: Delay = () => [20], inOrder = false) {
  stopAll();
  let now = 1_000_000, count = 0;
  jest.spyOn(Date, "now").mockImplementation(() => Math.round(now));
  const drivers = new WalkDrivers();
  let post: Post[] = [];
  const all = new Map<string, Person>();
  type Person = ReturnType<typeof person>;

  function person(name: string, things: Record<string, Thing>, options: { ride?: boolean; older?: boolean; /** On "Walking alone" until the line goes up. */ alone?: boolean } = {}) {
    const here = yard(things, { ride: options.ride ?? false, among: true });
    const { play } = here;
    let lines = 0, together: WalkTogether | null = null;
    const connect = () => {
      const connection = lines++ === 0 ? name : `${name} ${lines}`;
      const shared = new WalkTogether(new THREE.Scene(), (pose) => {
        if (!pose || together !== shared) return;
        const { activity } = presenceSchema.parse(JSON.parse(JSON.stringify({ actor: { id: name, name, kind: "human" }, activity: { kind: "idle", walk: pose } })));
        if (activity.kind !== "idle" || !activity.walk) throw new Error("a walker should walk");
        const { states, ...walk } = activity.walk;
        const passed = states && drivers.admit(connection, states, now).map((state) => {
          if (!options.older || !state.drive) return state;
          const { loads: _, ...drive } = state.drive;
          return { ...state, drive };
        });
        for (const to of all.keys()) if (to !== name && all.get(to)?.online()) for (const late of delay(name, to, count++)) {
          // A line may keep the order of what one person says, however late it is.
          const at = Math.max(now + late, inOrder ? Math.max(0, ...post.filter((p) => p.from === connection && p.to === to).map((p) => p.at)) : 0);
          post.push({ at, from: connection, name, to, pose: { ...walk, ...(passed?.length ? { states: passed } : {}) } });
        }
      }, () => undefined, undefined, undefined, undefined, undefined, () => play.driveStates(), (states, from) => play.hear(states, from), play);
      together = shared;
    };
    if (!options.alone) connect();
    return {
      ...here, called: name, together: () => together, online: () => together !== null,
      line: (up: boolean) => {
        if (up) return connect();
        const was = together;
        together = null;
        was?.dispose();
        // What was on its way to them is lost, and the server finds out by hearing nothing.
        post = post.filter(({ to }) => to !== name);
      },
      /** Everything that can be seen of the loads. */
      sees: () => Object.fromEntries(Object.keys(things).filter((id) => id.startsWith("LOAD")).map((id) => [id, here.drawn(id.toLowerCase())])),
    };
  }

  /** One frame for everyone, with these keys down. */
  const frame = (keys: ReadonlyMap<Person, readonly Key[]>) => {
    now += 1000 / 60;
    for (const each of all.values()) each.tick(1 / 60, ...keys.get(each) ?? []);
    for (const each of all.values()) each.together()?.step(each.walk, each.camera, 1 / 60, now);
    const due = post.filter(({ at }) => at <= now);
    post = post.filter(({ at }) => at > now);
    for (const { from, name, to, pose } of due) all.get(to)?.together()?.receive(from, { id: name, name, pose }, now);
  };
  const tick = (seconds: number, who?: Person, ...keys: Key[]) => { for (let t = 0; t < seconds - 1e-9; t += 1 / 60) frame(new Map(who ? [[who, keys]] : [])); };
  /** What to press to get this far ahead of where the truck was placed, and stop there. */
  function* driveTo(who: Person, xMm: number): Generator<readonly Key[]> {
    let last = who.pose().xMm;
    for (let i = 0; i < 400 && who.play.driving(); i++) {
      const at = who.pose().xMm, left = xMm - at, speed = (at - last) * 60;
      if (Math.abs(left) < 2 && Math.abs(speed) < 60) break;
      last = at;
      const wanted = Math.sign(left) * Math.min(3000, 0.7 * Math.sqrt(6000 * Math.abs(left)));
      yield [Math.abs(speed) > Math.abs(wanted) ? "Space" : left > 0 ? "W" : "S"];
    }
    yield* hold(0.4, "Space");
  }
  /** Each does their own at the same time, until all have done. */
  const together = (doing: ReadonlyMap<Person, Iterator<readonly Key[]>>) => {
    for (;;) {
      const keys = new Map([...doing].flatMap(([who, each]) => { const { value, done } = each.next(); return done ? [] : [[who, value as readonly Key[]] as const]; }));
      if (keys.size === 0) return;
      frame(keys);
    }
  };
  return {
    tick, driveTo, together,
    join: (...[name, things, options]: Parameters<typeof person>) => { const one = person(name, things, options); all.set(name, one); return one; },
    /** Drive this far ahead of where it was placed, and stop. */
    to: (who: Person, xMm: number) => together(new Map([[who, driveTo(who, xMm)]])),
    /** Get on the truck whose middle is here, `ahead` metres along the building's y. */
    aboard: (who: Person, ahead: number) => {
      who.camera.position.set(-1.8, 1.65, 0.3 - ahead);
      who.camera.lookAt(0, 0.9, 0.3 - ahead);
      tick(0.2);
      who.use();
      if (!who.play.driving()) throw new Error(`${who.called} should be driving`);
      tick(0.6);
    },
    agree: (people: readonly Person[]) => {
      const [first, ...rest] = people;
      for (const each of rest) for (const [id, box] of Object.entries(first?.sees() ?? {})) for (const way of ["x", "y", "z"] as const) for (const end of [0, 1]) {
        const at = each.sees()[id]?.[way][end] ?? NaN;
        if (Math.abs(at - (box[way][end] ?? NaN)) > 1.5) throw new Error(`${each.called} has ${id} at ${JSON.stringify(each.sees()[id])}, and ${first?.called} at ${JSON.stringify(box)}`);
      }
    },
  };
}
describe("everyone in a walk has each load where it is", () => {
  it("is told when one is set down again after another", () => {
    const walk = hub();
    const ana = walk.join("ana", SHELVED, { ride: true }), ben = walk.join("ben", SHELVED);
    walk.to(ana, 2350); walk.tick(0.2, ana, "R"); walk.tick(0.4, ana, "F");
    walk.to(ana, 0); walk.tick(2.24, ana, "R"); walk.to(ana, 2350); walk.tick(0.3, ana, "R"); walk.tick(0.4, ana, "F");
    expect(ana.says()).toBe("Get off · LOAD-2 is down");
    walk.to(ana, 0); walk.tick(3, ana, "F"); walk.to(ana, 2350); walk.tick(0.3, ana, "R"); walk.to(ana, 0); walk.tick(1, ana, "F");
    expect(ana.says()).toBe("Get off · LOAD-1 is down");
    walk.to(ana, -4000);
    walk.tick(0.5);
    expect(ana.sees()["LOAD-1"]?.z).toEqual([0, 1010]);
    expect(ana.sees()["LOAD-1"]?.y[0]).toBeLessThan(1300);
    walk.agree([ana, ben]);
  });

  it("greets a new walker with more placements than one message holds while carrying a load", () => {
    const walk = hub();
    const things: Record<string, Thing> = { "LOAD-1": { at: [0, 4000], type: CRATE } };
    const down = Array.from({ length: MAX_SAID_LOADS + 1 }, (_, i) => {
      const mark = `LOAD-${i + 2}`, y = 1500 * i;
      things[mark] = { at: [5000, y], type: CRATE };
      return { id: mark.toLowerCase(), at: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 8500, y, 0, 1], when: i + 1 };
    });
    const ana = walk.join("ana", things, { ride: true });
    const state = ana.play.said();
    if (!state?.drive) throw new Error("expected a truck");
    for (const load of down) {
      ana.play.hear([{ ...state, value: 0, drive: { ...state.drive, loads: [load] } }], { connection: "prior", name: "Prior" });
    }
    walk.to(ana, 2350); walk.tick(0.5, ana, "R");
    expect(ana.play.said()?.drive?.loads?.some((load) => load.on)).toBe(true);
    expect(ana.play.driveStates()[0]?.drive?.loads).toHaveLength(MAX_SAID_LOADS);
    const ben = walk.join("ben", things);
    walk.tick(1);
    expect(ben.sees()["LOAD-2"]?.x[0]).toBeCloseTo(7900, 0);
    walk.agree([ana, ben]);
  });

  it("tells someone who joins of every load that was moved, at the wheel and after getting off", () => {
    const walk = hub();
    const things = { ...SHELVED, SHELF: { at: [0, 4250] as const, type: boxes("Deep shelf", [[[0, 0, 1550], [3000, 1500, 100]]]) } };
    const ana = walk.join("ana", things, { ride: true });
    // The lower one further in, then the upper one along the shelf.
    walk.to(ana, 2350); walk.tick(0.2, ana, "R"); walk.to(ana, 3000); walk.tick(0.5, ana, "F");
    walk.to(ana, 0); walk.tick(2.24, ana, "R"); walk.to(ana, 2350); walk.tick(0.3, ana, "R"); walk.to(ana, 2550); walk.tick(0.5, ana, "F");
    expect(ana.says()).toBe("Get off · LOAD-2 is down");
    walk.to(ana, 0);
    const cat = walk.join("cat", things);
    walk.tick(1.5);
    walk.agree([ana, cat]);
    expect(cat.sees()["LOAD-1"]?.y[0]).toBeGreaterThan(3700);
    expect(cat.sees()["LOAD-2"]?.y[0]).toBeGreaterThan(3600);
    walk.tick(0.2, ana, "Space"); ana.use();
    expect(ana.play.driving()).toBeNull();
    const dan = walk.join("dan", things);
    walk.tick(1.5);
    walk.agree([ana, cat, dan]);
  });

  const ONE: Record<string, Thing> = { "LOAD-1": { at: [0, 4000], type: CRATE } };
  /** One truck on each side of the load, both facing it. */
  const TWO: Record<string, Thing> = { ...ONE, ZTRUCK: { at: [0, 8000], type: TRUCK, deg: 180 } };

  it("puts a load back where the others have it, once someone else has the truck of a driver whose line dropped", () => {
    for (const far of [false, true]) {
      const walk = hub();
      const ana = walk.join("ana", ONE, { ride: true }), ben = walk.join("ben", ONE), cat = walk.join("cat", ONE);
      walk.to(ana, 2350);
      walk.tick(0.5);
      ana.line(false);
      walk.tick(0.5, ana, "R"); walk.to(ana, 0);
      // Or it was set down again too, somewhere nobody else has it.
      if (far) walk.tick(1, ana, "F");
      expect(ana.sees()).not.toEqual({ "LOAD-1": HOME });
      expect(ben.sees()).toEqual({ "LOAD-1": HOME });
      walk.tick(5);
      walk.aboard(ben, 2.35);
      ana.line(true);
      walk.tick(1.5);
      expect(ana.play.driving()).toBeNull();
      for (const each of [ana, ben, cat]) expect(each.sees()).toEqual({ "LOAD-1": HOME });
      walk.to(ben, -3000);
      walk.agree([ben, ana, cat]);
      expect(ana.sees()).toEqual({ "LOAD-1": HOME });
      // It can be lifted by whoever has the truck now, and all three see it go.
      walk.to(ben, 2350); walk.tick(0.4, ben, "R"); walk.to(ben, 500);
      expect(ben.name()).toContain("with LOAD-1");
      walk.tick(0.5);
      walk.agree([ben, ana, cat]);
    }
  });

  it("keeps what was told before the line dropped", () => {
    const walk = hub();
    const ana = walk.join("ana", ONE, { ride: true }), ben = walk.join("ben", ONE);
    walk.to(ana, 2350); walk.tick(0.5, ana, "R"); walk.to(ana, 0);
    walk.tick(0.5);
    ana.line(false);
    walk.tick(5);
    walk.aboard(ben, 0);
    expect(ben.name()).toContain("with LOAD-1");
    walk.to(ben, -1000);
    ana.line(true);
    walk.tick(1.5);
    expect(ana.play.driving()).toBeNull();
    walk.agree([ben, ana]);
    expect(ana.sees()["LOAD-1"]?.z[0]).toBeGreaterThan(200);
  });

  it("changes nothing on the word of an older page, which says nothing of loads", () => {
    const walk = hub();
    const ana = walk.join("ana", ONE, { ride: true }), ben = walk.join("ben", ONE, { older: true });
    walk.to(ana, 2350); walk.tick(0.5, ana, "R"); walk.to(ana, 0);
    walk.tick(0.3, ana, "Space"); ana.use();
    walk.tick(0.5);
    const at = ana.sees();
    walk.aboard(ben, 0);
    walk.tick(1);
    expect(ana.sees()).toEqual(at);
  });

  /** Ana sets it down with its near face here, on the floor. */
  const DOWN = { x: [-600, 600], z: [0, 1010] };

  it.each([1, 6])("tells a driver who got on while their line was down where the loads are, %d seconds after the last one got off", (wait) => {
    for (const again of [false, true]) {
      const walk = hub();
      const ana = walk.join("ana", ONE, { ride: true }), zoe = walk.join("zoe", ONE), ben = walk.join("ben", ONE);
      // It is on the forks when Zoe last hears of it, or set down once already.
      walk.to(ana, 2350); walk.tick(0.4, ana, "R"); walk.to(ana, 1500);
      if (again) walk.tick(1, ana, "F");
      walk.tick(0.5);
      zoe.line(false);
      const had = zoe.sees();
      if (again) { walk.tick(0.4, ana, "R"); walk.to(ana, 500); }
      walk.tick(1, ana, "F"); walk.tick(0.2, ana, "Space"); ana.use();
      walk.tick(wait);
      const real = ana.sees();
      expect(real["LOAD-1"]).toMatchObject(DOWN);
      expect(real).not.toEqual(had);
      walk.aboard(zoe, 1.5);
      zoe.line(true);
      walk.tick(3);
      for (const each of [zoe, ben]) expect(each.sees()).toEqual(real);
      expect(zoe.name()).not.toContain("with LOAD-1");
      walk.to(zoe, -1500);
      walk.tick(0.2, zoe, "Space"); zoe.use();
      const cat = walk.join("cat", ONE);
      walk.tick(3);
      for (const each of [ana, zoe, ben, cat]) expect(each.sees()).toEqual(real);
    }
  });

  it("tells someone at the wheel who was walking alone of the loads that truck had moved for the others", () => {
    const walk = hub();
    const ana = walk.join("ana", ONE, { ride: true }), zoe = walk.join("zoe", ONE, { alone: true }), ben = walk.join("ben", ONE);
    walk.to(ana, 2350); walk.tick(0.4, ana, "R"); walk.to(ana, 500); walk.tick(1, ana, "F"); walk.to(ana, 0); walk.tick(0.2, ana, "Space"); ana.use();
    walk.tick(1);
    walk.aboard(zoe, 0);
    expect(zoe.sees()).toEqual({ "LOAD-1": HOME });
    zoe.line(true);
    walk.tick(3);
    for (const each of [zoe, ben]) expect(each.sees()).toEqual(ana.sees());
    expect(ana.sees()["LOAD-1"]?.y[0]).toBeLessThan(1700);
  });

  it.each([1, 6])("leaves what is on a truck's forks to whoever drives it, not to one who lifted it while their line was down (%d s)", (wait) => {
    const walk = hub();
    const ana = walk.join("ana", ONE, { ride: true }), ben = walk.join("ben", ONE), cat = walk.join("cat", ONE);
    walk.to(ana, 2350); walk.tick(0.4, ana, "R"); walk.to(ana, 1500); walk.tick(1, ana, "F");
    walk.tick(0.5);
    const real = ben.sees();
    ana.line(false);
    walk.tick(0.4, ana, "R"); walk.to(ana, 0); walk.tick(0.2, ana, "Space"); ana.use();
    expect(ana.sees()).not.toEqual(real);
    // The server gives the seat away once it heard nothing for a while.
    walk.tick(wait + 4);
    walk.aboard(ben, 1.5);
    walk.tick(wait);
    ana.line(true);
    walk.tick(3);
    walk.to(ben, -1500);
    walk.tick(3);
    for (const each of [ana, ben, cat]) expect(each.sees()).toEqual(real);
  });

  it("goes by the later word when someone set a load down while their line was down and another has the truck by now", () => {
    const walk = hub();
    const ana = walk.join("ana", ONE, { ride: true }), ben = walk.join("ben", ONE), cat = walk.join("cat", ONE);
    walk.to(ana, 2350); walk.tick(0.4, ana, "R"); walk.to(ana, 1500);
    walk.tick(0.5);
    ana.line(false);
    walk.tick(1, ana, "F"); walk.to(ana, 0); walk.tick(0.2, ana, "Space"); ana.use();
    walk.tick(5);
    walk.aboard(ben, 1.5);
    expect(ben.name()).toContain("with LOAD-1");
    ana.line(true);
    walk.tick(3);
    walk.agree([ana, ben, cat]);
    expect(ben.sees()["LOAD-1"]).toMatchObject(DOWN);
    expect(ben.name()).not.toContain("with LOAD-1");
  });

  it("has it on one truck after two lift it at once, and in one place when a word comes very late", () => {
    // What Ana does reaches Zoe in 3 seconds and the watcher at once, and what Zoe does takes 3 to reach anyone.
    const walk = hub((from, to) => [from === "zoe" || to === "zoe" ? 3000 : 20]);
    const ana = walk.join("ana", TWO, { ride: true }), zoe = walk.join("zoe", TWO), ben = walk.join("ben", TWO);
    walk.aboard(zoe, 8);
    walk.together(new Map([
      [ana, (function* () { yield* walk.driveTo(ana, 2350); yield* hold(0.3, "R"); yield* walk.driveTo(ana, 1000); yield* hold(0.5, "F"); })()],
      [zoe, (function* () { yield* hold(0.2); yield* walk.driveTo(zoe, 2350); yield* hold(0.3, "R"); })()],
    ]));
    expect(ana.says()).toContain("LOAD-1 is down");
    walk.tick(4);
    walk.agree([ana, zoe, ben]);
    expect(ben.sees()["LOAD-1"]?.z).toEqual([0, 1010]);
    walk.tick(4);
    walk.agree([ana, zoe, ben]);
  });

  it.each([1, 2, 3, 4])("ends the same for everyone, whatever was late, doubled or out of order (%i)", (seed) => {
    let state = seed * 7919;
    const random = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
    let calm = false, lifted = 0;
    // One who gets off says so once, so where the truck was left needs their words in order.
    const leaves = seed % 2 === 1;
    const walk = hub(() => (calm ? [20] : Array.from({ length: random() < 0.3 ? 2 : 1 }, () => random() ** 3 * 2500)), leaves);
    const things: Record<string, Thing> = { ...SHELVED, ZTRUCK: { at: [0, 8000], type: TRUCK, deg: 180 } };
    const ana = walk.join("ana", things, { ride: true }), zoe = walk.join("zoe", things), ben = walk.join("ben", things);
    walk.aboard(zoe, 8);
    /** Again and again: go in under one of them, where they see it, sooner one they didn't have last. Lift it, take it back a little or a long way, put it down and back out. */
    function* busy(who: Person): Generator<readonly Key[]> {
      const north = who === zoe;
      let last = "";
      for (let i = 0; i < 5; i++) {
        const all = Object.entries(who.sees()), [id, at] = all.find(([other]) => other !== last && random() < 0.8) ?? all[0] ?? ["", HOME];
        const near = north ? 8000 - (at.y[1] ?? 0) : at.y[0] ?? 0, high = (at.z[0] ?? 0) > 900;
        for (let n = 0; n < 240; n++) {
          const up = (at.z[0] ?? 0) - Number(who.play.said()?.drive?.controls?.lift ?? 0);
          if (Math.abs(up) < 8) break;
          yield [up > 0 ? "R" : "F"];
        }
        yield* walk.driveTo(who, near - 1150);
        yield* hold(0.3, "R");
        if (who.name().includes("with LOAD")) { lifted++; last = id; }
        const back = near - 1150 - random() * (high && random() < 0.7 ? 80 : 1200);
        yield* walk.driveTo(who, back);
        yield* hold(high ? 0.5 : 0.4, "F");
        yield* walk.driveTo(who, Math.min(back - 1300, 0));
      }
    }
    walk.together(new Map([[ana, busy(ana)], [zoe, busy(zoe)]]));
    if (leaves) { walk.tick(0.5, ana, "Space"); ana.use(); }
    const cat = walk.join("cat", things);
    walk.tick(3);
    calm = true;
    walk.tick(3);
    walk.agree([ana, zoe, ben, cat]);
    expect(lifted).toBeGreaterThan(1);
  });
});

type Person = ReturnType<ReturnType<typeof hub>["join"]>;
