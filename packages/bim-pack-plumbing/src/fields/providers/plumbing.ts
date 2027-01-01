import { QUANTITY_BINDINGS } from "@permitzip/bim-units";
import { CONNECTION_SIZE_KEYS, QUANTITIES, QUANTITY_KEYS, quantityParameterKey, type QuantityKey, nominalInOf, segmentLength3, pipeSegmentOf, resolvePipingField, command, finite, locked, resolvedNumber, resolvedText, textOrNull, type BimElement, type ProviderField, type RelationshipPair } from "@permitzip/bim-kernel";
import type { FieldProvider } from "@permitzip/bim-kernel";
import { FIXTURE_UNIT_KEYS } from "../fixture-unit-basis";
import { pipeCarriesQuantity, plumbingQuantity, systemTotalQuantity } from "../plumbing";
import { resolveStackField, stackOwnerOf, STACK_FIELD_PATHS } from "../../plumbing/stack-fields";
import { stackVentedByOf, ventServedStacksOf } from "../../plumbing/vent-stacks";
import { projectPlumbingSettings } from "../../routing/pipe/plumbing-catalog";
import { pipeInsulationRValue, scheduledPipeInsulation } from "../../routing/pipe/plumbing-settings";

/**
 * Plumbing fields: what a load point (or the fixture or equipment attached to
 * one) draws, its connection type, and what a pipe and its system carry.
 * Values are the load point records and the plumbing network engine's
 * totals, unrounded, in each quantity's own unit (`QUANTITY_BINDINGS`).
 */

/** Things with plumbing loads: a load point, and the fixture or equipment attached to one (a water heater is mep.equipment); an in-line pump's flow (round 15, the pump schedule). */
const LOADED = ["mep.load_point", "mep.plumbing_fixture", "mep.equipment", "mep.pipe_accessory"];
const PIPE = ["mep.pipe", "mep.run_fitting"];
const STACK_CLASSES = ["mep.pipe", "mep.run_fitting", "mep.riser"];
const VENT_STACK_CLASSES = ["mep.pipe", "mep.run_fitting", "mep.riser", "mep.pipe_accessory"];
const RUN = ["mep.pipe", "mep.duct", "mep.run_fitting"];

const FT = 304.8;
const IN = 25.4;

/** The quantities a pipe can carry: each system's primary quantity (`primaryQuantity`). */
const CARRIED: readonly QuantityKey[] = ["dfu", "wsfu_cold", "wsfu_hot", "mbh", "cfm", "gpm_fixed"];

const loadFields: ProviderField[] = QUANTITY_KEYS.map((q) => {
  const b = QUANTITY_BINDINGS[q];
  return {
    path: `load.${q}`,
    key: quantityParameterKey(q),
    binding: "instance",
    label: QUANTITIES[q].label,
    classes: LOADED,
    valueType: "quantity",
    kind: b.kind,
    unit: b.unit,
    aggregation: b.aggregation,
    writer: command("edit_load_point", `values.${q}`),
    deps: { elementKinds: ["load_point", "service_catalog"] },
    group: "Loads",
    read: (el, ctx) => finite(plumbingQuantity(ctx.elements, el, q)),
  } satisfies ProviderField;
});

const basisFields: ProviderField[] = FIXTURE_UNIT_KEYS.map((q) => ({
  path: `load.basis.${q}`,
  label: `${QUANTITIES[q].label}: source`,
  classes: LOADED,
  valueType: "text",
  writer: locked("Stated on the connection type.", "connection_type.mark"),
  deps: { elementKinds: ["load_point", "service_catalog"] },
  group: "Loads",
  read: resolvedText(`load.basis.${q}`),
}));

const sizeFields: ProviderField[] = CONNECTION_SIZE_KEYS.map((k) => ({
  path: `load.size.${k}`,
  label: `${k.toUpperCase()} connection size`,
  classes: LOADED,
  valueType: "text",
  writer: locked("Set on the connection type.", "connection_type.mark"),
  group: "Connections",
  read: resolvedText(`load.size.${k}`),
}));

