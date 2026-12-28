import {
  runWoodTrussFabrication, trussCutGeometry, woodTrussFabricationCsv,
  woodTrussFabricationInputSchema, WOOD_TRUSS_FABRICATION_EXAMPLE,
} from "../src/wood-engineering";

const sample = () => woodTrussFabricationInputSchema.parse(structuredClone(WOOD_TRUSS_FABRICATION_EXAMPLE));
const status = (input: unknown) => runWoodTrussFabrication(input).values.find((v) => v.key === "status")?.value;
const errors = (input: unknown) => runWoodTrussFabrication(input).issues.filter((i) => i.severity === "error").map((i) => i.message).join("\n");

describe("wood truss fabrication handoff", () => {
  it("encloses both ends of a straight member with opposite cuts", () => {
    // 100 in between joints, 2 in trimmed at each end. At 45 degrees
    // each half-depth is 3 in, so the stock envelope is 96 + 3 + 3.
    const r = trussCutGeometry("M", "2x6", "A", "B", 100, 6, {
      start_inset_in: 2, end_inset_in: 2, start_angle_deg: 45, end_angle_deg: -45,
    });
    expect(r).toMatchObject({ centreLengthIn: 96, stockLengthIn: 102 });
  });
  it("refuses crossed cuts, including a short edge hidden by a long stock envelope", () => {
    expect(trussCutGeometry("M", "2x6", "A", "B", 5, 6, {
      start_inset_in: 0, end_inset_in: 0, start_angle_deg: -45, end_angle_deg: 45,
    })).toEqual(expect.stringMatching(/cuts cross/));
  });
  it("exports schedules only with all matching external records", () => {
    const s = sample();
    expect(status(s)).toBe("passes");
    expect(s.verification!.basis_digest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(woodTrussFabricationCsv({ ...s, verification: { ...s.verification!, basis_digest: "sha256:" + "0".repeat(64) } })).toHaveProperty("refused");
    const csv = woodTrussFabricationCsv(s);
    expect(csv).toHaveProperty("cuts", expect.stringContaining("Stock length"));
    expect(csv).toHaveProperty("plates", expect.stringContaining("X offset"));
    expect(csv).toHaveProperty("drawingSvg", expect.stringContaining('transform="scale(1,-1)"'));
    expect(csv).toHaveProperty("drawingSvg", expect.stringContaining("TC1"));
    const { verification: _v, ...without } = s;
    expect(status(without)).toBe("incomplete");
    expect(woodTrussFabricationCsv(without)).toHaveProperty("refused");
  });
  it("draws the same verified geometry as the schedules even if the caller changes its analysis", () => {
    const input = sample();
    const expected = woodTrussFabricationCsv(input);
    expect(expected).toHaveProperty("drawingSvg");
    let reads = 0;
    const changing = { ...input, get analysis() { return ++reads === 1 ? input.analysis : {}; } };
    expect(woodTrussFabricationCsv(changing)).toEqual(expected);
    expect(reads).toBe(1);
  });
  it("rejects intersecting square ends even with matching external records, and allows touching butt joints", () => {
    const s = sample();
    const pieces = s.pieces.map((p) => ({ ...p, start_inset_in: 0, end_inset_in: 0, start_angle_deg: 0, end_angle_deg: 0 }));
    const digest = runWoodTrussFabrication({ ...s, pieces }).detail?.basisDigest;
    const changed = { ...s, pieces, verification: { ...s.verification!, basis_digest: digest } };
    expect(errors(changed)).toMatch(/TC1 and BC overlap/);
    expect(woodTrussFabricationCsv(changed)).toHaveProperty("refused");
    expect(woodTrussFabricationCsv(s)).toHaveProperty("cuts");
  });
  it("invalidates external records after any layout or load change", () => {
    const s = sample();
    const changed = { ...s, pieces: s.pieces.map((p, n) => n ? p : { ...p, start_inset_in: 1 }) };
    expect(status(changed)).toBe("incomplete");
    expect(errors(changed)).toMatch(/does not match/);
    expect(woodTrussFabricationCsv(changed)).toHaveProperty("refused");
    const analysis = s.analysis as Record<string, unknown>;
    expect(status({ ...s, analysis: { ...analysis, revision: "Revision B" } })).toBe("incomplete");
  });
  it("reports missing, duplicate and out-of-joint plate layouts", () => {
    const s = sample();
    const plates = [...s.plates.slice(1), { ...s.plates[1]!, dx_in: 100 }];
    expect(errors({ ...s, plates })).toMatch(/Duplicate plate/);
    expect(errors({ ...s, plates })).toMatch(/does not cover its joint/);
    expect(errors({ ...s, plates: s.plates.slice(1) })).toMatch(/No near plate/);
  });
  it.each(["near", "far"])("permits edge contact but refuses overlapping plates on the %s face", face => {
    // B and E are 72 in apart on one vertical line. Opposite faces already coincide in the sample.
    const s = sample();
    const layout = (height_in: number) => {
      const plates = s.plates.map(p => p.face === face && (p.joint === "B" || p.joint === "E") ? { ...p, height_in } : p);
      const digest = runWoodTrussFabrication({ ...s, plates }).detail?.basisDigest;
      return { ...s, plates, verification: { ...s.verification!, basis_digest: digest } };
    };
    expect(woodTrussFabricationCsv(layout(72))).toHaveProperty("plates");
    const invalid = layout(73);
    expect(errors(invalid)).toContain(`Plates B/${face} and E/${face} overlap on the same face`);
    expect(woodTrussFabricationCsv(invalid)).toHaveProperty("refused");
  });
  it("rejects a plate centred on a joint when it misses the cut member", () => {
    const s = sample();
    const pieces = s.pieces.map((p) => p.member === "TC1" ? { ...p, start_inset_in: 2 } : p);
    const plates = s.plates.map((p) => p.joint === "A" ? { ...p, width_in: 0.5, height_in: 0.5, angle_deg: 35 } : p);
    expect(errors({ ...s, pieces, plates })).toMatch(/no gross overlap with cut member TC1/);
    expect(woodTrussFabricationCsv({ ...s, pieces, plates })).toHaveProperty("refused");
  });
  it("requires every member and every joint and bearing check", () => {
    const s = sample();
    expect(errors({ ...s, pieces: s.pieces.slice(1) })).toMatch(/No cut layout/);
    const v = s.verification!;
    expect(errors({ ...s, verification: { ...v, joints: v.joints.slice(1), bearings: v.bearings.slice(1) } })).toMatch(/No external joint check/);
    expect(errors({ ...s, verification: { ...v, bearings: v.bearings.slice(1) } })).toMatch(/No external bearing check/);
    expect(status({ ...s, verification: { ...v, deflection: { ...v.deflection, utilisation: 1.1 } } })).toBe("fails");
  });
  it("rejects bent chords and an NDS basis hidden inside the analysis", () => {
    const s = sample();
    const a = s.analysis as { joints: { id: string; x_in: number; y_in: number }[] };
    expect(errors({ ...s, analysis: { ...a, joints: a.joints.map((j) => j.id === "D" ? { ...j, y_in: j.y_in + 1 } : j) } })).toMatch(/bent or repeated/);
    expect(errors({ ...s, analysis: { ...a, nds: s.nds } })).toMatch(/Leave nds out/);
  });
  it("quotes CSV fields and prevents spreadsheet formulas in product text", () => {
    const s = sample();
    const plates = s.plates.map((p) => ({ ...p, product: '=HYPERLINK("example")' }));
    const { verification: v } = s;
    const preliminary = runWoodTrussFabrication({ ...s, plates, verification: undefined });
    const digest = String(preliminary.values.find((x) => x.key === "fabrication_basis")?.value);
    const csv = woodTrussFabricationCsv({ ...s, plates, verification: { ...v!, basis_digest: digest } });
    expect(csv).toHaveProperty("plates", expect.stringContaining("'=HYPERLINK"));
  });
  it("escapes truss marks in the SVG", () => {
    const s = sample(), analysis = s.analysis as Record<string, unknown>;
    const changed = { ...s, analysis: { ...analysis, mark: "<truss & test>" } };
    const preliminary = runWoodTrussFabrication({ ...changed, verification: undefined });
    const digest = String(preliminary.values.find((v) => v.key === "fabrication_basis")?.value);
    const files = woodTrussFabricationCsv({ ...changed, verification: { ...s.verification!, basis_digest: digest } });
    expect(files).toHaveProperty("drawingSvg", expect.stringContaining("&lt;truss &amp; test&gt;"));
  });
});
