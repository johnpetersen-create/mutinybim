import { z } from "zod";
import { ductPerformance } from "./pressure";
import { insulationIssue, runSizeSchema, type RunSize, SYSTEM_KINDS, inchSizeText, inheritedDuctDesign, segmentsKeepingStoredFlow, sizeLabel, type ModelState } from "@permitzip/bim-kernel";
import { ductSizingBasis, sizingCriteriaFor, suggestDuctSize } from "./duct-sizing";
import type { MechanicalPackRead } from "../agent-tools";

/**
 * `mechanical.duct_size` (pack read): the duct size the system's criteria
 * call for, from a routed segment (its system, insulation, airflow and
 * depth) or from airflow given here. The same search bim_suggest_duct_size
 * runs; sizes come back in mm. Nothing changes: a script resizes with
 * `ctx.edit` when it likes the answer.
 *
 * A rectangular read holds a depth (`height_mm`, else the segment's own).
 * When no width at that depth meets the criteria within the aspect limit,
 * `suggested` is the least sheet metal at any depth; the answer then says
 * so: `heightHeld: false` and a `note`. `holdHeightMm` is the depth asked for.
 * `basis` says which inputs were chosen for this project and which are general values, and what the size leaves out.
 */

const INPUT = z.object({
  compare_size: runSizeSchema.optional().describe("Compare this exact size with the drawn segment at its carried flow."),
  element_id: z.string().min(1).max(200).optional().describe("A routed duct segment."),
  cfm: z.number().positive().max(200_000).optional().describe("Air to carry; absent: what the segment carries."),
  shape: z.enum(["rect", "round"]).optional(),
  system_id: z.string().min(1).max(200).optional(),
  system_kind: z.enum(SYSTEM_KINDS).optional(),
  height_mm: z.number().positive().max(6000).optional().describe("Rectangular: the depth to hold (what the ceiling allows)."),
  friction_in_per_100ft: z.number().min(0.01).max(1).optional(),
  max_velocity_fpm: z.number().min(100).max(6000).optional(),
  max_aspect_ratio: z.number().min(1).max(10).optional(),
});

