import { z } from "zod";
import { necCite, necEdition, NEC_EDITIONS, PERMITZIP_DESIGN_CRITERIA, resolveNecEdition, type NecEdition, type ProjectElectricalAdoption } from "@permitzip/bim-calc";
import { CONDUIT_TYPES, QUANTITIES, QUANTITY_KEYS, bagSummary, connectionTypeSummary, connectionTypes, readActiveCodeAdoptions, type ModelState } from "@permitzip/bim-kernel";
import { circuitTemplateOf, circuitTemplates } from "./catalog/circuit-templates";
import { feederTypeText, feederTypes } from "./catalog/feeder-types";
import { necElectricalRules } from "./calc/aggregation-rules";
import { proposeFeederType } from "./calc/feeder-type";
import { electricalCheck } from "./connections/check";
import { ElectricalLoadEngine, vaPerAmp } from "./connections/engine";
import { distributionEquipment } from "./connections/panel";
import { planRebalance } from "./connections/rebalance";
import { CONNECTED_LOAD_ONLY } from "./connections/rules";
import { distributionOf } from "./connections/systems";
import { planCircuitTemplate } from "./connections/templates";
import { reviewSelectedLuminaireSources } from "./photometrics/parameters";
import { exportRadianceScene } from "./photometrics/radiance-export";
import { ELECTRICAL_TOOL_ARGS, type ElectricalPackRead } from "./agent-tools";
import { CONDUIT_MAX_BENDS_DEG, CONDUIT_PRODUCTS, CONDUIT_TRADE_SIZES, conduitInternalAreas, conduitOutsideDiameterMm, racewayBendCodeCitation, racewayMinBendRadiusMm } from "./conduit/products";

/**
 * The Electrical add-on's whole-panel answers as pack reads, so a script
 * reaches them with `ctx.read(id, input)` on its working copy, the same
 * numbers the Electrical tab and the electrical tools show: a panel's loads
 * and phase totals, the design check, the catalogue, a phase rebalance plan,
 * a room template's circuits, a feeder size. Reads never edit: a plan's
 * `command` is the edit, sent with `ctx.edit` when the script decides to.
 */

type Elements = ModelState["elements"];

/** A panel, switchboard or transformer by id or name (any case); null when there is none. */
export function findPanelId(elements: Elements, key: string): string | null {
  const k = key.trim().toLowerCase();
  return distributionEquipment(elements).find((d) => d.id === key || d.name.toLowerCase() === k)?.id ?? null;
}

/** A room by id or number (any case); null when there is none. */
export function findRoomId(elements: Elements, key: string): string | null {
  const direct = elements[key];
  if (direct?.kind === "room") return direct.id;
  const k = key.trim().toLowerCase();
  for (const el of Object.values(elements)) if (el.kind === "room" && el.number.trim().toLowerCase() === k) return el.id;
  return null;
}

const noPanel = (elements: Elements, key: string) => ({ refused: `No panel "${key}". Distribution equipment here: ${distributionEquipment(elements).map((d) => d.name).join(", ") || "none yet"}.` });

const edition = z.enum(NEC_EDITIONS).optional().describe("NEC edition for demand factors; absent: model code_of_record.electrical, else jurisdiction adoption, else connected load only.");

export type ElectricalCodeSource = "explicit" | "code_of_record" | "jurisdiction" | "connected_only";

export interface ModelElectricalCodeRecord {
  readonly adoption: ProjectElectricalAdoption | null;
  readonly jurisdiction: string | null;
}

/**
 * Reads active model-level `code_of_record.electrical` and `jurisdiction` determinations
 * (ignoring superseded/rejected records), matching `ctx.calc`.
 */
export function readModelElectricalCodeRecord(model: Pick<ModelState, "elements">): ModelElectricalCodeRecord {
  const { jurisdiction, byDomain } = readActiveCodeAdoptions(model, { electrical: "NEC" });
  const hit = byDomain.electrical;
  const adoption: ProjectElectricalAdoption | null = hit
    ? { codeName: hit.codeName, edition: hit.edition, status: hit.status }
    : null;
  return { adoption, jurisdiction };
}

export type ResolvedElectricalRules =
  | {
      readonly rules: ReturnType<typeof necElectricalRules> | typeof CONNECTED_LOAD_ONLY;
      readonly edition: NecEdition | null;
      readonly source: ElectricalCodeSource;
      readonly note: string | null;
    }
  | { readonly refused: string };