const connectionTypeFields: ProviderField[] = [
  { path: "connection_type.mark", label: "Connection type", classes: LOADED, valueType: "text", writer: command("edit_load_point", "connectionType"), group: "Connections", read: resolvedText("connection_type.mark") },
  { path: "connection_type.description", label: "Connection type description", classes: LOADED, valueType: "text", writer: locked("Set on the connection type.", "connection_type.mark"), group: "Connections", read: resolvedText("connection_type.description") },
];

const carriesFields: ProviderField[] = CARRIED.flatMap((q): ProviderField[] => {
  const b = QUANTITY_BINDINGS[q];
  const base = { classes: RUN, valueType: "quantity" as const, kind: b.kind, unit: b.unit, deps: { connections: true, elementKinds: ["load_point" as const, "part" as const] }, group: "Flow" };
  return [
    // A pipe's carried value is already the sum of everything below it: totalling a column of them double counts.
    { ...base, path: `pipe.carries.${q}`, label: `${QUANTITIES[q].label} the pipe carries`, aggregation: "none", writer: locked("Added up from the loads beyond this pipe."), read: (el, ctx) => finite(pipeCarriesQuantity(ctx.elements, el, q)) },
    { ...base, path: `system.total.${q}`, label: `System total (${QUANTITIES[q].label.toLowerCase()})`, aggregation: "none", writer: locked("Added up from every load on the system."), read: (el, ctx) => finite(systemTotalQuantity(ctx.elements, el, q)) },
  ];
});

const DRAWN = "Measured from the drawn pipe; edit the pipe.";

const pipeFields: ProviderField[] = [
  {
    path: "pipe.size",
    label: "Pipe nominal size",
    classes: PIPE,
    valueType: "quantity",
    kind: "length",
    unit: "in",
    aggregation: "none",
    writer: command("resize_run", "profile"),
    group: "Pipe",
    read: (el, ctx) => {
      const seg = pipeSegmentOf(ctx.elements, el.id);
      return seg?.size.shape === "pipe" ? seg.size.nominalMm / IN : null;
    },
  },
  {
    path: "pipe.length_ft",
    label: "Pipe length",
    classes: PIPE,
    valueType: "quantity",
    kind: "length",
    unit: "ft",
    writer: locked(DRAWN),
    group: "Pipe",
    read: (el, ctx) => {
      const seg = pipeSegmentOf(ctx.elements, el.id);
      return seg ? segmentLength3(seg) / FT : null;
    },
  },
  {
    path: "pipe.slope",
    label: "Pipe slope",
    classes: PIPE,
    valueType: "quantity",
    kind: "slope",
    unit: "in/ft",
    aggregation: "none",
    writer: locked(DRAWN),
    group: "Pipe",
    read: (el, ctx) => finite(resolvePipingField(ctx.elements, el.id, "pipe.slope")?.value),
  },
  ...(["invert_start", "invert_end"] as const).map(
    (end): ProviderField => ({
      path: `pipe.${end}`,
      label: end === "invert_start" ? "Invert at the start" : "Invert at the end",
      classes: PIPE,
      valueType: "quantity",
      kind: "length",
      unit: "ft",
      aggregation: "none",
      writer: locked(DRAWN),
      group: "Pipe",
      read: (el, ctx) => finite(resolvePipingField(ctx.elements, el.id, `pipe.${end}`)?.value),
    }),
  ),
  ...([["pipe.size_full", "Pipe size, spec and material"], ["pipe.material", "Pipe material"], ["pipe.material_code", "Pipe material code"], ["pipe.system_code", "Pipe code, as drawn"], ["pipe.direction", "Pipe vertical direction (UP/DN)"], ["pipe.length_lf", "Pipe length, as tagged"], ["pipe.flow", "What the pipe carries, as tagged"], ["pipe.system", "Pipe system"]] as const).map(
    ([path, label]): ProviderField => ({ path, label, classes: PIPE, valueType: "text", writer: locked(DRAWN), group: "Pipe", read: resolvedText(path) }),
  ),
];

const STACK_WRITER = locked("Name and number stacks in Plumbing › Stacks; size and fixture units come from the drawn pipe.");
const STACK_ELEMENT_KINDS = [
  "run_segment",
  "run_fitting",
  "riser_segment",
  "level",
  "load_point",
  "part",
  "mep_system",
  "service_catalog",
  "space",
] as const;

