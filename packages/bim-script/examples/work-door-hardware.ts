// SPDX-License-Identifier: Apache-2.0
/**
 * Work every control on the door of Showcase sheet G-455, latched and bolted,
 * and report how far the latch and the bolt drew and how far the leaf opened.
 *
 * `use.play` uses the door the way someone walking would, by the walk's own
 * rules, and gives back where the door's own formulas put each piece. It
 * leaves the model as it was.
 *
 * Change a formula on the door's type, such as `leaf_turn`, and run it again.
 *
 * Run it: `npm run example -- work-door-hardware --showcase`.
 */
import { defineScript, use } from "@permitzip/bim-script";

/** Seconds after a control is used: a lever is still down, then everything has gone as far as it goes and the closer still waits. */
const HELD = 0.6, OPEN = 2.4;

export default defineScript({
  kind: "layout",
  // Anything in the model may answer a signal, so use.play reads all of it.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const door = ctx.model.ofKind("part").find((part) => part.mark === "DOOR-1");
    if (!door) {
      ctx.report("Open Showcase", "Use the working door on G-455 for this check.");
      return;
    }
    const controls = use.list(ctx, door).filter(({ trigger }) => trigger === "use");
    for (const control of controls) for (const bolted of [false, true]) {
      const stands = (wait: number) => {
        return use.play(ctx, [{ element: door, use: "thumbturn", to: bolted ? "Thrown" : "Drawn", wait: 1 }, { element: door, use: control.use, wait }]).values[door.id] ?? {};
      };
      const held = stands(HELD), after = stands(OPEN);
      const read = (values: typeof held, name: string) => {
        const value = values[name];
        if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`DOOR-1's type has no number called ${name}, so this can't say where that piece went. Put the parameter back, or read its new name here.`);
        return Math.round(value * 10) / 10;
      };
      ctx.report(`${control.name}, ${bolted ? "bolted" : "latched"}`, {
        latchDrawnMm: read(held, "latch_back"), boltDrawnMm: read(after, "bolt_back"), leafOpenDeg: read(after, "leaf_turn"),
      });
    }
  },
});
