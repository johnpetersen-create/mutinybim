/** @jest-environment node */
// Showcase sheet G-455: a door whose lock, bolt and closer work. Each number here is worked by hand from the sizes, not read back from the part.
import { MeshCache } from "@permitzip/bim-geometry";
import { elementsOfKind, partBodyMeshes, partBodyPoses, PartPlay, partTypeIssues, setPartMeshProvider, type ParamValue, type PartTypeDefinition, useStep } from "@permitzip/bim-kernel";
import manifoldModule, { type ManifoldToplevel } from "manifold-3d";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { DOOR_HAND, HARDWARE_LIST, SHOWCASE_DOOR_HARDWARE } from "../src/seed/showcase-door-hardware";
import { bigLock, BIG_LOCK, doorAnswers, DOOR_MM, workedValue, workingDoor } from "../src/seed/showcase-door-hardware-parts";
import { withShowcaseFixture } from "../testing/showcase";

type Values = Readonly<Record<string, ParamValue>>;
const door = workingDoor(), big = bigLock();
const steps = (n: number) => Array.from({ length: n + 1 }, (_, i) => i / n);
const sin = (deg: number) => Math.sin((deg * Math.PI) / 180);
const at = (def: PartTypeDefinition, values: Values) => {
  const read = (name: string) => workedValue(def, values, name);
  return { latchOut: 19 - read("latch_back"), boltOut: 25 - read("bolt_back"), leaf: def === door ? read("leaf_turn") : 0 };
};
/** A lever turned until its hub's 26.25 mm arm has gone this far sideways, as a share of its full turn. */
const FULL_TURN = (Math.asin(21 / 26.25) * 180) / Math.PI;
const turnedTo = (mm: number) => (Math.asin(mm / 26.25) * 180) / Math.PI / FULL_TURN;
/** The gap between the leaf's edge and the frame: what is out no farther than this holds nothing. */
const GAP = 3;
/**
 * The leaf's angle when it rests on the bolt. Its inside face is 38 mm out from the pin and the frame's corner is 919.5 mm along
 * and 8 mm out, with 0.2 mm left between them.
 */
const AJAR = ((Math.asin(38.2 / Math.hypot(919.5, 8)) - Math.atan2(8, 919.5)) * 180) / Math.PI;

let manifold: ManifoldToplevel;
beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  manifold = await manifoldModule();
  manifold.setup();
});
afterAll(() => setPartMeshProvider(null));

/** Each pair of bodies that share more than `overMm3`, by the solids themselves. */
function through(def: PartTypeDefinition, values: Values, overMm3: number): string[] {
  const solids = partBodyMeshes(def, values).map(({ id, mesh }) => {
    const raw = new manifold.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices });
    raw.merge();
    return { id, solid: new manifold.Manifold(raw) };
  });
  const found = solids.flatMap((a, i) => solids.slice(i + 1).flatMap((b) => {
    const shared = a.solid.intersect(b.solid), volume = shared.volume();
    shared.delete();
    return volume > overMm3 ? [`${a.id} and ${b.id} share ${volume.toFixed(1)} mm³ at ${JSON.stringify(values)}`] : [];
  }));
  for (const { solid } of solids) solid.delete();
  return found;
}

/** The door used as a person would, a thirtieth of a second at a time: what its bodies do on the way. */
function played(values: Values, uses: readonly { readonly use: string; readonly seconds: number }[], near?: () => boolean): Values[] {
  const play = new PartPlay((id) => (id === "door" ? { definition: door, values } : null), () => ["door"]);
  const seen: Values[] = [];
  for (const { use, seconds } of uses) {
    play.use("door", use);
    for (let t = 0; t < seconds; t += 1 / 30) {
      play.step(1 / 30, near);
      seen.push({ ...play.valuesOf("door") });
    }
  }
  return seen;
}

it("has no part-type issues", () => {
  expect(partTypeIssues(door)).toEqual([]);
  expect(partTypeIssues(big)).toEqual([]);
});