/** A stack's fields on each of its pipes, joints, plumbing risers, and VTRs (plumbing/stack-fields.ts). */
const stackFields: ProviderField[] = STACK_FIELD_PATHS.map((p): ProviderField => {
  const isSize = p.path === "stack.size";
  const isDfu = p.path === "stack.dfu";
  const isVentedDfu = p.path === "stack.vented_dfu";
  const isWsfu = p.path === "stack.wsfu";
  if (isSize || isDfu || isVentedDfu || isWsfu) {
    const kind = isSize ? "length" : isDfu || isVentedDfu ? QUANTITY_BINDINGS.dfu.kind : QUANTITY_BINDINGS.wsfu_total.kind;
    const unit = isSize ? "in" : isDfu || isVentedDfu ? QUANTITY_BINDINGS.dfu.unit : QUANTITY_BINDINGS.wsfu_total.unit;
    return {
      path: p.path,
      label: p.label,
      classes: isVentedDfu ? VENT_STACK_CLASSES : STACK_CLASSES,
      valueType: "quantity",
      kind,
      unit,
      // A stack's size doesn't add up; a drainage stack's DFU/WSFU adds once per stack (#1291);
      // a vent header's vented_dfu already sums the stacks feeding it, so totalling a column of vents double counts.
      aggregation: isSize || isVentedDfu ? "none" : "sum",
      ...(isSize || isVentedDfu ? {} : { sharedBy: (el: BimElement, ctx: { readonly elements: Readonly<Record<string, BimElement>> }) => stackOwnerOf(ctx.elements, el.id) }),
      writer: STACK_WRITER,
      deps: { connections: true, elementKinds: STACK_ELEMENT_KINDS },
      group: "Stack",
      read: (el, ctx) => finite(resolveStackField(ctx.elements, el.id, p.path)?.value),
    };
  }
  return {
    path: p.path,
    label: p.label,
    classes: STACK_CLASSES,
    valueType: "text",
    writer: STACK_WRITER,
    deps: { elementKinds: STACK_ELEMENT_KINDS },
    group: "Stack",
    read: (el, ctx) => textOrNull(resolveStackField(ctx.elements, el.id, p.path)?.text),
  };
});

/** Typed relationship between vent stacks / VPC 904.5 vent headers / VTRs and the drainage stacks they serve (#1293). */
const VENTS_STACKS_RELATIONSHIP: RelationshipPair = {
  forward: {
    id: "vents_stacks",
    label: "Vents stacks",
    cardinality: "many",
    from: VENT_STACK_CLASSES,
    to: ["mep.pipe"],
    traversal: "direct",
    description: "Drainage stacks served by this stack vent, vent stack, VPC 904.5 vent header, or VTR.",
  },
  inverse: {
    id: "vented_by",
    label: "Vented by",
    cardinality: "many",
    from: STACK_CLASSES,
    to: ["mep.pipe", "mep.pipe_accessory"],
    traversal: "direct",
    description: "Vent stacks, VPC 904.5 vent headers, and VTRs that vent this drainage stack.",
  },
  deps: { connections: true, elementKinds: STACK_ELEMENT_KINDS },
  description: "Vent stacks, VPC 904.5 vent headers, and VTRs to the drainage stacks they serve.",
};

/** The water pressure loss numbers on a water pipe (`fields/water.ts`), read from the pressure solve so a schedule cell matches the sheet and the hydraulics panel. */
const SOLVED = "Read from the domestic water pressure solve.";
const waterFields: ProviderField[] = [
  ...([
    ["water.supply_psi", "Street (supply) pressure", "Set on the water system."],
    ["water.fixed_losses_psi", "Losses before the first drawn pipe", "Set on the water system."],
    ["water.device_losses_psi", "Modeled inline device pressure drops along critical path", SOLVED],
    ["water.elevation_psi", "Static head up to the most remote fixture", SOLVED],
    ["water.friction_psi", "Friction to the most remote fixture", SOLVED],
    ["water.residual_psi", "Pressure left at the most remote fixture", SOLVED],
    ["water.min_fixture_psi", "Pressure the most remote fixture needs", SOLVED],
  ] as const).map(([path, label, why]): ProviderField => ({ path, label, classes: PIPE, valueType: "quantity", kind: "pressure", unit: "psi", aggregation: "none", writer: locked(why), deps: { connections: true }, group: "Water", read: resolvedNumber(path) })),
  { path: "water.max_velocity_fps", label: "Highest velocity in the water system", classes: PIPE, valueType: "quantity", kind: "velocity", unit: "ft/s", aggregation: "none", writer: locked(SOLVED), deps: { connections: true }, group: "Water", read: resolvedNumber("water.max_velocity_fps") },
];