/**
 * Resolves electrical demand rules in unified code-of-record order:
 * 1. Explicit `nec_edition` argument (noting any override against the model's recorded code)
 * 2. Model's active `code_of_record.electrical` determination
 * 3. Model's active `jurisdiction` adopted NEC edition
 * 4. Fallback to `CONNECTED_LOAD_ONLY` (with its placeholder note)
 */
export function resolveModelElectricalRules(
  model: Pick<ModelState, "elements">,
  nec: (typeof NEC_EDITIONS)[number] | undefined,
): ResolvedElectricalRules {
  const record = readModelElectricalCodeRecord(model);
  let recorded: { readonly edition: NecEdition; readonly source: "code_of_record" | "jurisdiction" } | null = null;
  if (record.adoption) {
    const fromAdoption = resolveNecEdition({ projectAdoption: record.adoption });
    if (fromAdoption.ok) recorded = { edition: fromAdoption.edition, source: "code_of_record" };
  }
  if (!recorded && record.jurisdiction) {
    const fromJurisdiction = resolveNecEdition({ jurisdiction: record.jurisdiction });
    if (fromJurisdiction.ok) recorded = { edition: fromJurisdiction.edition, source: "jurisdiction" };
  }

  if (nec) {
    const resolved = resolveNecEdition({ necEdition: nec });
    if (!resolved.ok) return { refused: resolved.reason };
    const note =
      recorded && recorded.edition.edition !== resolved.edition.edition
        ? recorded.source === "code_of_record"
          ? `Explicit nec_edition ${resolved.edition.edition} differs from model code_of_record.electrical (NEC ${recorded.edition.edition}).`
          : `Explicit nec_edition ${resolved.edition.edition} differs from model jurisdiction adoption (NEC ${recorded.edition.edition}).`
        : null;
    return { rules: necElectricalRules(resolved.edition), edition: resolved.edition, source: "explicit", note };
  }

  if (record.adoption) {
    const fromAdoption = resolveNecEdition({ projectAdoption: record.adoption });
    if (fromAdoption.ok) {
      return { rules: necElectricalRules(fromAdoption.edition), edition: fromAdoption.edition, source: "code_of_record", note: null };
    }
    // If code_of_record.electrical names an unsupported NEC edition (e.g. NEC 2017), surface the exact refusal.
    if (fromAdoption.reason.includes("This project's electrical code is")) {
      return { refused: fromAdoption.reason };
    }
  }

  if (record.jurisdiction) {
    const fromJurisdiction = resolveNecEdition({ jurisdiction: record.jurisdiction });
    if (fromJurisdiction.ok) {
      return { rules: necElectricalRules(fromJurisdiction.edition), edition: fromJurisdiction.edition, source: "jurisdiction", note: null };
    }
  }

  return { rules: CONNECTED_LOAD_ONLY, edition: null, source: "connected_only", note: null };
}

const LOADS_INPUT = z.object({ panel: z.string().min(1).max(200), nec_edition: edition });
const CHECK_INPUT = z.object({ nec_edition: edition });
const CATALOG_INPUT = z.object({ kind: z.enum(["all", "connection_types", "feeder_types", "templates"]).optional() });
const REBALANCE_INPUT = z.object({ panel: z.string().min(1).max(200), keep_circuits: z.array(z.string().min(1)).max(200).optional(), max_moves: z.number().int().min(1).max(84).optional() });
const TEMPLATE_INPUT = z.object({
  template: z.string().min(1).max(200),
  units: z.array(z.object({ panel: z.string().min(1).max(200), rooms: z.array(z.string().min(1)).min(1).max(100), label: z.string().max(120).optional() })).min(1).max(200),
});
const FEEDER_INPUT = z.object({
  panel: z.string().min(1).max(200),
  nec_edition: edition,
  length_ft: ELECTRICAL_TOOL_ARGS.bim_electrical_catalog.length_ft,
  material: ELECTRICAL_TOOL_ARGS.bim_electrical_catalog.material,
  conduit: ELECTRICAL_TOOL_ARGS.bim_electrical_catalog.conduit,
});

const issuesIn = (error: z.ZodError) => ({ refused: `Those inputs don't fit: ${error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}` });