it("leaves the latch alone for the lever's first 2 mm, and draws all 19 at the end", () => {
  for (const def of [door, big]) for (const lever of ["inside", "outside"]) {
    const back = (mm: number) => 19 - at(def, { bolt: 0, [lever]: turnedTo(mm) }).latchOut;
    expect(back(1)).toBeCloseTo(0, 6);
    expect(back(2)).toBeCloseTo(0, 6);
    expect(back(7)).toBeCloseTo(5, 6);
    expect(back(12)).toBeCloseTo(10, 6);
    expect(19 - at(def, { bolt: 0, [lever]: 1 }).latchOut).toBeCloseTo(19, 6);
  }
});

it("never has the bolt out past a leaf that is neither shut nor resting on it, whatever is set", () => {
  let out = 0;
  for (const bolt of steps(20)) for (const missed of steps(4)) for (const lever of [0, 0.5, 1]) for (const open of steps(20)) for (const past of [0, 0.03, 1]) {
    const { boltOut, leaf } = at(door, { bolt, missed, outside: lever, open, past });
    if (boltOut <= GAP + 1e-9 || leaf === 0) continue;
    out++;
    if (leaf < AJAR - 1e-6) throw new Error(`${JSON.stringify({ bolt, missed, lever, open, past })}: bolt out ${boltOut}, leaf ${leaf}`);
  }
  expect(out).toBeGreaterThan(1000);
});

it("holds the leaf by its latch: pushing opens it only with a lever turned or the latch already past the strike", () => {
  expect(at(door, { open: 1 })).toMatchObject({ leaf: 0, latchOut: 19 });
  expect(at(door, { open: 1, inside: turnedTo(10) }).leaf).toBe(0);
  const ways: readonly Values[] = [{ inside: 1 }, { outside: 1 }, { past: 1 }];
  for (const free of ways) expect(at(door, { open: 1, ...free }).leaf).toBeCloseTo(90, 6);
  // With the bolt in the strike a lever isn't enough.
  expect(played({ bolt: 1 }, [{ use: "outside_lever", seconds: 6 }]).every((values) => at(door, values).leaf === 0)).toBe(true);
});

it("draws the latch and a thrown bolt together with one turn of the inside lever, and only the latch with the outside one", () => {
  expect(at(door, { bolt: 1, inside: 1 })).toMatchObject({ latchOut: expect.closeTo(0, 6), boltOut: expect.closeTo(0, 6) });
  expect(at(door, { bolt: 1, outside: 1 })).toMatchObject({ latchOut: expect.closeTo(0, 6), boltOut: expect.closeTo(25, 6), leaf: 0 });
  const answers = Object.fromEntries(doorAnswers(door).map((a) => [`${a.control}, ${a.bolted ? "bolted" : "latched"}`, a.leafDeg > 0]));
  expect(answers).toEqual({ "Inside lever, latched": true, "Inside lever, bolted": true, "Outside lever, latched": true, "Outside lever, bolted": false });
});

it.each([["inside_lever", 0], ["inside_lever", 1], ["outside_lever", 0]])("%s with the bolt at %s: latch and bolt are clear of the strike before the leaf leaves it, then it shuts and latches", (use, bolt) => {
  const seen = played({ bolt }, [{ use, seconds: 9 }]).map((values) => at(door, values));
  const first = seen.findIndex(({ leaf }) => leaf > 0);
  expect(first).toBeGreaterThan(0);
  // Its edge has gone less than a millimetre when both are inside the gap.
  const opening = seen.slice(first, seen.findIndex(({ leaf }) => leaf > 80));
  for (const { latchOut, boltOut } of opening.filter(({ leaf }) => 919 * sin(leaf) > 0.8 && 919 * sin(leaf) < 42)) {
    expect(latchOut).toBeLessThanOrEqual(GAP);
    expect(boltOut).toBeLessThanOrEqual(GAP);
  }
  expect(Math.max(...seen.map(({ leaf }) => leaf))).toBeCloseTo(90, 6);
  expect(seen.at(-1)).toMatchObject({ leaf: 0, latchOut: expect.closeTo(19, 6) });
});

