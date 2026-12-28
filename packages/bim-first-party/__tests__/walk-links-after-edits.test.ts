/**
 * @jest-environment node
 *
 * The circuits, switch legs and control links people walk through, followed
 * from one edit to the next, are the same as reading the whole model afresh.
 */
import { asElementId, draftElements, EffectIndex, EffectRun, freezeElements, UsableIndex, type BimElement, type PartInstance, type Room, type ServiceLink, type Zone } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ELECTRICAL_PACK } from "@permitzip/bim-pack-electrical";
import { MECHANICAL_PACK } from "@permitzip/bim-pack-mechanical";
import { Building, loadType } from "../../bim-kernel/__tests__/fixtures/electrical-building";

type Elements = Readonly<Record<string, BimElement>>;
const LEG = "electrical.switch_leg";
const inPacks = (work: () => void) => withPackSet(PackSet.create([ELECTRICAL_PACK, MECHANICAL_PACK]), work);

/** Links kept across edits, with what someone has turned off on the way. */
function following(start: Elements) {
  const [uses, index] = [new UsableIndex(), new EffectIndex()];
  let elements = freezeElements({ ...start });
  uses.read(elements);
  index.read(elements, uses);
  const run = new EffectRun(index.graph);
  return {
    uses, index, run,
    now: () => elements,
    edit(changes: Readonly<Record<string, BimElement | null>>) {
      const next = draftElements(elements);
      for (const [id, el] of Object.entries(changes)) {
        if (el) next[asElementId(id)] = el;
        else delete next[asElementId(id)];
      }
      elements = freezeElements(next);
      uses.read(elements);
      const done = index.read(elements, uses);
      if (done) run.follow(done);
    },
  };
}

it("carries a change at a disconnect or a panel down to the door", () => {
  inPacks(() => {
    const b = new Building();
    b.place("ds", "panel480", { panel_name: "DS" }, "DS");
    b.place("lp", "panel480", { panel_name: "LP" }, "LP", { x: 2000, y: 0 });
    b.place("door", "receptacle", { voltage: 277 }, "D-1", { x: 4000, y: 0 });
    b.ok({ type: "create_service_link", linkId: "feeder", sourceId: "ds", positions: [1, 3, 5], members: [{ elementId: "lp" }] });
    b.ok({ type: "create_service_link", linkId: "c1", sourceId: "lp", positions: [1], members: [{ elementId: "door" }] });
    const { [asElementId("ds")]: panel } = b.head.elements;
    const type = panel?.kind === "part" ? b.head.elements[panel.typeId] : undefined;
    if (type?.kind !== "part_type") throw new Error("the panel was placed");
    const at = following(b.head.elements);
    expect(at.uses.usesOf("ds").map((u) => u.name)).toEqual(["Circuits 1,3,5"]);

    // Its type becomes a disconnect, so it has one switch, and that stops the door three links on.
    at.edit({ [type.id]: { ...type, definition: { ...type.definition, familyName: "Disconnect switch" } } });
    const main = at.index.graph.handle("ds");
    expect(main?.name).toBe("Switch");
    at.run.put(main?.node ?? "", false);
    expect([at.run.without("door"), at.run.because("door")]).toEqual(["No power", ["DS switch"]]);

    // The feeder leaves the panel, comes back, and the circuit moves to a panel nobody turned off.
    const { feeder, c1 } = at.now() as Record<string, ServiceLink>;
    if (!feeder || !c1) throw new Error("the circuits were made");
    at.edit({ feeder: null });
    expect(at.run.isSupplied("door")).toBe(true);
    at.edit({ feeder });
    expect(at.run.isSupplied("door")).toBe(false);
    at.edit({ lp2: { ...at.now()[asElementId("lp")], id: asElementId("lp2") } as PartInstance, c1: { ...c1, source: { ...c1.source, elementId: asElementId("lp2") } } });
    expect([at.run.isSupplied("lp"), at.run.isSupplied("door")]).toEqual([false, true]);
  });
});