const INSULATION_LOCKED = locked("Set on the pipe run or the project pipe insulation schedule.");
const INSULATION_DEPS = { elementKinds: ["service_catalog", "mep_system"] as const };

function resolvedPipeInsulationFor(elements: Readonly<Record<string, BimElement>>, elementId: string): { readonly thicknessIn: number; readonly material?: string; readonly rValue?: number } | null {
  const seg = pipeSegmentOf(elements, elementId);
  if (!seg || seg.size.shape !== "pipe") return null;
  const sys = elements[seg.systemId];
  const scheduled =
    sys?.kind === "mep_system"
      ? scheduledPipeInsulation(projectPlumbingSettings(elements).pipeInsulation, sys.systemKind, nominalInOf(seg.size))
      : null;
  if (seg.insulation) {
    const thicknessIn = Math.round((seg.insulation.thicknessMm / IN) * 1000) / 1000;
    const material = seg.insulation.material ?? scheduled?.material;
    return {
      thicknessIn,
      ...(material ? { material } : {}),
      ...(scheduled?.rValue !== undefined && Math.abs(scheduled.thicknessIn - thicknessIn) < 1e-3 ? { rValue: scheduled.rValue } : {}),
    };
  }
  return scheduled;
}

const insulationFields: ProviderField[] = [
  {
    path: "pipe.insulation_thickness",
    label: "Pipe insulation thickness",
    classes: PIPE,
    valueType: "quantity",
    kind: "length",
    unit: "in",
    aggregation: "none",
    writer: INSULATION_LOCKED,
    deps: INSULATION_DEPS,
    group: "Pipe",
    read: (el, ctx) => {
      const ins = resolvedPipeInsulationFor(ctx.elements, el.id);
      return ins ? finite(ins.thicknessIn) : null;
    },
  },
  {
    path: "pipe.insulation_material",
    label: "Pipe insulation material",
    classes: PIPE,
    valueType: "text",
    writer: INSULATION_LOCKED,
    deps: INSULATION_DEPS,
    group: "Pipe",
    read: (el, ctx) => {
      const ins = resolvedPipeInsulationFor(ctx.elements, el.id);
      return ins ? textOrNull(ins.material) : null;
    },
  },
  {
    path: "pipe.insulation_r_value",
    label: "Pipe insulation R-value",
    classes: PIPE,
    valueType: "quantity",
    kind: "thermal_resistance_area",
    unit: "h.ft2.degF/Btu",
    aggregation: "none",
    writer: INSULATION_LOCKED,
    deps: INSULATION_DEPS,
    group: "Pipe",
    read: (el, ctx) => {
      const ins = resolvedPipeInsulationFor(ctx.elements, el.id);
      return ins ? finite(pipeInsulationRValue(ins.thicknessIn, ins.material, ins.rValue)) : null;
    },
  },
];

export const PLUMBING_FIELD_PROVIDER: FieldProvider = {
  id: "mep.plumbing",
  fields: [...loadFields, ...basisFields, ...sizeFields, ...connectionTypeFields, ...carriesFields, ...pipeFields, ...insulationFields, ...stackFields, ...waterFields],
  relationships: [VENTS_STACKS_RELATIONSHIP],
  resolvers: {
    vents_stacks: (el, ctx) => ventServedStacksOf(ctx.elements, el.id),
    vented_by: (el, ctx) => stackVentedByOf(ctx.elements, el.id),
  },
};