it("stays shut when somebody outside tries a bolted door, and opens for whoever is inside", () => {
  const seen = played({ bolt: 1 }, [{ use: "outside_lever", seconds: 8 }]).map((values) => at(door, values));
  expect(Math.max(...seen.map(({ leaf }) => leaf))).toBe(0);
  expect(Math.min(...seen.map(({ latchOut }) => latchOut))).toBeCloseTo(0, 6);
  // Somebody outside is still trying it when somebody inside comes out.
  const both = played({ bolt: 1 }, [{ use: "outside_lever", seconds: 0.5 }, { use: "inside_lever", seconds: 3 }]).map((values) => at(door, values));
  expect(Math.max(...both.map(({ leaf }) => leaf))).toBeCloseTo(90, 6);
});

describe.each(["key", "thumbturn"])("the bolt, thrown with the %s", (use) => {
  const go = (values: Values, uses: Parameters<typeof played>[1], near?: () => boolean) => played(values, uses, near).map((each) => at(door, each));
  const speed = (seen: ReturnType<typeof go>) => Math.max(...seen.slice(1).map(({ leaf }, i) => Math.abs(leaf - (seen[i]?.leaf ?? leaf)) * 30));

  it("goes out and comes back with the door shut", () => {
    const seen = go({}, [{ use, seconds: 1.5 }, { use, seconds: 1.5 }]);
    expect(seen[44]).toMatchObject({ leaf: 0, boltOut: expect.closeTo(25, 6) });
    expect(seen.at(-1)).toMatchObject({ leaf: 0, boltOut: expect.closeTo(0, 6) });
    expect(speed(seen)).toBe(0);
  });

  it("comes out on an open door without moving the leaf, which then rests on it until it is drawn", () => {
    const seen = go({}, [{ use: "inside_lever", seconds: 2.5 }, { use, seconds: 5.5 }, { use, seconds: 2 }]);
    const thrown = seen.slice(75, 75 + 30);
    expect(thrown.every(({ leaf }) => leaf > 89.9)).toBe(true);
    expect(thrown.at(-1)?.boltOut).toBeCloseTo(25, 6);
    expect(seen[239]).toMatchObject({ leaf: expect.closeTo(AJAR, 6), boltOut: expect.closeTo(25, 6) });
    expect(seen.at(-1)).toMatchObject({ leaf: 0, boltOut: expect.closeTo(0, 6), latchOut: expect.closeTo(19, 6) });
    // No faster than the closer ever moves it: 90 degrees in 1.6 seconds, eased.
    expect(speed(seen)).toBeLessThan(90);
  });

  it("is never out in the strike's way, whenever it is thrown", () => {
    for (const after of steps(38).map((share) => share * 7.6)) {
      const seen = go({}, [{ use: "inside_lever", seconds: after }, { use, seconds: 9 }]);
      const wrong = seen.find(({ boltOut, leaf }) => boltOut > GAP + 1e-6 && leaf > 0 && leaf < AJAR - 1e-6);
      expect({ after, wrong }).toEqual({ after, wrong: undefined });
      expect(speed(seen)).toBeLessThan(90);
      expect(seen.at(-1)?.boltOut).toBeCloseTo(25, 6);
    }
  });

  it("moves nobody's leaf by hand: only the closer brings it back, and it waits for anyone near", () => {
    let near = false;
    const play = new PartPlay((id) => (id === "door" ? { definition: door, values: {} } : null), () => ["door"]);
    const run = (seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) play.step(1 / 30, () => near); return at(door, play.valuesOf("door")); };
    play.use("door", "inside_lever");
    run(2.5);
    near = true;
    play.use("door", use);
    expect(run(20)).toMatchObject({ leaf: expect.closeTo(90, 6), boltOut: expect.closeTo(25, 6) });
    near = false;
    expect(run(3).leaf).toBeCloseTo(AJAR, 6);
    // Whoever turns it isn't looked out for, so its own states must leave the leaf where it is, or a finger's width from it.
    for (const { values } of door.interactions?.find(({ id }) => id === use)?.states ?? []) {
      const { open: _, ...own } = values;
      for (const start of [{ open: 0, past: 0 }, { open: 1, past: 1 }, { open: 0.5, past: 0.5 }]) expect(Math.abs(at(door, { ...start, ...own }).leaf - at(door, start).leaf)).toBeLessThanOrEqual(AJAR + 1e-9);
    }
  });

  it("holds against a lever turned straight after it", () => {
    expect(go({}, [{ use, seconds: 0.1 }, { use: "outside_lever", seconds: 8 }]).every(({ leaf }) => leaf === 0)).toBe(true);
    // Drawn, then the lever: the bolt is in before the leaf goes.
    const drawn = go({ bolt: 1 }, [{ use, seconds: 0.1 }, { use: "outside_lever", seconds: 3 }]);
    expect(drawn.at(-1)?.leaf).toBeCloseTo(90, 6);
    expect(drawn.filter(({ leaf }) => leaf > 0).every(({ boltOut }) => boltOut <= GAP)).toBe(true);
  });
});

