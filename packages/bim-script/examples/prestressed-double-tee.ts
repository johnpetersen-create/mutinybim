// A field-topped 12DT34-like double tee over a 60 ft parking bay, checked with the Structural
// add-on's struct.prestressed_member calc (ACI 318-19, PCI camber multipliers): strand and concrete
// stresses at transfer and service, φMn against Mu, 1.2 Mcr, shear at h/2, camber and live deflection.
// The section properties are an idealised 12DT34 (not the PCI table): a precast section catalogue is
// issue #1209. The live calc block on S-502 reads the span from the tee it names as its subject.
// Needs licensed review: a licensed structural engineer has not reviewed this method.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

/** The member and its loads in the calc's own inputs (plain numbers, unit in the name). */
const DOUBLE_TEE = {
  mark: "DT-1",
  member_type: "double_tee",
  area_in2: 592,
  inertia_in4: 62935,
  yb_in: 24.85,
  h_in: 34,
  top_width_in: 144,
  top_flange_in: 2,
  web_width_in: 9.5,
  fci_psi: 4500,
  fc_psi: 6000,
  e_end_in: 11.85,
  e_mid_in: 20.85,
  loss_percent: 20,
  topping_in: 3,
  topping_fc_psi: 5000,
  // 5 psf over the 12 ft tee: sealer, lighting and sprinkler mains.
  superimposed_dead_plf: 60,
} as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {
    strands: { type: "number", label: "Strands, ½ in. 270 ksi (12 checks out; try 6)", default: 12 },
    live_psf: { type: "number", label: "Parking live load, psf", default: 40 },
  },
  run(ctx, { strands, live_psf }) {
    const span = units.ft(60);
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    // The tee as a beam element (a 12 ft × 34 in. box until precast sections can draw its stems).
    const tee = building.beam(ctx, { level, from: { x: units.ft(0), y: units.ft(6) }, to: { x: span, y: units.ft(6) }, width: units.ft(12), depth: units.in(34), mark: "DT-1" });
    const inputs = { ...DOUBLE_TEE, span_ft: units.in_(span, "ft"), strand_count: strands, live_plf: live_psf * 12 };
    const answer = ctx.calc({ calc: "struct.prestressed_member", inputs });
    if (!answer.ok) throw new Error(answer.reason);
    const value = (key: string) => answer.run.values.find((v) => v.key === key)?.value ?? null;
    ctx.report("DT-1 prestressed member check", {
      phiMnKipFt: value("phi_mn_kip_ft"),
      muKipFt: value("mu_kip_ft"),
      flexureRatio: value("flexure_ratio"),
      serviceClass: value("service_class"),
      phiVcKip: value("phi_vc_kip"),
      vuKip: value("vu_kip"),
      camberFinalIn: value("camber_final_in"),
      liveDeflectionIn: value("live_deflection_in"),
      checksFailed: value("checks_failed"),
      issues: answer.run.issues.filter((i) => (i as { severity?: string }).severity !== "info").map((i) => (i as { message?: string }).message),
    });
    // The same check as a live block on a sheet: its span comes from the tee, the rest from the options.
    const sheet = documents.sheet(ctx, { number: "S-502", name: "PRECAST MEMBER CALCULATIONS" });
    const { span_ft: _span, ...options } = inputs;
    documents.placeCalcBlock(ctx, sheet, "struct.prestressed_member", { x: units.mm(40), y: units.mm(40) }, { subjectId: tee, title: "DT-1 PRESTRESSED DOUBLE TEE CHECK (ACI 318-19)", options });
    ctx.label(value("checks_failed") === 0 ? `DT-1 passes with ${strands} strands` : `DT-1 fails ${value("checks_failed")} checks with ${strands} strands`);
  },
});