it("says the same after many edits as reading the model afresh", () => {
  inPacks(() => {
    const b = new Building();
    for (const id of ["p0", "p1"]) b.place(id, "panel480", { panel_name: id }, id);
    b.place("p2", "panel208", { panel_name: "p2" }, "p2");
    b.place("lt", "light", { voltage: 277, load_va: 40 }, "lt");
    b.place("fan", "mech1", {}, "fan");
    for (const [id, familyName] of [["one", "Switch, single pole"], ["three", "Switch, three-way"], ["stat", "Thermostat"]] as const) {
      b.ok({ type: "place_part", partId: id, typeId: `type-${id}`, partType: { ...loadType("Device", "electrical_device", 1), familyName }, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: id, values: {} });
    }
    b.ok({ type: "create_service_link", linkId: "c", sourceId: "p0", positions: [1], members: [{ elementId: "lt" }] });
    const seeds = b.head.elements as Record<string, BimElement>;
    const link = seeds.c as ServiceLink;

    let seed = 11;
    const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const oneOf = <T>(list: readonly T[]): T => { const found = list[pick(list.length)]; if (found === undefined) throw new Error("nothing to pick"); return found; };
    const LIGHTS = Array.from({ length: 8 }, (_, i) => `lt${i}`);
    const DEVICES = Array.from({ length: 6 }, (_, i) => `s${i}`);
    const LINKS = Array.from({ length: 7 }, (_, i) => `c${i}`);
    const PANELS = ["p0", "p1", "p2"];
    const at = { x: 0, y: 0 };
    const edits: (() => readonly [string, BimElement | null])[] = [
      () => {
        const id = oneOf([...LIGHTS, ...DEVICES]);
        const was = seeds[LIGHTS.includes(id) ? "lt" : oneOf(["one", "one", "three", "stat"])] as PartInstance;
        const values = pick(5) ? { ...was.values, [LEG]: oneOf(["a", "b"]) } : was.values;
        return [id, { ...was, id: asElementId(id), mark: id, position: { ...at, x: pick(8) * 1000 }, values, served: pick(5) ? { power: asElementId(oneOf(LINKS)) } : {} } as PartInstance];
      },
      () => {
        const id = oneOf(LINKS);
        const members = [...LIGHTS, ...DEVICES, ...PANELS, "fan"].filter(() => pick(4) === 0).map((m) => ({ elementId: asElementId(m), connector: "power" }));
        const control = pick(3) === 0;
        return [id, {
          ...link, id: asElementId(id), description: id, members,
          ...(control ? { trade: "mechanical" as const, design: { mechanical: { kind: "control" } } } : {}),
          source: { ...link.source, elementId: asElementId(oneOf(control ? DEVICES : PANELS)), positions: control ? [] : [pick(9) + 1] },
        } as ServiceLink];
      },
      () => {
        const x = pick(6) * 1000;
        const id = oneOf(["r0", "r1", "r2"]);
        return [id, {
          id: asElementId(id), version: 1, authoredRev: {}, partition: { level: "lvl-1", zone: "Z1", discipline: "architecture" }, kind: "room", number: id, name: id, areaSqM: 10,
          outline: [{ x: x - 500, y: -2000 }, { x: x + 2500, y: -2000 }, { x: x + 2500, y: 2000 }, { x: x - 500, y: 2000 }],
        } as Room];
      },
      () => ["z0", { id: asElementId("z0"), kind: "zone", version: 1, authoredRev: {}, name: "Zone", purpose: "thermal", spaceIds: [asElementId(oneOf(["sp0", "sp1"]))], servedBy: asElementId("fan") } as Zone],
      () => {
        const id = oneOf(["sp0", "sp1"]);
        const x = pick(6) * 1000;
        return [id, {
          id: asElementId(id), kind: "space", version: 1, authoredRev: {}, number: id, name: id, levelId: asElementId("lvl-1"), origin: { kind: "drawn" },
          bounds: { kind: "outline", outline: [{ x: x - 500, y: -2000 }, { x: x + 2500, y: -2000 }, { x: x + 2500, y: 2000 }, { x: x - 500, y: 2000 }] },
        } as BimElement];
      },
      () => {
        const type = seeds[(seeds.p2 as PartInstance).typeId];
        if (type?.kind !== "part_type") throw new Error("the panel has a type");
        return [type.id, { ...type, definition: { ...type.definition, familyName: oneOf(["Panelboard", "Disconnect switch"]), typeValues: { ...type.definition.typeValues, mains: oneOf(["MLO", "225A MCB"]) } } }];
      },
      () => [oneOf([...LIGHTS, ...DEVICES, ...LINKS, "r0", "z0", "sp0", "fan"]), null],
      () => ["fan", seeds.fan ?? null],
    ];

    const { [asElementId("lt")]: _lamp, ...start } = b.head.elements;
    const kept = following(start);
    const threw = new Map<string, boolean>();
    const seen = { stopped: 0, legs: 0, calls: 0, unstated: 0 };
    for (let i = 0; i < 500; i++) {
      const change = Object.fromEntries(Array.from({ length: pick(3) + 1 }, () => oneOf(edits)()));
      kept.edit(change);
      const nodes = [...kept.index.graph.handled()].flatMap((id) => kept.index.graph.handlesOf(id)).map((h) => h.node).sort();
      if (nodes.length > 0) {
        const node = oneOf(nodes);
        threw.set(node, pick(3) === 0);
        kept.run.put(node, threw.get(node) ?? true);
      }
      const fresh = following(kept.now());
      for (const [node, on] of threw) fresh.run.put(node, on);
      const told = ({ uses, index: { graph }, run }: ReturnType<typeof following>) => ({
        loops: graph.loops, unstated: graph.unstated, stopped: [...run.stopped()].sort(), handled: [...graph.handled()].sort(),
        parts: [...LIGHTS, ...DEVICES, ...PANELS, "fan"].map((p) => [p, run.isRunning(p), run.isSupplied(p), run.because(p).sort(), uses.usesOf(p).map((u) => [u.id, u.name, u.works]), graph.handlesOf(p)]),
      });
      const [a, z] = [told(kept), told(fresh)];
      expect(a).toEqual(z);
      seen.stopped += z.stopped.length;
      seen.unstated += z.unstated.length;
      seen.legs += nodes.filter((n) => n.startsWith("electrical:switch:")).length;
      seen.calls += nodes.filter((n) => n.startsWith("mechanical:call:")).length;
    }
    // The edits did reach every kind of link.
    expect(Object.values(seen).every((n) => n > 50)).toBe(true);
  });
});
