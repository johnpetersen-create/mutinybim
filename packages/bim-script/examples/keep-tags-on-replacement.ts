/** Replace a collector and keep the tags people placed on it. See Showcase P-155. */
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {
    shiftFt: { type: "number", label: "New collector, feet south of the old one", default: 3, min: 1, max: 5 },
  },
  run(ctx, { shiftFt }) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const system = { id: ctx.id("cond"), kind: "condensate" } as const;
    const at = (x: number, y: number) => ({ x: units.ft(x - 360), y: units.ft(y - 240) });
    const collector = (name: string, size: number, south: number) => {
      const y = units.ft(-240 - south);
      return routes.along(ctx, { id: ctx.id(name), level, domain: "pipe", system, size: routes.pipe(units.in(size), "pvc"), height: units.ft(9), points: [{ x: units.ft(-360), y }, { x: units.ft(-330), y }] });
    };

    const old = collector("old", 3, 0);
    const plan = documents.planView(ctx, { level, name: "Collector replaced", scale: 48, crop: { from: at(-4, -10), to: at(34, 10) } });
    const tag = documents.tag(ctx, { view: plan, element: old.segment(1), at: at(12, 5), template: "pipe_size", leader: true, anchorT: 0.25 });

    // Draw the replacement, move the tags to it, and only then remove the old pipe: a deleted pipe's tags go with it.
    const next = collector("new", 4, shiftFt);
    const moved = documents.retargetTags(ctx, { from: old.segment(1), to: next.segment(1) });
    routes.deleteRun(ctx, { handle: old });

    ctx.report("Tags moved", moved.map((t) => `${t.view}: ${t.printed.join(" ")} is now ${t.prints.join(" ")}`));
    ctx.report("Same tag kept", moved.some((t) => t.tagId === tag));
    ctx.note({ publicNote: "Replace a collector and keep its tags where people put them." });
  },
});
