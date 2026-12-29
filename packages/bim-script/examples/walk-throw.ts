// SPDX-License-Identifier: Apache-2.0
// npm run example -- walk-throw
import { building, defineScript, equipment, games, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    const mm = units.mm;
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const level = building.level(ctx, { name: "Throw practice", elevation: mm(0) });
    building.floor(ctx, { level, points: [at(-3500, -3500), at(3500, -3500), at(3500, 6500), at(-3500, 6500)], thickness: mm(120) });
    const ball = parts.part("Practice ball", { type: "230 mm", category: "generic" });
    const hoop = parts.part("Rebound board", { type: "458 mm opening", category: "generic" });
    const leather = ball.material({ id: "leather", name: "Orange leather", color: "#bc531d", roughness: 0.8 });
    const red = hoop.material({ id: "rim", name: "Coated steel", color: "#de4523", roughness: 0.35 });
    const axis = [[mm(0), mm(0)], [mm(0), mm(1)]] as const;
    ball.revolve(parts.polygon(Array.from({ length: 25 }, (_, i) => {
      const a = Math.PI * i / 24;
      return [mm(i === 24 ? 0 : 115 * Math.sin(a)), mm(115 * (1 - Math.cos(a)))] as const;
    })), { axis, on: "front", material: leather });
    const seams = ball.material({ id: "seams", name: "Rubber channels", color: "#302620", roughness: 0.86 });
    for (const on of ["plan", "side", "front"] as const) {
      const h = on === "plan" ? 115 : 0;
      ball.extrude(parts.circle(mm(232)).hole(parts.circle(mm(226))).at(mm(0), mm(115 - h)),
        { on, from: mm(h - 2.5), to: mm(h + 2.5), material: seams });
    }
    hoop.revolve(parts.polygon(Array.from({ length: 16 }, (_, i) => {
      const a = Math.PI * i / 8;
      return [mm(239 + 10 * Math.cos(a)), mm(2440 + 10 * Math.sin(a))] as const;
    })), { axis, on: "front", material: red });
    hoop.box({ length: mm(1800), width: mm(35), height: mm(1050) }, { y: mm(397.5), base: mm(2290) });
    hoop.box({ length: mm(110), width: mm(158), height: mm(38) }, { y: mm(310), base: mm(2410), material: red });
    hoop.box({ length: mm(100), width: mm(100), height: mm(3200) }, { y: mm(465) });
    ctx.edit({ type: "save_part_types", types: [
      { typeId: "example.practice-ball", definition: ball.build() },
      { typeId: "example.rebound-board", definition: hoop.build() },
    ] });
    const shot = equipment.place(ctx, { level, type: "example.practice-ball", mark: "Ball", at: at(0, 750) });
    const ring = equipment.place(ctx, { level, type: "example.rebound-board", mark: "Target", at: at(0, 4000) });
    const game = games.save(ctx, {
      level, name: "Three in a minute", timeLimitSeconds: 60,
      intro: "E picks up. Aim down to dribble, level at your teammate on the right to pass, up to shoot. Try 11° at the line. Make three baskets. Misses cost time.",
      parts: { ball: shot, ring }, places: { wing: { ...at(2600, 1700), turnDeg: 215 }, line: { ...at(0, 0), turnDeg: 90 }, goal: { ...at(0, 0), part: "ring" } },
      roles: [{ id: "player", name: "Player", start: "line" }, { id: "wing", name: "Teammate", start: "wing", npc: true }],
      items: [{ part: "ball", name: "Ball", toss: { target: "goal", radius: mm(115), release: mm(1700), loftDeg: 48, speedPerSecond: mm(7100),
        height: mm(2440), opening: mm(229), edge: mm(10), bounce: 0.7, returnSeconds: 3,
        handling: { passSpeedPerSecond: mm(8500), reach: mm(680), pushPerSecond: mm(5000), replySeconds: 0.55,
          follow: [
            { seconds: 0, ahead: mm(330), below: mm(250), side: mm(140) },
            { seconds: 0.16, ahead: mm(540), below: mm(-110), side: mm(110) },
            { seconds: 0.38, ahead: mm(430), below: mm(20), side: mm(90) },
          ] },
        board: { directionDeg: 90, distance: mm(380), width: mm(1800), bottom: mm(2290), top: mm(3340) } } }],
      counters: [{ id: "made", label: "Baskets" }, { id: "missed", label: "Misses" }],
      rules: [
        { id: "give", when: { kind: "catch", role: "wing", part: "ball" }, do: [{ kind: "say", text: "Here it comes. Stay in the lane!" }] },
        { id: "receive", when: { kind: "catch", role: "player", part: "ball" }, do: [{ kind: "count", counter: "score", by: 1 }, { kind: "say", text: "Give and go +1" }] },
        { id: "lost", when: { kind: "turnover", part: "ball" }, do: [{ kind: "count", counter: "score", by: -1 }, { kind: "say", text: "Turnover. Ball back at the line." }] },
        { id: "hit", when: { kind: "through", part: "ball" }, do: [{ kind: "count", counter: "made", by: 1 }, { kind: "count", counter: "score", by: 2 }, { kind: "sound", sound: "cheer" }] },
        { id: "miss", when: { kind: "miss", part: "ball" }, do: [{ kind: "count", counter: "missed", by: 1 }, { kind: "say", text: "Miss. Adjust your angle or step closer." }] },
      ],
      objectives: [{ id: "three", label: "Make three baskets", kind: "event", role: "player", when: { kind: "counter", counter: "made", atLeast: 3 } }],
    });
    ctx.report("Practice", game);
    ctx.note({ publicNote: "Set up an aimed throwing exercise on a level practice floor." });
    ctx.label("Set up three in a minute");
  },
});
