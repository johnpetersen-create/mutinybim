// SPDX-License-Identifier: Apache-2.0
/**
 * What an opening in a roof does to the energy model. What is in it decides:
 *
 * - A part that states an SHGC (`shgc`) is a skylight: glass with that SHGC and
 *   its U-value (`u_value`, W/(m²·K)), or a default U-value if it states none.
 * - A part that states only a U-value is an insulated hatch: opaque.
 * - A part or run that states neither is counted as the roof around it. The
 *   compiled energy model says so once for each.
 * - Nothing in it: roof too, with a warning, as an empty wall opening is wall.
 *
 * The opening's area is the glass area. The parts here state the values on
 * their types. `building.spaceBoundaries` reads the result back: read `part`,
 * `part_type`, `run_segment` and `run_fitting` with the roof, or every opening looks empty.
 *
 * Run it: `npm run example -- skylight-energy`.
 */
import { building, defineScript, equipment, mechanical, parts, units } from "@permitzip/bim-script";

const { ft, inch } = { ft: units.ft, inch: units.in };
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(1200 + x), y: ft(1200 + y) });

export default defineScript({
  kind: "layout",
  reads: {
    levels: true,
    kinds: ["space", "wall", "slab", "opening", "ceiling", "architecture.roof", "element_type", "part", "part_type", "run_segment", "run_fitting"],
    calc: ["mech.building_envelope_summary"],
  },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "A room under a roof with a skylight, an insulated hatch, an exhaust duct and an empty opening, read as the energy model reads them." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const outline = [at(0, 0), at(32, 0), at(32, 20), at(0, 20)];
    building.walls(ctx, { level, points: outline, closed: true, thickness: inch(8), height: ft(10) });
    const roof = building.roof(ctx, { level, form: "flat", baseOffset: ft(10), thickness: inch(8), points: outline, values: { "architecture.thermal_transmittance": 0.18 } });
    const room = building.spaceInWalls(ctx, { level, inside: at(16, 10), number: "E-101", name: "Studio" });

    /** A curb-mounted unit, 2 in larger all round than the 4 x 4 ft opening it covers. */
    const unit = (family: string, type: string, values: Readonly<Record<string, { readonly label: string; readonly value: number }>>): string => {
      const part = parts.part(family, { type: "4 x 4 ft", category: "generic" });
      part.box({ length: inch(52), width: inch(52), height: inch(14) });
      for (const [name, value] of Object.entries(values)) part.param(name, value);
      ctx.edit({ type: "save_part_types", label: `Define ${family.toLowerCase()}`, types: [{ typeId: type, definition: part.build() }] });
      return type;
    };
    const uValue = (value: number) => ({ label: "U-value, W/(m²·K)", value });
    const skylight = unit("Curb-mounted skylight", "example.skylight", { shgc: { label: "Solar heat gain coefficient (SHGC)", value: 0.35 }, u_value: uValue(2.8) });
    const hatch = unit("Insulated roof hatch", "example.roof_hatch", { u_value: uValue(1.1) });

    const xs = { skylight: 4, hatch: 12, duct: 20, empty: 28 };
    for (const x of Object.values(xs)) building.roofOpening(ctx, { roof, center: at(x, 10), width: ft(4), depth: ft(4) });
    const top = inch(10 * 12 + 8);
    equipment.place(ctx, { level, type: skylight, at: at(xs.skylight, 10), height: top, mark: "SK-1" });
    equipment.place(ctx, { level, type: hatch, at: at(xs.hatch, 10), height: top, mark: "RH-1" });
    const through = at(xs.duct, 10);
    const duct = { x: units.in_(through.x, "mm"), y: units.in_(through.y, "mm") };
    ctx.edit({
      type: "route_run", idPrefix: ctx.id("exhaust"), levelId: level, domain: "duct", size: { shape: "round", diameter: 610 }, elevationMm: 2400,
      system: { id: ctx.id("exhaust-air"), kind: "exhaust_air", name: "Studio exhaust" },
      points: [duct, { ...duct, elevationMm: 4300 }],
    });

    const bounds = building.spaceBoundaries(ctx, room);
    const roofs = "surfaces" in bounds ? bounds.surfaces.filter((s) => s.category === "roof") : [];
    const envelope = mechanical.envelopeSchedule(ctx, { spaceIds: [room] });
    const name = (id: string) => { const el = ctx.model.get(id); return (el && "mark" in el && el.mark) || id; };
    ctx.report("Roof openings in the energy model", {
      roofGrossM2: roofs.reduce((sum, s) => sum + s.grossAreaM2, 0),
      roofNetM2: roofs.reduce((sum, s) => sum + s.netAreaM2, 0),
      openings: roofs.flatMap((s) => s.subSurfaces).map((o) => ({ in: name(o.elementId), as: o.openingType, areaM2: o.grossAreaM2, u: o.uValue.parsedNumericSi ?? null, shgc: o.shgc.parsedNumericSi ?? null })),
      countedAsRoof: roofs.flatMap((s) => s.roofedOpenings ?? []).map((o) => ({ in: o.reason === "empty" ? "nothing" : name(o.elementId), why: o.reason, areaM2: o.areaM2 })),
      envelope: envelope.assemblies.filter((a) => ["Roof", "Skylight", "Exterior Door"].includes(String(a.category))).map((a) => ({ category: a.category, assembly: a.assemblyName, netAreaM2: a.netAreaM2, uIp: a.uValueIp })),
    });
    ctx.label("Read a skylight, a hatch, a duct and an empty roof opening in the energy model");
  },
});
