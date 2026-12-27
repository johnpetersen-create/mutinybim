// A fabricated W row showing the model-linked AISC strength calculation's
// explicit-catalogue script path. It is not AISC data or for engineering use.
import { building, defineScript, units } from "@permitzip/bim-script";

const source = { publication: "Synthetic beam example", release: "example-only", consistentWith: "fabricated section data" };
const properties = {
  bf_2tf: 7,
  h_tw: 44,
  Zx: 100,
  Sx: 90,
  d: 24,
  tw: 0.5,
  bf: 14,
  tf: 1,
  kdes: 1,
  ry: 2.5,
  rts: 3,
  J: 2,
  ho: 23,
} as const;
const propertyInfo = {
  bf_2tf: { header: "bf/2tf", unit: "1", kind: "ratio", metricUnit: "1", metricScale: 1 },
  h_tw: { header: "h/tw", unit: "1", kind: "ratio", metricUnit: "1", metricScale: 1 },
  Zx: { header: "Zx", unit: "in3", kind: "section_modulus", metricUnit: "mm3", metricScale: 1e3 },
  Sx: { header: "Sx", unit: "in3", kind: "section_modulus", metricUnit: "mm3", metricScale: 1e3 },
  d: { header: "d", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1 },
  tw: { header: "tw", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1 },
  bf: { header: "bf", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1 },
  tf: { header: "tf", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1 },
  kdes: { header: "kdes", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1 },
  ry: { header: "ry", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1 },
  rts: { header: "rts", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1 },
  J: { header: "J", unit: "in4", kind: "second_moment_of_area", metricUnit: "mm4", metricScale: 1e3 },
  ho: { header: "ho", unit: "in", kind: "length", metricUnit: "mm", metricScale: 1 },
} as const;
const designation = "W-SYNTH";
function metricValue(key: keyof typeof properties, value: number): string {
  const property = propertyInfo[key];
  const customaryToMetric: Record<string, number> = { "1": 1, in: 25.4, in3: 16387.064, in4: 416231.4256 };
  const factor = customaryToMetric[property.unit];
  if (factor === undefined) throw new Error(`No synthetic conversion is defined for ${key} (${property.unit}).`);
  return Number((value * factor / property.metricScale).toPrecision(3)).toString();
}
const propertyColumns = Object.entries(properties).flatMap(([key]) => {
  const property = propertyInfo[key as keyof typeof propertyInfo];
  if (!property) throw new Error(`Unknown synthetic steel property ${key}`);
  return [
    { key: `customary:${key}`, label: `${property.header} (customary)`, unit: property.unit },
    { key: `metric:${key}`, label: `${property.header} (metric)`, unit: property.metricUnit },
    { key: `verification:${key}`, label: `${property.header} verification evidence` },
  ];
});
const columns = [
  { key: "record", label: "Record" },
  { key: "family", label: "Shape family" },
  { key: "manual", label: "Manual designation" },
  { key: "edi", label: "EDI designation" },
  { key: "metric_manual", label: "Metric designation" },
  { key: "metric_edi", label: "Metric EDI designation" },
  { key: "special_note", label: "Special note" },
  { key: "source_publication", label: "Source publication" },
  { key: "source_release", label: "Source release" },
  { key: "source_consistent_with", label: "Consistent with" },
  { key: "source_release_date", label: "Release date" },
  { key: "source_notice", label: "Source notice" },
  { key: "verification_state", label: "Verification model" },
  { key: "verification_note", label: "Legacy verification note" },
  ...propertyColumns,
];
const metadata: Record<string, string | null> = {
  record: "catalogue",
  source_publication: source.publication,
  source_release: source.release,
  source_consistent_with: source.consistentWith,
  source_release_date: null,
  source_notice: "Fabricated synthetic values; not AISC data.",
  verification_state: "property-level",
  verification_note: null,
};
const row = columns.map((column) => {
  if (column.key === "record") return "shape";
  if (["source_publication", "source_release", "source_consistent_with", "source_release_date", "source_notice", "verification_state", "verification_note"].includes(column.key)) return null;
  if (column.key === "family") return "W";
  if (column.key === "manual" || column.key === "edi") return designation;
  if (column.key === "metric_manual" || column.key === "metric_edi") return `${designation}-METRIC`;
  if (column.key === "special_note") return "F";
  if (column.key.startsWith("customary:")) return String(properties[column.key.slice("customary:".length) as keyof typeof properties]);
  if (column.key.startsWith("metric:")) {
    const key = column.key.slice("metric:".length) as keyof typeof properties;
    return metricValue(key, properties[key]);
  }
  if (column.key.startsWith("verification:")) {
    const key = column.key.slice("verification:".length);
    const property = propertyInfo[key as keyof typeof propertyInfo];
    if (!property) throw new Error(`Unknown synthetic steel property ${key}`);
    return JSON.stringify({
      state: "verified",
      designation,
      family: "W",
      propertyKey: key,
      unit: property.unit,
      kind: property.kind,
      metricUnit: property.metricUnit,
      metricScale: property.metricScale,
      sourcePublication: source.publication,
      sourceRelease: source.release,
      sourceValue: String(properties[key as keyof typeof properties]),
      metricValue: metricValue(key as keyof typeof properties, properties[key as keyof typeof properties]),
      evidence: {
        method: "independent_calculation",
        reference: "Synthetic example fixture",
        location: `${designation} ${key}`,
        checkedBy: "Example fixture only",
        checkedAt: "2026-01-01T00:00:00.000Z",
        note: "Invented success-path data; not engineering evidence or AISC data.",
      },
    });
  }
  return null;
});
const catalogue = {
  id: "struct.steel_sections.w-beam-example",
  slot: "struct.steel_sections",
  name: "Synthetic W-shape strength example",
  columns,
  rows: [columns.map((column) => metadata[column.key] ?? null), row],
  citation: { source: source.publication, section: source.consistentWith, edition: source.release },
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam"], calc: ["struct.w_beam_strength_model"] },
  parameters: {},
  run(ctx) {
    const beamId = "EXAMPLE-W-BEAM-STRENGTH";
    const existing = ctx.model.find(beamId);
    if (existing) {
      if (existing.kind !== "beam" || existing.classId !== "struct.beam_steel" || existing.values?.["struct.section"] !== designation) {
        throw new Error(`${beamId} exists but is not the expected synthetic W-SYNTH beam.`);
      }
    } else {
      const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Synthetic W strength level", elevation: units.ft(0) });
      building.beam(ctx, {
        id: beamId,
        level,
        from: { x: units.ft(0), y: units.ft(0) },
        to: { x: units.ft(30), y: units.ft(0) },
        classId: "struct.beam_steel",
        values: { "struct.section": designation },
        mark: "SYN-STRENGTH-1",
      });
    }
    const answer = ctx.calc({
      calc: "struct.w_beam_strength_model",
      inputs: {
        beam_id: beamId,
        catalogue,
        design_basis: "LRFD",
        fy_ksi: 50,
        e_ksi: 29000,
        member_length_ft: 30,
        unbraced_length_ft: 12,
        c_b: 1,
        mu_kip_ft: 300,
        vu_kip: 160,
        restraints: {
          support_rotation: "restrained",
          segment_ends: "both_ends_lateral_or_twist_braced",
          load_height: "shear_center",
          bending_axis: "major",
          support_condition: "simple_span",
          composite_action: "none",
          other_actions: "none",
          section_condition: "intact",
          web_transverse_stiffeners: "none",
        },
      },
    });
    if (!answer.ok) throw new Error(answer.reason);
    const get = (key: string) => answer.run.values.find((value) => value.key === key)?.value ?? null;
    ctx.report("Synthetic W-beam strength example", {
      warning: "Invented section properties and evidence; not AISC data, a design, or for engineering use.",
      beam: beamId,
      section: designation,
      designBasis: "LRFD",
      outcome: get("strength_outcome"),
      flexuralAvailableKipFt: get("flexural_available"),
      flexuralUtilization: get("flexural_utilization"),
      shearAvailableKip: get("shear_available"),
      shearUtilization: get("shear_utilization"),
      governingLimitState: get("governing_limit_state"),
      catalogueSource: source,
      propertyVerification: "Synthetic fixture only; not licensed engineering review.",
    });
    ctx.label("Model-linked AISC 360-22 W-beam strength example; synthetic data only");
  },
});
