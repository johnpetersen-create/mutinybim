import { guard, refuse, type PackCommand } from "@permitzip/bim-kernel";
import type { PackCommandDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CIVIL_CLASS, CIVIL_RCP, CIVIL_STORM_SERVICE } from "./ids";
import { writePipeNetworks, type LandXmlPipeNetwork, type LandXmlPipeInvert } from "./landxml-networks";

const name = z.string().trim().min(1).max(64);
const mm = z.number().finite();
const dimension = mm.positive().max(100_000);
const layout = z.object({
  type: z.literal("civil.layout_storm"),
  name,
  levelId: z.string().trim().min(1).max(120).optional(),
  idPrefix: name.optional(),
  structures: z.array(z.object({
    name, kind: z.enum(["catchBasin", "manhole", "tee", "chamber", "outfall"]),
    x: mm, y: mm, rim: mm, width: dimension, length: dimension.optional(),
    sump: mm.optional(), orificeDiameter: dimension.optional(),
  }).strict()).min(2).max(5000),
  pipes: z.array(z.object({
    name, from: name, to: name, diameter: dimension, startInvert: mm, endInvert: mm,
  }).strict()).min(1).max(5000),
}).strict();

function design(data: z.output<typeof layout>): LandXmlPipeNetwork {
  const structures = new Map(data.structures.map(s => [s.name, s]));
  if (structures.size !== data.structures.length || new Set(data.pipes.map(p => p.name)).size !== data.pipes.length) {
    refuse("invalid_value", "Structure names must be unique and pipe names must be unique.");
  }
  const ends = new Map<string, LandXmlPipeInvert[]>();
  const pipes = data.pipes.map(p => {
    const a = structures.get(p.from);
    const b = structures.get(p.to);
    if (!a || !b || a === b) refuse("invalid_value", `Pipe ${p.name} needs two distinct known structures.`);
    if (p.startInvert <= p.endInvert) refuse("invalid_value", `Pipe ${p.name} must fall from start invert to end invert.`);
    if (p.startInvert + p.diameter > a.rim || p.endInvert + p.diameter > b.rim) refuse("invalid_value", `Pipe ${p.name} crown exceeds the rim.`);
    for (const [node, flowDir, elevMm] of [[a, "out", p.startInvert], [b, "in", p.endInvert]] as const) {
      const ports = ends.get(node.name) ?? [];
      ports.push({ refPipe: p.name, flowDir, elevMm });
      ends.set(node.name, ports);
    }
    return {
      name: p.name, refStart: p.from, refEnd: p.to, lengthMm: Math.hypot(a.x - b.x, a.y - b.y),
      shape: { kind: "circular" as const, diameterMm: p.diameter },
      nominalDiameterMm: p.diameter, materialId: CIVIL_RCP, baseMaterial: "pe" as const,
      startInvertMm: p.startInvert, endInvertMm: p.endInvert,
    };
  });
  const outletSizes = new Map(pipes.map(p => [p.refStart, p.nominalDiameterMm]));
  return {
    name: data.name, pipeNetType: "storm", networkType: "storm", serviceKind: CIVIL_STORM_SERVICE,
    systemClassId: CIVIL_CLASS.stormSystem, pipes,
    structures: data.structures.map(s => {
      const inverts = ends.get(s.name) ?? [];
      const outgoing = inverts.filter(e => e.flowDir === "out");
      if (!inverts.length || outgoing.length !== (s.kind === "outfall" ? 0 : 1)) {
        refuse("invalid_value", `${s.name} needs one downstream pipe, or just incoming pipes at an outfall.`);
      }
      const invertMm = Math.min(...inverts.map(e => e.elevMm));
      if (outgoing[0] && outgoing[0].elevMm > invertMm) refuse("invalid_value", `${s.name} outlet is above an inlet.`);
      if (s.sump !== undefined && s.sump > invertMm) refuse("invalid_value", `${s.name} sump must be at or below every invert.`);
      if (s.kind === "tee" && inverts.length !== 3) refuse("invalid_value", `${s.name} tee requires three pipes.`);
      if (s.kind === "chamber" && !s.length) refuse("invalid_value", `${s.name} chamber needs a length.`);
      if (s.orificeDiameter !== undefined && (s.kind !== "catchBasin" || s.orificeDiameter > (outletSizes.get(s.name) ?? 0))) {
        refuse("invalid_value", `${s.name} needs a catch basin orifice no larger than its outlet.`);
      }
      return {
        name: s.name, structureKind: s.kind, xMm: s.x, yMm: s.y, elevRimMm: s.rim, invertMm, inverts,
        classId: s.kind === "outfall" ? CIVIL_CLASS.outfall : s.kind === "catchBasin" ? CIVIL_CLASS.stormInlet : CIVIL_CLASS.manhole,
        elevSumpMm: s.sump, orificeDiameterMm: s.orificeDiameter,
        shape: s.length ? { kind: "rectangular", widthMm: s.width, lengthMm: s.length } : { kind: "circular", diameterMm: s.width },
      };
    }),
  };
}

export const LAYOUT_STORM_COMMAND: PackCommandDef = {
  type: "civil.layout_storm",
  schema: layout,
  execute(model, command: PackCommand) {
    return guard(() => {
      const result = layout.safeParse(command);
      if (!result.success) refuse("invalid_value", result.error.message);
      return writePipeNetworks(model, result.data, [design(result.data)], []);
    });
  },
};