/** The connection types, feeder types and room templates the model holds. */
export function electricalCatalog(model: ModelState, kind: "all" | "connection_types" | "feeder_types" | "templates" = "all") {
  return {
    ...(kind === "all" || kind === "connection_types" ? { connection_types: connectionTypes(model).map((r) => ({ ...r.entry, summary: connectionTypeSummary(r.entry), ...(r.entry.quantities ? { loads: bagSummary(r.entry.quantities) } : {}) })), quantity_units: Object.fromEntries(QUANTITY_KEYS.map((k) => [k, QUANTITIES[k].unit])) } : {}),
    ...(kind === "all" || kind === "feeder_types" ? { feeder_types: feederTypes(model).map((r) => ({ ...r.entry, schedule: feederTypeText(r.entry) })) } : {}),
    ...(kind === "all" || kind === "templates" ? { room_templates: circuitTemplates(model).map((r) => r.entry) } : {}),
  };
}

export interface FeederProposalOptions {
  readonly lengthFt?: number;
  readonly material?: z.infer<typeof FEEDER_INPUT>["material"];
  readonly conduit?: z.infer<typeof FEEDER_INPUT>["conduit"];
}

/** The feeder type a panel's demand load needs (its record ready to save), or why not. */
export function feederProposal(model: ModelState, nec: NecEdition, panelId: string, options: FeederProposalOptions = {}) {
  const part = model.elements[panelId];
  const info = part?.kind === "part" ? distributionOf(model.elements, part) : null;
  if (!info) return { refused: `${panelId} is not a panel, switchboard or transformer.` };
  const report = new ElectricalLoadEngine(necElectricalRules(nec)).report(model, panelId);
  if (!report) return { refused: `${info.name} has no load report.` };
  const per = vaPerAmp(info.supply);
  const continuousA = report.demand.continuousVa / per;
  const noncontinuousA = Math.max(0, report.demand.demandVa - report.demand.continuousVa) / per;
  const sized = proposeFeederType(nec, PERMITZIP_DESIGN_CRITERIA, { system: info.supply, continuousA, noncontinuousA, ...(options.lengthFt ? { lengthFt: options.lengthFt } : {}), ...(options.material ? { material: options.material } : {}), ...(options.conduit ? { conduit: options.conduit } : {}) });
  return sized.entry
    ? { for: info.name, entry: sized.entry, schedule: feederTypeText(sized.entry), steps: sized.run.steps.map((st) => `${st.label}: ${st.detail}`), issues: sized.run.issues.map((i) => i.message) }
    : { for: info.name, refused: sized.refusal };
}

function loadsRead(model: ModelState, input: unknown) {
  const parsed = LOADS_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  const panelId = findPanelId(model.elements, parsed.data.panel);
  if (!panelId) return noPanel(model.elements, parsed.data.panel);
  const r = resolveModelElectricalRules(model, parsed.data.nec_edition);
  if ("refused" in r) return r;
  const report = new ElectricalLoadEngine(r.rules).report(model, panelId);
  if (!report) return { refused: `${parsed.data.panel} has no load report.` };
  if (!r.note) return report;
  return {
    ...report,
    demand: { ...report.demand, notes: [...report.demand.notes, r.note] },
    codeNote: r.note,
  };
}

function checkRead(model: ModelState, input: unknown) {
  const parsed = CHECK_INPUT.safeParse(input ?? {});
  if (!parsed.success) return issuesIn(parsed.error);
  const r = resolveModelElectricalRules(model, parsed.data.nec_edition);
  if ("refused" in r) return r;
  return {
    items: electricalCheck(new ElectricalLoadEngine(r.rules), model).map((i) => ({ severity: i.severity, says: i.message, elementIds: i.elementIds })),
    rules: { id: r.rules.id, label: r.rules.label, placeholder: r.rules.placeholder },
    ...(r.note ? { note: r.note } : {}),
  };
}

function catalogRead(model: ModelState, input: unknown) {
  const parsed = CATALOG_INPUT.safeParse(input ?? {});
  return parsed.success ? electricalCatalog(model, parsed.data.kind) : issuesIn(parsed.error);
}