it("turns the key once round, one way to throw and the other to draw, with its cam in the bolt's notch as the bolt goes", () => {
  for (const def of [door, big]) {
    const play = new PartPlay(() => ({ definition: def, values: { bolt: 0 } }), () => ["it"]);
    for (const way of [1, -1]) {
      play.use("it", "key");
      let most = 0, together = 0;
      for (let t = 0; t < 2.5; t += 1 / 60) {
        play.step(1 / 60);
        const values = play.valuesOf("it"), turned = workedValue(def, values, "key_turn"), { boltOut } = at(def, values);
        most = Math.max(most, turned * way);
        expect(turned * way).toBeGreaterThanOrEqual(0);
        if (boltOut < 0.01 || boltOut > 24.99) continue;
        // The cam's tip is 17.68 mm from the middle and starts at the bottom. The notch starts 12.5 mm behind it and goes with the bolt.
        expect(-17.6777 * sin(turned)).toBeCloseTo(boltOut - 12.5, 3);
        together++;
      }
      expect(most).toBeCloseTo(360, 6);
      expect(together).toBeGreaterThan(3);
      expect(workedValue(def, play.valuesOf("it"), "key_turn")).toBe(0);
    }
  }
});

it("brings the leaf back to rest if someone pulls it off the bolt, and shuts it properly once the bolt is in", () => {
  const seen = played({}, [{ use: "inside_lever", seconds: 2.5 }, { use: "key", seconds: 5.5 }, { use: "outside_lever", seconds: 9 }, { use: "inside_lever", seconds: 9 }]).map((values) => at(door, values));
  expect(Math.max(...seen.slice(240, 510).map(({ leaf }) => leaf))).toBeCloseTo(90, 6);
  expect(seen[509]).toMatchObject({ leaf: expect.closeTo(AJAR, 6), boltOut: expect.closeTo(25, 6) });
  expect(seen.at(-1)).toMatchObject({ leaf: 0, boltOut: expect.closeTo(0, 6), latchOut: expect.closeTo(19, 6) });
});

it("works one door at a time: a lever or a key on it leaves a second copy, and a second big lock, alone", () => {
  for (const def of [door, big]) {
    for (const use of ["inside_lever", "outside_lever", "thumbturn", "key"]) {
      const touched = new Set<string>();
      const play = new PartPlay((id) => (id === "a" || id === "b" ? { definition: def, values: {} } : null), () => ["a", "b"], ({ element }) => touched.add(element));
      play.use("a", use);
      for (let t = 0; t < 7; t += 1 / 30) play.step(1 / 30);
      expect([...touched]).toEqual(["a"]);
      expect(play.usedIds()).toEqual(["a"]);
    }
  }
});

it("looks the same to someone who joins the walk at any moment, once what is moving has got there", () => {
  const uses = ["inside_lever", "outside_lever", "thumbturn", "key"];
  const one = () => new PartPlay((id) => (id === "door" ? { definition: door, values: {} } : null), () => ["door"]);
  const run = (play: PartPlay, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) play.step(1 / 30); };
  const looks = (play: PartPlay) => { const { latchOut, boltOut, leaf } = at(door, play.valuesOf("door")); return [latchOut, boltOut, leaf].map((n) => Math.round(n * 1e4) / 1e4); };
  const wrong: string[] = [];
  for (const first of uses) for (const second of uses) for (const gap of [0.4, 2.5, 5]) for (const joinsAfter of [0.2, 1, 3]) {
    const host = one(), late = one();
    host.use("door", first);
    run(host, gap);
    host.use("door", second);
    run(host, joinsAfter);
    for (const state of host.states()) late.place(state);
    run(host, 9);
    run(late, 9);
    if (looks(host).join() !== looks(late).join()) wrong.push(`${first}, ${gap} s, ${second}, joined ${joinsAfter} s later: ${looks(host).join()} here, ${looks(late).join()} there`);
  }
  expect(wrong).toEqual([]);
  // The leaf stands open and the bolt is out in front of it, before the closer has gone anywhere.
  const host = one(), late = one();
  host.use("door", "inside_lever");
  run(host, 2.5);
  host.use("door", "thumbturn");
  run(host, 1);
  for (const state of host.states()) late.place(state);
  late.step(1 / 30);
  expect(looks(host)).toEqual([19, 25, 90]);
  expect(looks(late)).toEqual([19, 25, 90]);
});

