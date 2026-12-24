import { building, defineScript, equipment, games, parts, units, type GameActivity, type PartBuilder } from "@permitzip/bim-script";

const mm = units.mm;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a small kitchen and dining room, and saved a dinner service to play in it as the chef or the server, with a host who greets people, a locked cabinet and an order bell." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    // A door people open and shut: the oven and the reach-in both have one.
    const hingedDoor = (part: PartBuilder, name: string, width: number, y: number, base: number, height: number) => {
      part.instanceParam("door", { label: "Door angle", kind: "angle", min: 0, max: 100, default: 0 });
      part.box({ length: mm(width), width: mm(40), height: mm(height) }, { y: mm(y), base: mm(base), id: "leaf" });
      part.mechanism({
        bodies: [{ id: "door", name: "Door", features: ["leaf"] }],
        joints: [{ kind: "revolute", id: "hinge", name: "Door hinge", parent: "ground", child: "door", axis: { at: { x: -width / 2, y, z: 0 }, along: "z" }, value: { formula: "-door" } }],
        closures: [],
      });
      part.interaction({ id: "door", name, trigger: "use", body: "door", seconds: 0.5, states: [{ name: "Shut", action: "Shut", values: { door: 0 } }, { name: "Open", action: "Open", values: { door: 100 } }] });
    };
    const oven = parts.part("Range with oven", { type: "900 wide", category: "generic" });
    // Open inside, so what goes in shows when the door does.
    oven.box({ length: mm(900), width: mm(700), height: mm(60) }, { y: mm(20), base: mm(840), id: "cooktop" });
    oven.box({ length: mm(900), width: mm(700), height: mm(150) }, { y: mm(20), id: "base" });
    oven.box({ length: mm(900), width: mm(40), height: mm(690) }, { y: mm(350), base: mm(150), id: "back" });
    for (const x of [-430, 430]) oven.box({ length: mm(40), width: mm(700), height: mm(690) }, { x: mm(x), y: mm(20), base: mm(150) });
    hingedDoor(oven, "Oven door", 800, -350, 150, 550);
    const fridge = parts.part("Reach-in refrigerator", { type: "750 wide", category: "generic" });
    fridge.box({ length: mm(750), width: mm(700), height: mm(2000) }, { y: mm(20), id: "case" });
    hingedDoor(fridge, "Refrigerator door", 720, -350, 100, 1850);
    const cabinet = parts.part("Wine cabinet", { type: "600 wide", category: "generic" });
    cabinet.box({ length: mm(600), width: mm(700), height: mm(1800) }, { y: mm(20), id: "case" });
    hingedDoor(cabinet, "Wine cabinet", 560, -350, 100, 1650);
    const key = parts.part("Key", { type: "On a ring", category: "generic" });
    key.box({ length: mm(120), width: mm(40), height: mm(12) }, {});
    // The bell the chef rings when the plate is up.
    const bell = parts.part("Pass bell", { type: "Counter", category: "generic" });
    bell.instanceParam("press", { label: "Press depth", kind: "length", min: 0, max: 12, default: 0 });
    bell.cylinder({ diameter: mm(110), height: mm(50) }, { id: "dome" });
    bell.cylinder({ diameter: mm(25), height: mm(25) }, { base: mm(50), id: "button" });
    bell.mechanism({
      bodies: [{ id: "button", name: "Button", features: ["button"] }],
      joints: [{ kind: "prismatic", id: "travel", name: "Button travel", parent: "ground", child: "button", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: "-press" } }],
      closures: [],
    });
    bell.interaction({ id: "ring", name: "Bell", trigger: "use", seconds: 0.06, returnAfterSeconds: 0.1, states: [{ name: "Up", values: { press: 0 } }, { name: "Down", action: "Ring", values: { press: 12 } }] });
    const counter = parts.part("Counter", { type: "1800 x 700", category: "generic" });
    counter.box({ length: mm(1800), width: mm(700), height: mm(900) });
    const table = parts.part("Dining table", { type: "900 round", category: "generic" });
    table.cylinder({ diameter: mm(120), height: mm(720) });
    table.cylinder({ diameter: mm(900), height: mm(30) }, { base: mm(720) });
    const bird = parts.part("Roast turkey", { type: "On a platter", category: "generic" });
    bird.cylinder({ diameter: mm(420), height: mm(20) });
    bird.cylinder({ diameter: mm(260), height: mm(170) }, { base: mm(20) });

    ctx.edit({
      type: "save_part_types",
      types: ([["oven", oven.build()], ["fridge", fridge.build()], ["cabinet", cabinet.build()], ["key", key.build()], ["bell", bell.build()], ["counter", counter.build()], ["table", table.build()], ["bird", bird.build()]] as const).map(([id, definition]) => ({ typeId: `example.game-${id}`, definition })),
    });

    const level = building.level(ctx, { name: "Restaurant", elevation: mm(0) });
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    building.floor(ctx, { level, points: [at(-2500, -7000), at(5500, -7000), at(5500, 3000), at(-2500, 3000)], thickness: mm(150) });
    const place = (type: string, mark: string, x: number, y: number, height = mm(0)) =>
      equipment.place(ctx, { level, type: `example.game-${type}`, mark, at: at(x, y), height });
    const range = place("oven", "Range", 0, 2400);
    const reachIn = place("fridge", "Reach-in", 4500, 2400);
    const wine = place("cabinet", "Wine", -1900, 2400);
    place("counter", "Prep counter", 2200, 2400);
    place("counter", "Pass", 1000, -1000);
    const passBell = place("bell", "Bell", 1700, -1000, mm(900));
    place("table", "Table 1", 0, -5500);
    place("table", "Table 2", 3500, -5500);
    const cellarKey = place("key", "Cabinet key", 0, -5500, mm(750));
    const turkey = place("bird", "Turkey", 2200, 2400, mm(900));

    // The rules are data on a 3D view. Take a role, or watch NPCs play them all.
    const dinner = games.save(ctx, {
      name: "Dinner service",
      title: "Dinner before the clock",
      intro: "Roast the turkey, plate it and get it to table 2. Keep the refrigerator shut.",
      level, timeLimitSeconds: 120, pointsPerSecondLeft: 1,
      // Names the rest of the game uses. Fill them in again to play it in another restaurant.
      parts: { oven: range, reachIn: reachIn, bell: passBell, wine, key: cellarKey, turkey },
      places: {
        cook: at(0, 1300),
        inOven: { ...at(0, 2400), radius: mm(1300) },
        pass: { ...at(1000, -1000), radius: mm(1100) },
        byBell: at(1700, -200),
        kitchen: { ...at(1000, 1400), size: at(7000, 2800),
          // A loud kitchen: come close to be heard. In the dining room voices carry as they do anywhere.
          hearing: { fullWithin: mm(1500), faintFrom: mm(8000) } },
        table1: at(-900, -5000), table2: at(3500, -4600),
        onTable2: { ...at(3500, -5500), radius: mm(1200) },
      },
      counters: [{ id: "bottles", label: "Bottles found" }],
      roles: [
        { id: "chef", name: "Chef", start: at(1000, 500) },
        { id: "server", name: "Server", start: at(-1500, -3000) },
        // Nobody plays the host. It walks its round and has nothing it must do.
        { id: "host", name: "Host", start: "table1", npc: true, avatar: "builtin:avatar-robot@1", does: [{ kind: "patrol", places: ["table2", "table1"] }, { kind: "say", text: "Welcome in" }, { kind: "wait", seconds: 8 }] },
      ],
      items: [{ part: "turkey", name: "Turkey", at: at(2200, 1500) }, { part: "key", name: "Cabinet key", at: "table1" }],
      objectives: [
        { id: "preheat", label: "Open the oven", role: "chef", kind: "use", part: "oven", interaction: "door", state: "Open", at: "cook", points: 10 },
        { id: "load", label: "Put the turkey in the oven", role: "chef", kind: "bring", part: "turkey", at: "inOven", height: mm(150), points: 20, after: ["preheat"] },
        { id: "shut", label: "Shut the oven", role: "chef", kind: "use", part: "oven", interaction: "door", state: "Shut", at: "cook", points: 10, after: ["load"] },
        { id: "set", label: "Set table 2", role: "server", kind: "stay", at: "table2", seconds: 6, points: 10 },
        { id: "roast", label: "Stay by the oven while it roasts", role: "chef", kind: "stay", at: "cook", seconds: 15, points: 20, after: ["shut"] },
        { id: "check", label: "Open the oven: it's done", role: "chef", kind: "use", part: "oven", interaction: "door", state: "Open", at: "cook", points: 10, after: ["roast"] },
        { id: "plate", label: "Carry the turkey to the pass", role: "chef", kind: "bring", part: "turkey", at: "pass", height: mm(900), points: 20, after: ["check"] },
        { id: "ring", label: "Ring the bell", role: "chef", kind: "use", part: "bell", interaction: "ring", at: "byBell", points: 10, after: ["plate"] },
        { id: "serve", label: "Serve table 2 while it's hot", role: "server", kind: "bring", part: "turkey", at: "onTable2", height: mm(750), points: 50, after: ["ring", "set"], withinSeconds: 20, latePoints: 25 },
      ],
      penalties: [
        { id: "cold", label: "Opened the refrigerator", points: 5, when: { kind: "used", part: "reachIn", interaction: "door", state: "Open" } },
        { id: "line", label: "Server in the kitchen", role: "server", points: 10, when: { kind: "enter", place: "kitchen" } },
      ],
      // The cabinet opens only for whoever carries its key.
      locks: [{ part: "wine", if: [{ kind: "holds", part: "key" }], say: "Locked. The key is on table 1." }],
      rules: [
        { id: "order-up", when: { kind: "state", part: "bell", interaction: "ring", state: "Down" }, do: [{ kind: "sound", sound: "bell", place: "pass" }, { kind: "say", text: "Order up!", place: "pass" }] },
        { id: "left-open", when: { kind: "state", part: "reachIn", interaction: "door", state: "Open" }, afterSeconds: 10, if: [{ kind: "state", part: "reachIn", interaction: "door", state: "Open" }], do: { kind: "say", text: "The refrigerator is still open" } },
        { id: "found", when: { kind: "state", part: "wine", interaction: "door", state: "Open" }, times: 1, do: [{ kind: "count", counter: "bottles", by: 1 }, { kind: "count", counter: "score", by: 15 }, { kind: "sound", sound: "cheer" }] },
        { id: "hurry", when: { kind: "timer", seconds: 90 }, do: [{ kind: "say", text: "30 seconds left" }, { kind: "sound", sound: "chime" }] },
      ],
      // Everyone goes around the pass, not through it.
      aisles: [
        [at(-1000, 1300), at(4500, 1300)],
        [at(1000, 1300), at(1000, -200), at(1700, -200)],
        [at(-1000, 1300), at(-1000, -2000), at(3500, -2000), at(3500, -4600)],
      ],
    });

    // Does the line work? Nobody has to play it to find out.
    const run = games.simulate(ctx, dinner);
    ctx.report("Dinner served in seconds", Math.round(run.elapsedSeconds));
    ctx.report("Score with NPCs in both roles", run.score);
    for (const role of run.roles) ctx.report(`${role.name}: walked m, waited s`, [Math.round(role.walkedMm / 100) / 10, Math.round(role.waitingSeconds)]);
    // And does the lock hold? Send the server as a person would go: straight to the cabinet, then with the key.
    const tries = (first: readonly GameActivity[]) => games.simulate(ctx, dinner, { maxSeconds: 60, people: { server: [...first, { kind: "use", part: "wine", interaction: "door", state: "Open" }] } });
    ctx.report("Bottles found without and with the key", [tries([]), tries([{ kind: "pick", part: "key" }])].map((played) => played.counters[0]?.value ?? 0));
    ctx.label("Dinner service to play in 3D: open the view, press W and pick a role");
  },
});
