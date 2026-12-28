// SPDX-License-Identifier: Apache-2.0
/**
 * Load defaults for rooms whose use comes from your own code table.
 *
 * A room's use can carry your library's id and rates. The heat per person,
 * lighting power and equipment heat are kept by built-in use, so the use has to
 * be matched to one. In order: a link you state (`builtinUseId`), the same id,
 * or the exact name of the code table's row ("Gym, stadium, arena (play area)").
 * Nothing is guessed from a similar name. A use that matches nothing keeps the
 * general defaults, and the assumptions report names it. Values stated on the
 * room, and rates your library gives, come first.
 *
 * This draws three sample rooms when no room has the use to link, reads what
 * each one takes, then links that use. Showcase M-306 also uses the school table.
 * On your own model, set `use_name` and `builtin_use`.
 */
import { building, defineScript, units, type SpaceLoadAssumption } from "@permitzip/bim-script";

const LIBRARY = "example-code-table";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Linked a use from a firm's code table to a built-in use, so its rooms take that use's people, lights and equipment heat." },
  reads: { all: true, levels: true },
  parameters: {
    use_name: { type: "text", label: "Name of the use to link", default: "Seminar room" },
    builtin_use: { type: "text", label: "Built-in use it stands for (an id from building.spaceUses)", default: "classroom_9_plus" },
  },
  run(ctx, { use_name, builtin_use }) {
    const known = building.spaceUses(ctx).map((u) => u.id);
    if (!known.includes(builtin_use)) throw new Error(`"${builtin_use}" isn't a built-in use. Choose one of: ${known.join(", ")}.`);
    const toLink = () => ctx.model.ofKind("space").filter((s) => s.use?.name === use_name);

    if (toLink().length === 0) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      // Beside a building that is already there, not on top of it.
      const x0 = ctx.model.ofKind("space").length > 0 ? 600_000 : 0;
      const at = (xFt: number, yFt: number) => ({ x: units.mm(x0 + Math.round(xFt * 304.8)), y: units.mm(Math.round(yFt * 304.8)) });
      const room = (number: string, x: number, useId: string, name: string, peoplePerM2: number) =>
        building.space(ctx, { level, number, name: name.toUpperCase(), ceilingHeight: units.ft(10), outline: [at(x, 0), at(x + 40, 0), at(x + 40, 25), at(x, 25)], use: { libraryId: LIBRARY, useId, name, occupantsPerM2: peoplePerM2, rates: [] } });
      room("U101", 0, "example.gym", "Gym, stadium, arena (play area)", 0.075);
      room("U102", 50, "example.office", "Office spaces", 0.054);
      room("U103", 100, "example.seminar", use_name, 0.377);
    }

    const read = (label: string) => {
      type Load = Pick<SpaceLoadAssumption, "spaceNumber" | "use" | "lpdWPerFt2" | "lightingSource" | "epdWPerFt2" | "equipmentSource"> & { wattsPerPerson: number };
      const rows = ctx.read<readonly Load[]>("mechanical.library_use_loads");
      ctx.report(
        label,
        rows.map(({ spaceNumber, use, wattsPerPerson, lpdWPerFt2, lightingSource, epdWPerFt2, equipmentSource }) => ({
          room: spaceNumber,
          use: use?.name,
          follows: use && "builtinUseId" in use ? `${use.builtinName} (${use.matchedBy})` : null,
          problem: use && "problem" in use ? use.problem : null,
          wattsPerPerson,
          lightsWPerFt2: lpdWPerFt2,
          lightsFrom: lightingSource,
          equipmentWPerFt2: epdWPerFt2,
          equipmentFrom: equipmentSource,
        })),
      );
    };

    read("Before the link");
    for (const space of toLink()) {
      if (!space.use || space.use.builtinUseId === builtin_use) continue;
      const { rates, ...use } = space.use;
      building.editSpace(ctx, space.id, { use: { ...use, ...(rates ? { rates: [...rates] } : {}), name: use_name, builtinUseId: builtin_use } });
    }
    read("With the link");
  },
});