it.each([["shut", 0], ["open", 2.5]])("looks the same to someone else in the walk when the key is turned with the door %s", (_how, after) => {
  const one = () => new PartPlay((id) => (id === "door" ? { definition: door, values: {} } : null), () => ["door"]);
  const here = one(), there = one();
  const both = (seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) for (const play of [here, there]) play.step(1 / 30); };
  // As a walk tells it: the state it went to, and where that left what it moves.
  const work = (id: string) => {
    const use = door.interactions?.find((each) => each.id === id);
    if (!use) throw new Error(`the door has no ${id}`);
    const to = useStep(use, here.valueOf("door", use));
    here.use("door", id, to);
    there.use("door", id, to, "peer", here.reachedBy("door", id));
  };
  if (after > 0) work("inside_lever");
  both(after);
  work("key");
  both(0.4);
  expect(Math.abs(Number(there.valuesOf("door").key))).toBeGreaterThan(0.3);
  for (let i = 0; i < 9; i++) {
    expect(there.valuesOf("door")).toEqual(here.valuesOf("door"));
    both(1);
  }
});

it("keeps both closer arms on their pins through the swing", () => {
  const { pin, closer: { spindle, shoe, mainArm, forearm } } = DOOR_MM;
  let widest = 0;
  for (const open of steps(60)) {
    const leaf = at(door, { open, past: 1 }).leaf, a = (-leaf * Math.PI) / 180;
    // Where the spindle is by the leaf's own turn, and the elbow by the two arms' lengths, on the room's side.
    const [rx, ry] = [spindle.x - pin.x, spindle.y - pin.y];
    const s = { x: pin.x + rx * Math.cos(a) - ry * Math.sin(a), y: pin.y + rx * Math.sin(a) + ry * Math.cos(a) };
    const [dx, dy] = [shoe.x - s.x, shoe.y - s.y], apart = Math.hypot(dx, dy);
    const along = (mainArm ** 2 - forearm ** 2 + apart ** 2) / (2 * apart), off = Math.sqrt(mainArm ** 2 - along ** 2);
    const elbows = [1, -1].map((side) => ({ x: s.x + (along * dx - side * off * dy) / apart, y: s.y + (along * dy + side * off * dx) / apart }));
    const poses = new Map(partBodyPoses(door, { open, past: 1 }).map((body) => [body.id, body.transform]));
    const put = (body: string, x: number, y: number) => {
      const m = poses.get(body);
      if (!m) throw new Error(`no ${body}`);
      return { x: m[0] * x + m[4] * y + m[12], y: m[1] * x + m[5] * y + m[13] };
    };
    const apartFrom = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
    const drawn = spindle.x + mainArm;
    expect(apartFrom(put("arm", spindle.x, spindle.y), s)).toBeLessThan(0.01);
    const elbow = put("arm", drawn, spindle.y);
    expect(Math.min(...elbows.map((e) => apartFrom(e, elbow)))).toBeLessThan(0.01);
    expect(apartFrom(put("forearm", drawn, spindle.y), elbow)).toBeLessThan(0.01);
    expect(apartFrom(put("forearm", drawn + forearm, spindle.y), shoe)).toBeLessThan(0.01);
    widest = Math.max(widest, leaf);
  }
  expect(widest).toBeCloseTo(90, 6);
});

