/** Take a collector out and keep the stacks that drop into it, then join them to a new one. See Showcase P-150. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {
    stacks: {
      type: "choice", label: "The stacks that drop into the collector", default: "keep",
      choices: [
        { value: "keep", label: "Keep them and join them to a new collector" },
        { value: "remove", label: "Remove them with the collector" },
      ],
    },
  },
  run(ctx, { stacks }) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const pipe = { level, domain: "pipe", system: { id: ctx.id("cond"), kind: "condensate" } } as const;
    const at = (x: number, y: number) => ({ x: units.ft(x - 260), y: units.ft(y - 240) });
    const collector = (name: string, y: number, height: number) => routes.along(ctx, { ...pipe, id: ctx.id(name), size: routes.pipe(units.in(4), "pvc"), height: units.ft(height), slope: { rise: units.in(1 / 8), per: units.ft(1) }, points: [at(0, y), at(30, y)] });
    const old = collector("old", 0, 5);
    for (const x of [10, 20]) {
      const stack = routes.along(ctx, { ...pipe, id: ctx.id(`stack-${x}`), size: routes.pipe(units.in(2), "pvc"), height: units.ft(8.5), points: [{ ...at(x, 8), height: units.ft(8.5) }, { ...at(x, 8), height: units.ft(7) }] });
      routes.connectInto(ctx, { from: [{ elementId: stack.segment(1), port: "end" }], into: old.segment(1), id: ctx.id(`join-${x}`) });
    }

    const spec = { handle: old, includeSubBranches: stacks === "remove" };
    const preview = routes.previewDelete(ctx, spec);
    ctx.report("Goes with the collector", preview.alsoRemoved.map((piece) => piece.label));
    ctx.report("Stays", preview.kept.map((run) => `${run.label}, ${run.runIds.length} pieces`));
    ctx.report("Ends it opens", preview.opens.map((end) => end.label));
    ctx.report("Tags that go", preview.tags.map((tag) => tag.id));
    if (preview.refused) throw new Error(preview.refused);
    routes.deleteRun(ctx, spec);

    if (preview.opens.length > 0) {
      const next = collector("new", -2, 4);
      for (const end of preview.opens) routes.connectInto(ctx, { from: [end], into: next.segment(1) });
    }
    ctx.note({ publicNote: "Remove a collector and choose whether the stacks that drop into it stay." });
  },
});