function rebalanceRead(model: ModelState, input: unknown) {
  const parsed = REBALANCE_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  const panelId = findPanelId(model.elements, parsed.data.panel);
  if (!panelId) return noPanel(model.elements, parsed.data.panel);
  const plan = planRebalance(model.elements, panelId, { ...(parsed.data.keep_circuits ? { keep: parsed.data.keep_circuits } : {}), ...(parsed.data.max_moves ? { maxMoves: parsed.data.max_moves } : {}) });
  return plan ?? { refused: `${parsed.data.panel} has no slots to rebalance.` };
}

function templateRead(model: ModelState, input: unknown) {
  const parsed = TEMPLATE_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  const template = circuitTemplateOf(model.elements, parsed.data.template);
  if (!template) return { refused: `No room template "${parsed.data.template}". Templates here: ${circuitTemplates(model).map((t) => t.entry.name).join(", ") || "none yet"}.` };
  const units = [];
  for (const u of parsed.data.units) {
    const panelId = findPanelId(model.elements, u.panel);
    if (!panelId) return noPanel(model.elements, u.panel);
    const roomIds: string[] = [];
    for (const r of u.rooms) {
      const id = findRoomId(model.elements, r);
      if (!id) return { refused: `No room "${r}".` };
      roomIds.push(id);
    }
    units.push({ panelId, roomIds, ...(u.label ? { label: u.label } : {}) });
  }
  return planCircuitTemplate(model, template, units);
}

function feederRead(model: ModelState, input: unknown) {
  const parsed = FEEDER_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  const panelId = findPanelId(model.elements, parsed.data.panel);
  if (!panelId) return noPanel(model.elements, parsed.data.panel);
  const r = resolveModelElectricalRules(model, parsed.data.nec_edition);
  if ("refused" in r) return r;
  if (!r.edition) {
    return { refused: "Say which NEC edition the project is under (2020 or 2023), or record code_of_record.electrical or jurisdiction on the model." };
  }
  const { length_ft, material, conduit } = parsed.data;
  const out = feederProposal(model, r.edition, panelId, { ...(length_ft ? { lengthFt: length_ft } : {}), ...(material ? { material } : {}), ...(conduit ? { conduit } : {}) });
  return r.note && !("refused" in out) ? { ...out, note: r.note } : out;
}

const RADIANCE_EXPORT_INPUT = z
  .object({
    skyModel: z.enum(["cie_overcast", "cie_clear", "cie_intermediate"]).optional(),
    sunAzimuthDeg: z.number().finite().min(0).max(360).optional(),
    sunElevationDeg: z.number().finite().min(1).max(89).optional(),
    includeLuminaires: z.boolean().optional(),
    gridSpacingFt: z.number().finite().min(0.5).max(20).optional(),
    workplaneHeightIn: z.number().finite().min(0).max(120).optional(),
  })
  .strict();

function radianceExportRead(model: ModelState, input: unknown) {
  const parsed = RADIANCE_EXPORT_INPUT.safeParse(input ?? {});
  if (!parsed.success) return issuesIn(parsed.error);
  const d = parsed.data;
  return exportRadianceScene(model, {
    ...(d.skyModel !== undefined ? { skyModel: d.skyModel } : {}),
    ...(d.sunAzimuthDeg !== undefined ? { sunAzimuthDeg: d.sunAzimuthDeg } : {}),
    ...(d.sunElevationDeg !== undefined ? { sunElevationDeg: d.sunElevationDeg } : {}),
    ...(d.includeLuminaires !== undefined ? { includeLuminaires: d.includeLuminaires } : {}),
    ...(d.gridSpacingFt !== undefined ? { gridSpacingFt: d.gridSpacingFt } : {}),
    ...(d.workplaneHeightIn !== undefined ? { workplaneHeightIn: d.workplaneHeightIn } : {}),
  });
}

const round3 = (v: number | null): number | null => (v === null ? null : Math.round(v * 1000) / 1000);
const CONDUIT_INPUT = z.object({ type: z.enum(CONDUIT_TYPES).optional() }).strict();