it("passes nothing through anything else on the door", () => {
  const poses: Values[] = [
    ...steps(8).map((open) => ({ open, past: 1 })), ...steps(12).map((i) => ({ open: 0.05 + 0.08 * i, past: 1 })), ...steps(6).map((bolt) => ({ bolt })),
    ...steps(6).map((inside) => ({ bolt: 1, inside })), ...steps(4).map((outside) => ({ bolt: 1, outside })), ...steps(12).map((key) => ({ key, bolt: key })), ...steps(12).map((key) => ({ key: -key, bolt: 1 - key })),
    ...played({ bolt: 1 }, [{ use: "inside_lever", seconds: 8 }]).filter((_, i) => i % 6 === 0),
    ...played({}, [{ use: "inside_lever", seconds: 2.5 }, { use: "key", seconds: 5.5 }, { use: "thumbturn", seconds: 1.5 }]).slice(75).filter((_, i) => i % 5 === 0),
  ];
  expect(poses.flatMap((values) => through(door, values, 0.5))).toEqual([]);
}, 60_000);

it("passes nothing through anything else in the lock on the stand", () => {
  const poses: Values[] = [
    ...steps(12).map((bolt) => ({ bolt })), ...[0, 0.5, 1].flatMap((bolt) => steps(12).map((inside) => ({ bolt, inside }))), ...steps(6).map((outside) => ({ bolt: 1, outside })), ...steps(6).map((outside) => ({ bolt: 0, inside: 1, outside })),
    ...steps(24).map((key) => ({ key, bolt: key })), ...steps(24).map((key) => ({ key: -key, bolt: 1 - key })),
  ];
  // Four times the size is 64 times the volume.
  expect(poses.flatMap((values) => through(big, values, 10))).toEqual([]);
}, 60_000);

it("moves the lock on the stand as the door's moves, four times as far", () => {
  const where = (def: PartTypeDefinition, values: Values, body: string) => partBodyPoses(def, values).find(({ id }) => id === body)!.transform;
  const cases: readonly Values[] = [{ bolt: 1, inside: 0.6 }, { bolt: 0.4 }, { bolt: 1, outside: 1 }, { bolt: 0, inside: 1 }];
  for (const values of cases) for (const body of ["latch", "bolt"]) {
    expect(where(big, values, body)[12]).toBeCloseTo(BIG_LOCK.scale * where(door, values, body)[12], 6);
  }
  expect(where(big, { bolt: 0, inside: 1 }, "latch")[12]).toBeCloseTo(-76, 6);
});

describe("on its sheet", () => {
  const showcase = withShowcaseFixture();
  it("lists only what is on the door, and names every body that moves", () => {
    const moving = (door.model as unknown as { readonly joints: readonly { readonly kind: string; readonly child: string }[] }).joints.filter(({ kind }) => kind !== "fixed").map(({ child }) => child);
    expect(HARDWARE_LIST.flatMap(({ bodies }) => bodies).sort()).toEqual([...moving].sort());
  });
  it("prints the hand it has: from the key side the hinges are on the left and the leaf comes toward you", () => {
    const pose = (id: string, values: Values) => partBodyPoses(door, values).find((body) => body.id === id)!.transform;
    // Somebody at the key looks along +y, so their left is -x and toward them is -y.
    expect(DOOR_MM.pin.x).toBeLessThan(0);
    const open = pose("leaf", { open: 1, past: 1 });
    expect(open[1] * 400 + open[13]).toBeLessThan(-400);
    expect(DOOR_HAND).toEqual({ name: "Left hand reverse", code: "LHR" });
    const text = JSON.stringify(Object.values(showcase().elements).filter((el) => el.kind === "drawing_item" && el.id.startsWith("note-g455")));
    expect(text).toContain("HARDWARE, LEFT HAND REVERSE (LHR)");
    expect(text).toContain("LHR, KEY SIDE");
  });
  it("stands in the Showcase in its own hidden group, unbolted, with the lock on the stand bolted", () => {
    const parts = elementsOfKind(showcase().elements, "part").filter(({ mark }) => mark === "DOOR-1" || mark === "LOCK-1");
    expect(parts.map(({ id }) => id).sort()).toEqual([SHOWCASE_DOOR_HARDWARE.door.partId, SHOWCASE_DOOR_HARDWARE.lock.partId].sort());
    expect(at(door, {})).toMatchObject({ boltOut: 0, latchOut: 19 });
    expect(at(big, {})).toMatchObject({ boltOut: 25, latchOut: 19 });
  });
});
