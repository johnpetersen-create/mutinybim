/**
 * Hide and seek in a small garden, with nothing scary in it.
 *
 * The seeker counts to ten by the tree, then walks round. Stay out of its
 * sight for a minute, or run and touch the tree before it reaches you. Seen
 * and reached, you are found, and it is a point for the seeker.
 *
 * It is made of the same words as `haunted-gym`: `chases` sends someone after
 * whoever they see, `near` says who came up to whom, and walls and `hides`
 * keep people out of sight. A guard's round, tag or a tour guide who greets
 * people takes the same few lines.
 *
 * Run it: `npm run example -- hide-and-seek`.
 */
import { building, defineScript, games, units, type GameActivity } from "@permitzip/bim-script";

const m = units.m;
const at = (x: number, y: number) => ({ x: m(x), y: m(y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Built a small walled garden and saved a game of hide and seek to play in it." },
  reads: { all: true },
  parameters: {
    seeker: { type: "text", label: "Seeker avatar (a part type's id)", maxLength: 200, default: "builtin:avatar-robot@1" },
    points: { type: "number", label: "Times found before the game is lost", default: 3, min: 1, max: 20 },
  },
  run(ctx, values) {
    const level = building.level(ctx, { name: "Garden", elevation: m(0) });
    building.floor(ctx, { level, points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)], thickness: units.mm(150) });
    // Hedges to hide behind.
    for (const [from, to] of [[at(3, 3), at(7, 3)], [at(7, 3), at(7, 6)], [at(10, 9), at(14, 9)], [at(10, 9), at(10, 6)], [at(12, 2), at(12, 5)], [at(2, 9), at(5, 9)]] as const) {
      building.wall(ctx, { level, from, to, thickness: units.mm(400), height: m(1.9) });
    }

    const game = games.save(ctx, {
      name: "Hide and seek", intro: "The seeker counts to ten. Hide, then get back to the tree in the middle without being found.",
      level, timeLimitSeconds: 90,
      places: { tree: { ...at(8.5, 7.5), radius: m(1) }, corner: at(1, 1), a: at(1.5, 6), b: at(8.5, 1.5), c: at(14.5, 7), d: at(7.5, 10.5) },
      counters: [{ id: "counting", start: 1 }, { id: "found", label: "Found" }],
      roles: [
        { id: "hider", name: "Hider", start: "tree", speedPerSecond: m(3) },
        {
          id: "seeker", name: "Seeker", start: { ...at(8.5, 8.8), turnDeg: 90 }, npc: true, avatar: values.seeker, speedPerSecond: m(1.3),
          // It keeps its eyes shut until it has counted.
          chases: { speedPerSecond: m(2.6), sees: m(9), lookSeconds: 2, if: [{ kind: "counter", counter: "counting", atMost: 0 }] },
          does: [{ kind: "wait", seconds: 10 }, { kind: "patrol", places: ["a", "b", "c", "d"] }],
        },
      ],
      objectives: [
        { id: "hide", label: "Hide until the seeker has counted", role: "hider", kind: "event", when: { kind: "counter", counter: "counting", atMost: 0 }, points: 10 },
        { id: "home", label: "Touch the tree", role: "hider", kind: "reach", at: "tree", after: ["hide"], points: 40 },
      ],
      rules: [
        { id: "ready", when: { kind: "timer", seconds: 10 }, do: [{ kind: "count", counter: "counting", to: 0 }, { kind: "say", text: "Ready or not, here I come!", place: "tree" }, { kind: "sound", sound: "chime" }] },
        { id: "found", when: { kind: "near", other: "seeker", within: m(1.2), sees: true }, if: [{ kind: "counter", counter: "counting", atMost: 0 }], do: [{ kind: "count", counter: "found", by: 1 }, { kind: "say", text: "Found you! Hide again." }, { kind: "move", place: "corner" }] },
        { id: "enough", when: { kind: "counter", counter: "found", atLeast: values.points }, do: { kind: "end" } },
      ],
    });

    const play = (hider: readonly GameActivity[]) => {
      const { phase, elapsedSeconds, counters } = games.simulate(ctx, game, { people: { hider } });
      return { ended: phase, seconds: Math.round(elapsedSeconds), found: counters.find((c) => c.id === "found")?.value };
    };
    const away = [at(9.5, 5.4), at(13, 5.7), at(13.2, 3.5)];
    const hides = play([{ kind: "patrol", places: away }, { kind: "wait", seconds: 10 }, { kind: "patrol", places: [...away.slice(0, 2).reverse(), "tree"] }]);
    const waits = play([{ kind: "patrol", places: ["a"] }, { kind: "wait", seconds: 90 }]);
    ctx.report("Behind the hedge, then home", hides);
    ctx.report("Standing in the open", waits);
    if (hides.ended !== "complete" || !waits.found) throw new Error("Hiding should win and standing in the open shouldn't.");
    ctx.label("Hide and seek to play in 3D: open the view, press W and pick a role");
  },
});