function ductSizeRead(model: ModelState, input: unknown) {
  const parsed = INPUT.safeParse(input ?? {});
  if (!parsed.success) return { refused: `Those inputs don't fit: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}` };
  const a = parsed.data;
  const el = a.element_id ? model.elements[a.element_id] : undefined;
  if (a.element_id && el?.kind !== "run_segment") return { refused: `${a.element_id} isn't a routed duct segment in what the script reads.` };
  const seg = el?.kind === "run_segment" ? el : null;
  if (seg && seg.domain !== "duct") return { refused: `${a.element_id} is ${seg.domain}; this sizes duct.` };
  const systemEl = model.elements[a.system_id ?? seg?.systemId ?? ""];
  const system = systemEl?.kind === "mep_system" ? systemEl : null;
  const kind = system?.systemKind ?? a.system_kind ?? "supply_air";
  if (system && a.system_kind && a.system_kind !== system.systemKind) {
    return { refused: `System ${system.id} is ${system.systemKind}, not ${a.system_kind}. Check the system before sizing.` };
  }
  // A named system may have no design of its own. The source follows the
  // design that provided the criteria, even when the caller also named a system.
  const ownDesign = system?.design;
  const design = ownDesign ?? (a.system_kind ? inheritedDuctDesign(model, { systemKind: kind }) : undefined);
  const insulation = seg ? seg.insulation : design?.insulation;
  if (a.cfm === undefined && seg && segmentsKeepingStoredFlow(model, [seg.id]).length > 0) return { refused: `this script read only part of the system ${seg.id} is on, so what it carries isn't known. Add "run_segment", "run_fitting" and "part" to reads.kinds and run it on the whole model, or give cfm.` };
  const cfm = a.cfm ?? (seg && seg.flow > 0 ? seg.flow : undefined);
  if (cfm === undefined) return { refused: seg ? `${seg.id} carries no air yet; give cfm.` : "Give cfm, or element_id of a segment that carries air." };
  const base = sizingCriteriaFor(kind, design);
  const basis = ductSizingBasis(
    { ...(a.friction_in_per_100ft !== undefined ? { frictionInPer100Ft: a.friction_in_per_100ft } : {}), ...(a.max_velocity_fpm !== undefined ? { maxVelocityFpm: a.max_velocity_fpm } : {}), ...(a.max_aspect_ratio !== undefined ? { maxAspectRatio: a.max_aspect_ratio } : {}) },
    design, ownDesign ? "system" : "same_kind_system", a.cfm === undefined ? "carried" : "given",
  );
  const criteria = { frictionInPer100Ft: a.friction_in_per_100ft ?? base.frictionInPer100Ft, maxVelocityFpm: a.max_velocity_fpm ?? base.maxVelocityFpm, maxAspectRatio: a.max_aspect_ratio ?? base.maxAspectRatio };
  if (a.compare_size) {
    if (!seg || !system || system.id !== seg.systemId || Object.keys(input ?? {}).some((k) => k !== "element_id" && k !== "compare_size")) {
      return { refused: "Compare with element_id and compare_size only. Read the system and its carried flow." };
    }
    // Pressure on a flex connection uses the flex surface even on a sheet-metal system.
    const air = seg.flex ? { ...ownDesign, material: "flexible" as const } : ownDesign;
    const check = (size: RunSize) => {
      if (size.shape !== "rect" && size.shape !== "round") return { refused: "Compare round or rectangular ducts only." };
      const issue = insulation && insulationIssue(size, insulation);
      if (issue) return { refused: issue };
      const perf = ductPerformance(cfm, size, insulation, air);
      if (!perf) return { refused: "No clear airway for that duct size." };
      const margin = {
        velocityFpm: criteria.maxVelocityFpm - perf.velocityFpm,
        frictionInPer100Ft: criteria.frictionInPer100Ft - perf.frictionInPer100Ft,
        aspectRatio: size.shape === "rect" ? criteria.maxAspectRatio - Math.max(size.width, size.height) / Math.min(size.width, size.height) : null,
      };
      return { size, ...perf, margin, withinCriteria: Object.values(margin).every((m) => m === null || m >= -1e-9) };
    };
    const drawn = check(seg.size);
    if ("refused" in drawn) return drawn;
    const alternative = check(a.compare_size);
    if ("refused" in alternative) return alternative;
    const surface = seg.flex ? " with flexible duct roughness" : "";
    const method = `Velocity = CFM / clear area in ft². Darcy-Weisbach (${air?.frictionMethod ?? "colebrook"}) for straight duct${surface}. Check fit and fan pressure separately.`;
    return { segmentId: seg.id, systemId: system.id, cfm, criteria, basis: seg.flex ? { ...basis, material: "segment" } : basis, method, drawn, alternative };
  }
  const shape = a.shape ?? (seg?.size.shape === "round" ? "round" : "rect");
  const holdHeightMm = a.height_mm ?? (seg?.size.shape === "rect" && shape === "rect" ? seg.size.height : undefined);
  const s = suggestDuctSize({ cfm, shape, criteria, ...(insulation ? { insulation } : {}), ...(design ? { design } : {}), ...(holdHeightMm !== undefined ? { holdHeightMm } : {}) });
  if (!s.ok) return { refused: s.reason };
  const pick = s.atHeight ?? s.best;
  const holds = shape === "rect" && holdHeightMm !== undefined;
  const heightHeld = s.atHeight !== null;
  const held = holds ? { holdHeightMm, heightHeld } : {};
  const note =
    holds && !heightHeld
      ? `No width at the ${inchSizeText(holdHeightMm)} depth asked for carries ${Math.round(cfm)} CFM within the sizing criteria and ${criteria.maxAspectRatio}:1; suggested is ${sizeLabel(pick.size)}, the least sheet metal at any depth. Allow more depth, or split the air into more than one run.`
      : undefined;
  return { cfm, shape, criteria, basis, suggested: pick, leastSheetMetal: s.best, ...held, ...(note ? { note } : {}), ...(seg ? { current: seg.size } : {}) };
}

export const DUCT_SIZE_READ_ROW: MechanicalPackRead = { id: "mechanical.duct_size", label: "The duct size a system's criteria call for", run: ductSizeRead };
