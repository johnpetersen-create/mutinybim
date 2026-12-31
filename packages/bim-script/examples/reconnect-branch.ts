/** Move a branch to a new height on its stack, or over to another stack, without redrawing it. See Showcase P-171. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {
    height: { type: "quantity", kind: "length", unit: "ft", default: units.ft(9), min: units.ft(6), max: units.ft(10), label: "Where the branch meets the stack, above the floor" },
    stack: {
      type: "choice", label: "Which stack it joins", default: "other",
      choices: [{ value: "same", label: "The stack it is on" }, { value: "other", label: "The stack beside it" }],
    },
  },
  run(ctx, { height, stack }) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const pipe = { level, domain: "pipe", system: { id: ctx.id("san"), kind: "sanitary" } } as const;
    const at = (x: number, y: number) => ({ x: units.ft(x - 460), y: units.ft(y - 240) });
    const upright = (name: string, y: number, top: number) => routes.along(ctx, { ...pipe, id: ctx.id(name), size: routes.pipe(units.in(4), "pvc"), height: units.ft(1), points: [{ ...at(0, y), height: units.ft(1) }, { ...at(0, y), height: units.ft(top) }] });
    // The branch passes over the stack it leaves, so that one stops lower.
    const near = upright("near", 0, stack === "same" ? 11 : 5);
    const other = upright("other", -4, 11);
    const small = { ...pipe, size: routes.pipe(units.in(2), "pvc"), height: units.ft(3) };
    const branch = routes.branch(ctx, { ...small, id: ctx.id("branch"), trunk: near.segment(1), points: [at(0, 0), at(0, 12)] });
    routes.branch(ctx, { ...small, id: ctx.id("arm"), trunk: branch.segment(1), points: [at(0, 6), at(5, 6)] });

    const into = stack === "same" ? near : other;
    const done = routes.reconnectBranch(ctx, { branch: branch.segment(1), into: into.segment(1), height });
    ctx.report("Moved up, mm", Math.round(done.by));
    ctx.report("Kept", done.movedIds);
    ctx.report("Taken out", done.removedIds);
    ctx.report("New", done.addedIds);
    ctx.report("Ends it opened", done.opens.map((end) => end.label));
    ctx.note({ publicNote: "Move a branch to a new height on its stack, or to another stack, keeping its pieces." });
  },
});