/** Conduit types, their listed trade sizes, outside diameters and bend radii, as the routing bends use them (needs licensed review). */
function conduitProductsRead(_model: ModelState, input: unknown) {
  const parsed = CONDUIT_INPUT.safeParse(input ?? {});
  if (!parsed.success) return issuesIn(parsed.error);
  const products = CONDUIT_PRODUCTS.filter((p) => !parsed.data.type || p.type === parsed.data.type);
  const allCables = products.length > 0 && products.every((p) => p.isCable);
  const anyCables = products.some((p) => p.isCable);
  const source = allCables
    ? "NEC 2023 §338.24 applies to Type SER/SEU. The 360° raceway limit does not apply. Bend radii are unknown without a verified cable outside diameter. Check the cable dimensions and product ranges before permit use."
    : anyCables
      ? "NEC 2023 raceway articles (.20 sizes, .24 bends, .26 between pull points) and Chapter 9 Table 2 cover raceways. The 360° limit applies only to raceways. For SER/SEU (NEC 2023 §338.24), bend radii are unknown without a verified cable outside diameter. Check all built-in values before permit use."
      : "NEC 2023 raceway articles (.20 sizes, .24 bends, .26 360° between pull points) and Chapter 9 Table 2; built-in values that need checking for permit work";
  return {
    maxBendsDeg: allCables ? null : CONDUIT_MAX_BENDS_DEG,
    products: products.map((p) => ({
      type: p.type,
      name: p.name,
      article: p.article,
      ductBank: p.ductBank,
      maxBendsDeg: p.isCable ? null : CONDUIT_MAX_BENDS_DEG,
      bendRadiusSource: racewayBendCodeCitation(p.type),
      outsideDiameterBasis: p.dimensions?.basis ?? null,
      outsideDiameterSource: p.dimensions?.source ?? null,
      internalAreaSource: p.dimensions?.areaTables.length ? necCite(necEdition("2023"), "conduit_areas", "100% area in square inches").text : null,
      sizes: CONDUIT_TRADE_SIZES.filter((t) => t.inches >= p.minInches && t.inches <= p.maxInches).map((t) => {
        const size = { shape: "conduit" as const, tradeSizeMm: t.inches * 25.4, conduitType: p.type };
        return {
          trade: t.label,
          inches: t.inches,
          metric: t.metric,
          tradeSizeMm: size.tradeSizeMm,
          outsideDiameterMm: conduitOutsideDiameterMm(size),
          internalAreas: conduitInternalAreas(size),
          bendRadiusMm: {
            oneShot: round3(racewayMinBendRadiusMm(size, "one_shot")),
            other: round3(racewayMinBendRadiusMm(size, "other")),
          },
        };
      }),
    })),
    source,
  };
}

const LUMINAIRE_SOURCE_INPUT = z.object({
  fixtureIds: z.array(z.string().min(1).max(120)).min(1).max(8),
  expectedModelId: z.string().min(1).max(200).optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
}).strict();

function luminaireSourceRead(model: ModelState, input: unknown) {
  const parsed = LUMINAIRE_SOURCE_INPUT.safeParse(input);
  if (!parsed.success) return issuesIn(parsed.error);
  const { fixtureIds, expectedModelId, expectedRevision } = parsed.data;
  if (expectedModelId !== undefined && expectedModelId !== model.modelId) return { refused: "This is not the selected model copy." };
  if (expectedRevision !== undefined && expectedRevision !== model.revision) {
    return { refused: "The model revision changed. Read the selected fixtures again." };
  }
  return reviewSelectedLuminaireSources(model, fixtureIds);
}

export const ELECTRICAL_SCRIPT_READS: readonly ElectricalPackRead[] = [
  { id: "electrical.conduit_products", label: "Conduit types, trade sizes, outside diameters, internal areas and bend radii", run: conduitProductsRead },
  { id: "electrical.loads", label: "A panel's connected and demand loads, per phase", run: loadsRead },
  { id: "electrical.check", label: "The electrical design check", run: checkRead },
  { id: "electrical.catalog", label: "Connection types, feeder types and room templates", run: catalogRead },
  { id: "electrical.rebalance_plan", label: "Phase moves that balance a panel", run: rebalanceRead },
  { id: "electrical.circuit_template_plan", label: "A room template's circuits for the units given", run: templateRead },
  { id: "electrical.feeder_proposal", label: "The feeder a panel's demand load needs", run: feederRead },
  { id: "electrical.luminaire_source_evidence", label: "The distribution and aiming used by selected native luminaires", run: luminaireSourceRead },
  { id: "electrical.export_radiance", label: "Export LBNL Radiance .rad, .ies, and .pts scene files from the model", run: radianceExportRead },
];
