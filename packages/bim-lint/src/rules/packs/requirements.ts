import {
  reviewLayouts,
  EQUIPMENT_BASELINE_PARAM,
  activeDrawnSource,
  anchorWords,
  auditEquipmentRequirements,
  loadAnchorOf,
  loadPointLabel,
  loadStatusOf,
  type AuditEquipmentOptions,
  type BimElement,
  type ElementId,
  type EquipmentAuditFinding,
  type LoadRecord,
  type ModelState,
  type PartInstance,
} from "@permitzip/bim-kernel";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";

/**
 * Loads before and after they are drawn (KERNEL-REQUIREMENTS-MODEL §3.4): a load
 * typed on a space, a part or a row that names no source yet, a load whose
 * drawing disagrees with the source it names (or whose source, space or fixture
 * is gone), and a power load its panel can't serve at its voltage and poles.
 * Run-end loads written before anchors existed name no source, so the first rule
 * never fires on them; the Properties panel already explains a lost pipe.
 */

/** The tool that fixes a load rule's finding. */
export const LOAD_RULE_FIX = "bim_edit_load_point";

function isLoad(el: BimElement): el is LoadRecord {
  return el.kind === "load_point";
}

/** Where to point at a load: its fixture, its pipe, its space, or its point on the plan. */
export function loadRuleAt(ctx: RuleContext, lp: LoadRecord) {
  const els = ctx.model.elements;
  const a = loadAnchorOf(lp);
  const target = a.kind === "run_end" ? a.hostId : a.kind === "part" ? a.partId : a.kind === "space" || a.kind === "zone" ? a.id : (lp.attachedPartId ?? null);
  const el = target ? els[target] : undefined;
  if (a.kind === "point") {
    const level = els[a.levelId];
    return { level: level?.kind === "level" ? level.name : "", x_ft: feet(a.position.x), y_ft: feet(a.position.y), z_ft: 0 };
  }
  if (!el) return { level: "", x_ft: 0, y_ft: 0, z_ft: 0 };
  const body = ctx.body(el.id);
  const c = body ? { x: (body.box.min.x + body.box.max.x) / 2, y: (body.box.min.y + body.box.max.y) / 2, z: body.box.min.z } : { x: 0, y: 0, z: 0 };
  return { level: ctx.levelNameOf(el), x_ft: feet(c.x), y_ft: feet(c.y), z_ft: feet(c.z) };
}

function words(ctx: RuleContext, lp: LoadRecord): string {
  return `${loadPointLabel(ctx.model.elements, lp)} ${anchorWords(loadAnchorOf(lp), (id: ElementId) => ctx.name(id))}`;
}

const equipmentAuditCache = new WeakMap<ModelState, Map<string, Map<string, EquipmentAuditFinding[]>>>();

/** What a firm or a project can set on the drift check. Defaults are the audit's own. */
const EQUIPMENT_DRIFT_PARAMS = {
  numericRelativeTolerance: {
    type: "number",
    default: 1e-4,
    unit: "ratio",
    min: 0,
    max: 1,
    description: "How far a modeled number may differ from its baseline, as a share of the baseline, before it counts as drift (0.05 allows 5%).",
  },
  numericAbsoluteTolerance: {
    type: "number",
    default: 1e-6,
    unit: "value's own unit",
    min: 0,
    max: 1_000_000,
    description: "How far a modeled number may differ from its baseline in the value's own unit before it counts as drift. Either tolerance met clears it.",
  },
  loadParameterKeys: {
    type: "string_list",
    default: [],
    description: "More part parameter names to compare with the baseline, beyond the built-in load values.",
  },
} as const satisfies NonNullable<RuleDef["params"]>;

function equipmentAuditOptionsFrom(params: RuleContext["params"]): { readonly key: string; readonly options: AuditEquipmentOptions } {
  const rel = typeof params.numericRelativeTolerance === "number" ? params.numericRelativeTolerance : undefined;
  const abs = typeof params.numericAbsoluteTolerance === "number" ? params.numericAbsoluteTolerance : undefined;
  const loadParameterKeys =
    Array.isArray(params.loadParameterKeys) && params.loadParameterKeys.every((k) => typeof k === "string") && params.loadParameterKeys.length > 0
      ? (params.loadParameterKeys as readonly string[])
      : undefined;
  const key = JSON.stringify({ rel, abs, loadParameterKeys });
  const options: AuditEquipmentOptions = {
    ...(rel !== undefined ? { numericRelativeTolerance: rel } : {}),
    ...(abs !== undefined ? { numericAbsoluteTolerance: abs } : {}),
    ...(loadParameterKeys ? { loadParameterKeys } : {}),
  };
  return { key, options };
}

function equipmentFindingsByPart(model: ModelState, params: RuleContext["params"]): Map<string, EquipmentAuditFinding[]> {
  const { key, options } = equipmentAuditOptionsFrom(params);
  let byKey = equipmentAuditCache.get(model);
  if (!byKey) {
    byKey = new Map();
    equipmentAuditCache.set(model, byKey);
  }
  let byPart = byKey.get(key);
  if (!byPart) {
    byPart = new Map();
    const report = auditEquipmentRequirements(model, options);
    for (const f of report.findings) {
      if (!f.partId) continue;
      const list = byPart.get(f.partId);
      if (list) list.push(f);
      else byPart.set(f.partId, [f]);
    }
    byKey.set(key, byPart);
  }
  return byPart;
}

function partRuleAt(ctx: RuleContext, part: PartInstance) {
  const body = ctx.body(part.id);
  if (body) {
    const c = {
      x: (body.box.min.x + body.box.max.x) / 2,
      y: (body.box.min.y + body.box.max.y) / 2,
      z: body.box.min.z,
    };
    return { level: ctx.levelNameOf(part), x_ft: feet(c.x), y_ft: feet(c.y), z_ft: feet(c.z) };
  }
  return { level: ctx.levelNameOf(part), x_ft: feet(part.position.x), y_ft: feet(part.position.y), z_ft: feet(part.offsetMm) };
}

export const requirementRules: readonly RuleDef[] = [
  {
    id: "client-layout-drift",
    version: 1,
    pack: "placement",
    severity: "warning",
    title: "Room layout differs from the client review or cannot be verified",
    scope: "element",
    kinds: ["determination"],
    reads: ["part", "part_type", "space", "wall", "room"],
    partialModelReadIssue(_model, scope) {
      const missing = ["determination", "part", "part_type", "space", "wall", "room"].filter(kind => !scope.holdsAll(kind));
      return missing.length ? "Check client layouts with reads.all set to true." : null;
    },
    run(ctx, el) {
      const row = reviewLayouts(ctx.model).get(el.id);
      if (!row || row.state === "matches") return;
      const room = ctx.model.elements[row.spaceId];
      const part = row.examplePartId ? ctx.model.elements[row.examplePartId] : undefined;
      const pos = part?.kind === "part" ? part.position : room?.kind === "space" && room.bounds.kind === "outline" ? room.bounds.outline[0] : null;
      ctx.emit({
        rule: "client-layout-drift", severity: "warning",
        elementIds: [el.id, ...(room ? [room.id] : []), ...(part ? [part.id] : [])],
        at: { level: room ? ctx.levelNameOf(room) : "", x_ft: feet(pos?.x ?? 0), y_ft: feet(pos?.y ?? 0), z_ft: 0 },
        message: clip(row.message),
      });
    },
  },
  {
    id: "load-unserved",
    version: 1,
    pack: "systems",
    severity: "info",
    title: "A load typed before it is drawn that names no source (panel, meter, heater, unit) yet",
    scope: "element",
    kinds: ["load_point"],
    run: (ctx, el) => {
      if (!isLoad(el) || !el.anchor || el.anchor.kind === "run_end" || el.servedBy) return;
      ctx.emit({
        rule: "load-unserved",
        severity: "info",
        elementIds: [el.id],
        at: loadRuleAt(ctx, el),
        message: clip(`${words(ctx, el)} has no source yet, so no panel, meter or heater counts it`),
        fix: { tool: LOAD_RULE_FIX, hint: "set served_by to the panel, meter, water heater or unit that serves it" },
      });
    },
  },
  {
    id: "load-status-mismatch",
    version: 1,
    pack: "systems",
    severity: "warning",
    title: "A load whose drawing disagrees with its source, or whose source, space or fixture was deleted",
    scope: "element",
    kinds: ["load_point"],
    run: (ctx, el) => {
      if (!isLoad(el)) return;
      const s = loadStatusOf(ctx.model.elements, el, activeDrawnSource());
      if (s.status !== "mismatch" || !s.why) return;
      const ids = [el.id, ...s.reads.filter((id) => ctx.model.elements[id] && id !== el.id)].filter((id, i, all) => all.indexOf(id) === i);
      ctx.emit({
        rule: "load-status-mismatch",
        severity: "warning",
        elementIds: ids,
        at: loadRuleAt(ctx, el),
        message: clip(`${loadPointLabel(ctx.model.elements, el)}: ${s.why}`),
        fix: { tool: LOAD_RULE_FIX, hint: "name the source it is really served from, or move it" },
      });
    },
  },
  {
    id: "equipment-requirements-drift",
    version: 1,
    pack: "systems",
    severity: "warning",
    title: "Equipment whose placement, connected services, load coverage, or parameters drifted from its requirements baseline",
    scope: "element",
    kinds: ["part"],
    reads: ["load_point", "service_link", "run_segment", "run_fitting", "part_type"],
    params: EQUIPMENT_DRIFT_PARAMS,
    run: (ctx, el) => {
      if (el.kind !== "part") return;
      if (el.planned === undefined && el.values[EQUIPMENT_BASELINE_PARAM] === undefined) return;
      const findings = equipmentFindingsByPart(ctx.model, ctx.params).get(el.id);
      if (!findings || findings.length === 0) return;
      const primary = findings.find((f) => f.severity === "error") ?? findings[0]!;
      const severity = findings.some((f) => f.severity === "error") ? "error" : primary.severity;
      const suffix = findings.length > 1 ? ` (+${findings.length - 1} more requirement drift issue${findings.length === 2 ? "" : "s"})` : "";
      ctx.emit({
        rule: "equipment-requirements-drift",
        severity,
        elementIds: [el.id],
        at: partRuleAt(ctx, el),
        message: clip(`${primary.message}${suffix}`),
        fix: { tool: "bim_run_script", hint: "connect required services, add load coverage, or reconcile modeled values with req_baseline" },
      });
    },
  },
];
