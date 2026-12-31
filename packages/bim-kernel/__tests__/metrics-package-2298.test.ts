/**
 * @jest-environment node
 *
 * #2298: a metrics package. A metric set is data; the package computes it on
 * one revision and gives each value with its unit, source and state. A value
 * the model can't give is not_available with the reason, never filled in.
 * The same set on the same model gives the same digest; one changed value
 * changes it. Values and names here are synthetic.
 */
import {
  ML_DSA_87_ALG,
  RECORD_SET_INTERIM_ALG,
  base64UrlEncode,
  contentDigestOfSync,
  generateMlDsa87Key,
  generateP384Key,
  metricSetDigest,
  metricSetProblem,
  metricsPackage,
  metricsPackageDifferences,
  metricsPackageIntact,
  metricsPackageSeries,
  metricsPackageSeriesFromPackages,
  metricsPackageSeriesIntact,
  metricsReportDigest,
  metricsReportManifest,
  metricValues,
  mlDsa87KeyId,
  recordSetManifest,
  recordSetPlan,
  signMetricsReport,
  signMetricsReportInterim,
  signRecordSet,
  verifyRecordSet,
  verifySignedMetricsPackage,
  writeSignatureEnvelope,
  type AuthorRef,
  type MetricSet,
  type ModelState,
} from "../src";
import { createHmac } from "node:crypto";
import { exportTo, METRICS_JSON_TARGET, METRICS_SERIES_JSON_TARGET } from "../src/formats";
import { withMlDsa } from "./ml-dsa-runtime";
import { ANALYSIS, base, byId, commit, madeBy, SET, SUBJECT, watchPrivateQuestion } from "./metrics-package-fixture";

describe("#2298 metrics package", () => {
  let m: ModelState;
  beforeAll(() => {
    m = base();
  });

  it("computes each metric with its unit and source, in the set's order", () => {
    const pkg = metricsPackage(m, SET);
    expect(pkg.values.map((v) => v.id)).toEqual(["space_area", "walls", "open_questions", "questions", "eui"]);
    expect(byId(pkg.values, "space_area")).toMatchObject({ state: "computed", value: 96, unit: "m2", label: "Space floor area", source: "takeoff qto.area of space (5 elements)" });
    expect(byId(pkg.values, "walls")).toMatchObject({ state: "computed", value: 7, unit: "ea", label: "walls" });
    expect(byId(pkg.values, "open_questions")).toMatchObject({ state: "computed", value: 2, source: "questions with status open" });
    expect(byId(pkg.values, "questions")).toMatchObject({ state: "computed", value: 2, source: "every question" });
    expect(byId(pkg.values, "eui")).toMatchObject({ state: "computed", value: 142.5, unit: "kWh/m2" });
    expect(byId(pkg.values, "eui").source).toContain("TestSim 1.0");
    expect(pkg).toMatchObject({ format: "mutinybim.metrics-package", version: 1, modelId: "metrics-2298", revision: m.revision, set: { id: "ipd-test", label: "IPD test metrics", metrics: 5 } });
    expect(pkg.digest).toMatch(/^sha512:[0-9a-f]{128}$/);
    expect(pkg.valuesDigest).toMatch(/^sha512:[0-9a-f]{128}$/);
    expect(pkg.set.digest).toBe(metricSetDigest(SET));
    expect(metricsPackageIntact(pkg)).toBe(true);
  });

  it("gives the same digests for the same set on the same model, wherever the options sit in each metric", () => {
    const a = metricsPackage(m, SET);
    const reordered: MetricSet = { metrics: SET.metrics.map((x) => Object.fromEntries(Object.entries(x).reverse()) as never), id: SET.id, label: SET.label };
    const b = metricsPackage({ ...m, elements: { ...m.elements } }, reordered);
    expect(b.set.digest).toBe(a.set.digest);
    expect(b.digest).toBe(a.digest);
    expect(metricsPackageDifferences(a, b)).toEqual([]);
  });

  it("changes the digest when one value changes, names the value, and keeps valuesDigest for another revision with the same values", () => {
    const a = metricsPackage(m, SET);
    const answered = commit(m, { type: "answer_question", questionId: "q-1", answer: "Yes, an office." });
    const b = metricsPackage(answered, SET);
    expect(byId(b.values, "open_questions")).toMatchObject({ value: 1 });
    expect(b.digest).not.toBe(a.digest);
    expect(b.valuesDigest).not.toBe(a.valuesDigest);
    expect(metricsPackageDifferences(a, b)).toEqual(["open_questions"]);
    // A revision that changes nothing a metric reads: the values digest stays, the package digest moves with the revision.
    const noted = commit(m, { type: "set_element_values", elementIds: ["W-12"], values: { note: "checked" } });
    const c = metricsPackage(noted, SET);
    expect(c.revision).not.toBe(a.revision);
    expect(c.valuesDigest).toBe(a.valuesDigest);
    expect(c.digest).not.toBe(a.digest);
    // A package edited after it was made no longer matches its digests.
    const forged = { ...a, values: a.values.map((v) => (v.id === "walls" && v.state === "computed" ? { ...v, value: 8 } : v)) };
    expect(metricsPackageIntact(forged)).toBe(false);
    // Different sets can't be compared value by value.
    expect(metricsPackageDifferences(a, metricsPackage(m, { ...SET, id: "other" }))).toBeNull();
  });

  it("says why a saved analysis value is not available: none saved, out of date, no such value, a null value, several matches, a deleted or absent subject", () => {
    const eui = (over: Partial<MetricSet["metrics"][number]>, model = m) =>
      byId(metricValues(model, { id: "s", metrics: [{ id: "v", read: "analysis.value", subject: SUBJECT, analysis: ANALYSIS, quantity: "site_eui", ...over }] }), "v");
    expect(eui({ analysis: "test.other" })).toMatchObject({ state: "not_available", reason: `No test.other result is saved for ${SUBJECT}.` });
    expect(eui({ quantity: "peak_load" })).toMatchObject({ state: "not_available", reason: `The saved ${ANALYSIS} result has no peak_load value.` });
    expect(eui({ quantity: "source_eui" })).toMatchObject({ state: "not_available", reason: "The saved result gives no source_eui: No source factors were given." });
    expect(eui({ quantity: "zone_load" })).toMatchObject({ state: "not_available", reason: "2 zone_load values match; name key and mode to pick one." });
    expect(eui({ quantity: "zone_load", key: "south" })).toMatchObject({ state: "computed", value: 12, unit: "kW" });
    expect(eui({ subject: "nowhere" })).toMatchObject({ state: "not_available", reason: "nowhere is not in the model." });
    const changed = commit(m, { type: "set_element_values", elementIds: [SUBJECT], values: { note: "changed" } });
    expect(eui({}, changed)).toMatchObject({ state: "not_available", reason: `The saved ${ANALYSIS} result is out of date: what it read has changed since it ran.` });
    const last = madeBy.get(changed)!;
    expect(eui({}, commit(changed, { type: "undo", revision: last.revision }, [last]))).toMatchObject({ state: "computed", value: 142.5 });
    const deleted = commit(m, { type: "delete_elements", ids: [SUBJECT], policy: "disconnect" });
    expect(eui({}, deleted)).toMatchObject({ state: "not_available", reason: `${SUBJECT} is not in the model.` });
  });

  it("never fills a gap in a total: elements that give no such measure are named; no elements at all is not a zero", () => {
    const [netArea] = metricValues(m, { id: "s", metrics: [{ id: "a", read: "quantity.total", kinds: ["wall", "space"], measure: "qto.area_net" }] });
    expect(netArea).toMatchObject({ state: "not_available" });
    expect(netArea?.state === "not_available" && netArea.reason).toMatch(/^5 of 12 elements give no qto\.area_net: S100, S101, S102, S103, S104\. The total would be short\.$/);
    const [slabs] = metricValues(m, { id: "s", metrics: [{ id: "a", read: "quantity.total", kinds: ["slab"], measure: "qto.area" }] });
    expect(slabs).toMatchObject({ state: "not_available", reason: "The model has no slab to measure." });
    // A count of none is a count, and its source says none was found.
    const [beams] = metricValues(m, { id: "s", metrics: [{ id: "b", read: "elements.count", kinds: ["beam"] }] });
    expect(beams).toMatchObject({ state: "computed", value: 0, source: "no live element of kind beam in the model" });
    // A missing add-on or typo cannot produce a plausible zero or a partial total.
    const unavailable = metricValues(m, { id: "s", metrics: [
      { id: "bad", read: "elements.count", kinds: ["wal"] },
      { id: "mixed", read: "quantity.total", kinds: ["wall", "example.hidden"], measure: "qto.area_net" },
    ] });
    expect(unavailable.map((v) => v.state)).toEqual(["not_available", "not_available"]);
    // A deleted element is not counted or measured.
    const fewer = commit(m, { type: "delete_elements", ids: ["S104"], policy: "disconnect" });
    expect(byId(metricValues(fewer, SET), "space_area")).toMatchObject({ state: "computed", value: 80 });
  });

  it("refuses a set it can't compute: unknown reads, options and statuses, empty lists, duplicate ids, unknown measures", () => {
    const one = (metric: Record<string, unknown>) => metricSetProblem({ id: "s", metrics: [metric] });
    expect(metricSetProblem({ id: "s", metrics: [] })).toBe("The metric set names at least one metric");
    expect(metricSetProblem({ id: "s" })).toBe("The metric set names at least one metric");
    expect(metricSetProblem({ id: "s", metrics: [{ id: "a", read: "elements.count", kinds: ["wall"] }], version: 2 })).toBe("The metric set takes id, label and metrics, not \"version\"");
    expect(metricSetProblem({ id: "1st", metrics: [{ id: "a", read: "elements.count", kinds: ["wall"] }] })).toMatch(/^The metric set's id starts with a letter/);
    expect(one({ id: "a", read: "cost.total" })).toBe('metric "a": read "cost.total" isn\'t known; use "quantity.total", "elements.count", "questions.count", "analysis.value"');
    expect(one({ id: "a", read: "elements.count", kinds: ["wall"], measure: "qto.area" })).toBe('metric "a": "measure" isn\'t an option of elements.count; it takes "kinds"');
    expect(one({ id: "a", read: "elements.count", kinds: [] })).toMatch(/^metric "a": kinds is a list of 1 to 20 element kinds/);
    expect(one({ id: "a", read: "elements.count", kinds: new Array(1) })).toMatch(/kinds is a list/);
    expect(one({ id: "a", read: "questions.count", statuses: new Array(1) })).toMatch(/missing entry/);
    expect(one({ id: "a", read: "elements.count", kinds: ["Wall"] })).toMatch(/^metric "a": kinds is a list/);
    expect(one({ id: "a", read: "elements.count", kinds: ["wall", "wall"] })).toBe('metric "a": a kind is listed twice');
    expect(one({ id: "a", read: "quantity.total", kinds: ["wall"], measure: "qto.areas" })).toMatch(/^metric "a": measure "qto.areas" isn't a takeoff measure/);
    expect(one({ id: "a", read: "questions.count", statuses: [] })).toBe('metric "a": statuses lists at least one status; leave it out to count every question');
    expect(one({ id: "a", read: "questions.count", statuses: ["closed"] })).toMatch(/^metric "a": "closed" isn't a question status/);
    expect(one({ id: "a", read: "analysis.value", analysis: ANALYSIS, quantity: "site_eui" })).toBe('metric "a": subject is the id of the element the saved result is about');
    expect(metricSetProblem({ id: "s", metrics: [{ id: "a", read: "elements.count", kinds: ["wall"] }, { id: "a", read: "questions.count" }] })).toBe('metric "a" is listed twice');
    expect(metricSetProblem(SET)).toBeNull();
    expect(() => metricsPackage(m, { id: "s", metrics: [] })).toThrow("The metric set names at least one metric.");
  });

  it("keeps analysis freshness across export redaction without exposing a private note", () => {
    const watched = watchPrivateQuestion(m);
    const check = (model: ModelState, state: string) => {
      const expected = metricsPackage(model, SET);
      expect(byId(expected.values, "eui").state).toBe(state);
      const file = exportTo("metrics-json", { model, project: { id: "p", name: "Test" }, timeStamp: "2026-12-27T00:00:00.000Z", scope: { kind: "model" }, options: { metrics: SET } });
      const json = new TextDecoder().decode(file.bytes);
      expect(json).not.toContain("private test note");
      expect(JSON.parse(json)).toEqual(expected);
    };
    check(watched, "computed");
    check(commit(watched, { type: "answer_question", questionId: "q-1", answer: "Yes." }), "not_available");
  });

  it("writes the package as a JSON file through the metrics-json export target, the same package the read gives", () => {
    const out = exportTo("metrics-json", { model: m, project: { id: "p", name: "Test" }, timeStamp: "2026-12-27T00:00:00Z", scope: { kind: "model" }, options: { metrics: SET } });
    const text = new TextDecoder().decode(out.bytes);
    expect(JSON.parse(text)).toEqual(metricsPackage(m, SET));
    expect(out.row).toMatchObject({ target: "metrics-json", revision: m.revision, fileName: `ipd-test-r${m.revision}-metrics.json`, counts: { metrics: 5, computed: 5, not_available: 0 } });
    expect(METRICS_JSON_TARGET.scopes).toEqual(["model"]);
    const missing = exportTo("metrics-json", { model: m, project: { id: "p", name: "Test" }, timeStamp: "2026-12-27T00:00:00Z", scope: { kind: "model" }, options: { metrics: { id: "s", metrics: [{ id: "x", read: "analysis.value", subject: "nowhere", analysis: ANALYSIS, quantity: "q" }] } } });
    expect(missing.row.warnings).toEqual(["x: nowhere is not in the model."]);
    expect(() => exportTo("metrics-json", { model: m, project: { id: "p", name: "Test" }, timeStamp: "2026-12-27T00:00:00Z", scope: { kind: "model" } })).toThrow(/needs its metric set/);
    expect(() => exportTo("metrics-json", { model: m, project: { id: "p", name: "Test" }, timeStamp: "2026-12-27T00:00:00Z", scope: { kind: "model" }, options: { metrics: { id: "s", metrics: [] } } })).toThrow("The metric set names at least one metric. Nothing was written.");
  });

  it("computes an ordered milestone series with consecutive deltas, never filling gaps, and detects tampering", () => {
    const rev1 = m;
    const rev2 = commit(rev1, { type: "answer_question", questionId: "q-1", answer: "Confirmed." });
    const rev3 = commit(rev2, { type: "delete_elements", ids: ["S104"], policy: "disconnect" });
    // Metric set including one unavailable metric (slabs -> no slab in fixture) and one that becomes stale after rev2.
    const setWithGap: MetricSet = {
      id: "ipd-series",
      label: "IPD milestone series",
      metrics: [
        ...SET.metrics,
        { id: "slab_area", read: "quantity.total", label: "Slab area", kinds: ["slab"], measure: "qto.area" },
      ],
    };
    const series = metricsPackageSeries(
      [
        { label: "SD", versionId: "v-sd", revision: rev1.revision, model: rev1 },
        { label: "DD", versionId: "v-dd", revision: rev2.revision, model: rev2 },
        { label: "CD", versionId: "v-cd", revision: rev3.revision, model: rev3 },
      ],
      setWithGap,
    );
    expect(series).toMatchObject({
      format: "mutinybim.metrics-package-series",
      version: 1,
      modelId: rev1.modelId,
      set: { id: "ipd-series", label: "IPD milestone series", metrics: 6 },
    });
    expect(series.digest).toMatch(/^sha512:[0-9a-f]{128}$/);
    expect(series.milestones.map((x) => [x.label, x.versionId, x.revision])).toEqual([
      ["SD", "v-sd", rev1.revision],
      ["DD", "v-dd", rev2.revision],
      ["CD", "v-cd", rev3.revision],
    ]);
    expect(series.steps).toHaveLength(2);
    // Step 0: SD -> DD: open_questions drops 2 -> 1 (-1, -50%)
    const qDelta = series.steps[0]!.deltas.find((d) => d.id === "open_questions");
    expect(qDelta).toMatchObject({ state: "computed", from: 2, to: 1, delta: -1, percentChange: -50, unit: "ea" });
    // Step 1: DD -> CD: space_area drops 96 -> 80 (-16)
    const areaDelta = series.steps[1]!.deltas.find((d) => d.id === "space_area");
    expect(areaDelta).toMatchObject({ state: "computed", from: 96, to: 80, delta: -16, unit: "m2" });
    expect(areaDelta?.state === "computed" && areaDelta.percentChange).toBeCloseTo(-16.666667, 5);
    // Unavailable metric stays not_available — NEVER zero-filled!
    const slabDelta = series.steps[0]!.deltas.find((d) => d.id === "slab_area");
    expect(slabDelta).toMatchObject({ state: "not_available" });
    expect(slabDelta?.state === "not_available" && slabDelta.reason).toContain("Unavailable at both");
    expect(metricsPackageSeriesIntact(series)).toBe(true);

    // Zero baseline gives null percentChange (no Infinity/NaN).
    const zeroBase = metricsPackageSeries(
      [
        { label: "M1", revision: rev1.revision, model: rev1 },
        { label: "M2", revision: rev2.revision, model: rev2 },
      ],
      { id: "beams", metrics: [{ id: "beams", read: "elements.count", kinds: ["beam"] }] },
    );
    expect(zeroBase.steps[0]!.deltas[0]).toMatchObject({ state: "computed", from: 0, to: 0, delta: 0, percentChange: null, unit: "ea" });

    // Any 1-byte mutation to a milestone value or step delta fails metricsPackageSeriesIntact.
    const forgedValue = {
      ...series,
      milestones: series.milestones.map((ms, idx) =>
        idx === 0
          ? { ...ms, package: { ...ms.package, values: ms.package.values.map((v) => (v.id === "walls" && v.state === "computed" ? { ...v, value: 99 } : v)) } }
          : ms,
      ),
    };
    expect(metricsPackageSeriesIntact(forgedValue)).toBe(false);
    const forgedDelta = {
      ...series,
      steps: series.steps.map((st, idx) =>
        idx === 0
          ? { ...st, deltas: st.deltas.map((d) => (d.id === "open_questions" && d.state === "computed" ? { ...d, delta: 0 } : d)) }
          : st,
      ),
    };
    expect(metricsPackageSeriesIntact(forgedDelta)).toBe(false);

    // metrics-series-json export writes the verified series and refuses tampered or cross-model series.
    const out = exportTo("metrics-series-json", {
      model: rev3,
      project: { id: "p", name: "Test" },
      timeStamp: "2026-12-30T00:00:00Z",
      scope: { kind: "model" },
      options: { series },
    });
    expect(METRICS_SERIES_JSON_TARGET.scopes).toEqual(["model"]);
    expect(JSON.parse(new TextDecoder().decode(out.bytes))).toEqual(series);
    expect(out.row).toMatchObject({ target: "metrics-series-json", counts: { milestones: 3, steps: 2, metrics: 6 } });
    expect(() => exportTo("metrics-series-json", { model: rev3, project: { id: "p", name: "Test" }, timeStamp: "2026-12-30T00:00:00Z", scope: { kind: "model" }, options: { series: forgedValue } })).toThrow(/integrity/);
    expect(() => exportTo("metrics-series-json", { model: { ...rev3, modelId: "other-model" }, project: { id: "p", name: "Test" }, timeStamp: "2026-12-30T00:00:00Z", scope: { kind: "model" }, options: { series } })).toThrow(/belongs to model/);
  });

  it("refuses empty, duplicate, out-of-order, or mismatched milestone series cleanly", () => {
    const rev1 = m;
    const rev2 = commit(rev1, { type: "answer_question", questionId: "q-1", answer: "Yes." });
    expect(() => metricsPackageSeries([], SET)).toThrow(/at least one milestone/);
    expect(() => metricsPackageSeries([
      { label: "SD", revision: rev1.revision, model: rev1 },
      { label: "SD", revision: rev2.revision, model: rev2 },
    ], SET)).toThrow(/listed twice/);
    expect(() => metricsPackageSeries([
      { label: "SD", versionId: "v1", revision: rev1.revision, model: rev1 },
      { label: "DD", versionId: "v1", revision: rev2.revision, model: rev2 },
    ], SET)).toThrow(/Saved version "v1" is listed twice/);
    expect(() => metricsPackageSeries([
      { label: "DD", revision: rev2.revision, model: rev2 },
      { label: "SD", revision: rev1.revision, model: rev1 },
    ], SET)).toThrow(/revision order/);
    expect(() => metricsPackageSeries([
      { label: "SD", revision: rev1.revision, model: rev1 },
      { label: "DD", revision: rev2.revision, model: { ...rev2, modelId: "other-model" } },
    ], SET)).toThrow(/same model/);
    expect(() => metricsPackageSeries([
      { label: "SD", revision: rev1.revision + 5, model: rev1 },
    ], SET)).toThrow(/does not match snapshot model revision/);
    const pkg1 = metricsPackage(rev1, SET);
    const pkgOtherSet = metricsPackage(rev2, { ...SET, id: "different-set" });
    expect(() => metricsPackageSeriesFromPackages([
      { label: "SD", package: pkg1 },
      { label: "DD", package: pkgOtherSet },
    ])).toThrow(/same metric set/);
  });

  withMlDsa("signs a metrics package and milestone series via the #2294 ML-DSA-87 flow and fails closed on 1-byte mutations or agent signers", async () => {
    const person: AuthorRef = { provider: "record-key", subject: "pe-1", kind: "person", displayName: "R. Engineer" };
    const agent: AuthorRef = { provider: "record-key", subject: "agent-1", kind: "agent", onBehalfOf: person } as AuthorRef;
    const key = await generateMlDsa87Key();
    const trusted = { subject: "pe-1", displayName: "R. Engineer", keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) };

    const rev1 = m;
    const rev2 = commit(rev1, { type: "answer_question", questionId: "q-1", answer: "Closed." });
    const pkg = metricsPackage(rev1, SET);
    const series = metricsPackageSeries(
      [
        { label: "Issue 1", versionId: "v-1", revision: rev1.revision, model: rev1 },
        { label: "Issue 2", versionId: "v-2", revision: rev2.revision, model: rev2 },
      ],
      SET,
    );

    // 1. Standalone formal signed metrics package (ML-DSA-87)
    const pkgManifest = metricsReportManifest(pkg, {
      name: "Milestone 1 Metrics Report",
      source: { version: "Issue 1" },
      issuedAt: "2026-12-30T10:00:00Z",
    });
    expect(metricsReportDigest(pkgManifest)).toMatch(/^sha512:[0-9a-f]{128}$/);
    const pkgSig = writeSignatureEnvelope(await signMetricsReport(pkgManifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey, signedAt: "2026-12-30T10:00:00Z" }));
    const okPkg = await verifySignedMetricsPackage(pkg, pkgManifest, pkgSig, { trustedKeys: [trusted] });
    expect(okPkg).toMatchObject({
      status: "signed",
      alg: ML_DSA_87_ALG,
      signingMode: ML_DSA_87_ALG,
      signer: { subject: "pe-1", displayName: "R. Engineer" },
      reportDigest: pkg.digest,
      payloadIntact: true,
      payloadMatchesManifest: true,
      reasons: [],
    });

    // Any 1-byte mutation to a metric value, revision, or digest fails closed.
    const mutatedVal = { ...pkg, values: pkg.values.map((v) => (v.id === "walls" && v.state === "computed" ? { ...v, value: v.value + 1 } : v)) };
    expect((await verifySignedMetricsPackage(mutatedVal, pkgManifest, pkgSig, { trustedKeys: [trusted] })).status).toBe("broken");
    const mutatedRev = { ...pkgManifest, revision: pkgManifest.revision + 1 };
    expect((await verifySignedMetricsPackage(pkg, mutatedRev, pkgSig, { trustedKeys: [trusted] })).status).toBe("broken");
    const mutatedDigest = { ...pkgManifest, reportDigest: `sha512:${"0".repeat(128)}` };
    expect((await verifySignedMetricsPackage(pkg, mutatedDigest, pkgSig, { trustedKeys: [trusted] })).status).toBe("broken");

    // 2. Standalone formal signed milestone series (interim P-384 + host ML-DSA-87 counter-signature)
    const p384 = await generateP384Key();
    const trustedInterim = { subject: "pe-1", displayName: "R. Engineer", keyId: p384.keyId, publicKey: base64UrlEncode(p384.publicKey) };
    const seriesManifest = metricsReportManifest(series, {
      name: "SD-to-DD Metrics Series Report",
      source: { version: "Issue 2" },
      issuedAt: "2026-12-30T11:00:00Z",
    });
    const seriesSig = writeSignatureEnvelope(await signMetricsReportInterim(seriesManifest, {
      signer: person,
      interimPrivateKey: p384.privateKey,
      interimPublicKey: p384.publicKey,
      counterSigner: person,
      counterPrivateKey: key.privateKey,
      counterPublicKey: key.publicKey,
      signedAt: "2026-12-30T11:00:00Z",
    }));
    const okSeries = await verifySignedMetricsPackage(series, seriesManifest, seriesSig, {
      trustedKeys: [trusted],
      trustedInterimKeys: [trustedInterim],
    });
    expect(okSeries).toMatchObject({
      status: "signed",
      alg: RECORD_SET_INTERIM_ALG,
      signingMode: RECORD_SET_INTERIM_ALG,
      reportDigest: series.digest,
      payloadIntact: true,
      payloadMatchesManifest: true,
    });
    const mutatedSeries = { ...series, milestones: series.milestones.map((ms, i) => (i === 1 ? { ...ms, label: "Issue 2X" } : ms)) };
    expect((await verifySignedMetricsPackage(mutatedSeries, seriesManifest, seriesSig, { trustedKeys: [trusted], trustedInterimKeys: [trustedInterim] })).status).toBe("broken");

    // 3. Human-only enforcement: agents can never sign a metrics report.
    await expect(signMetricsReport(pkgManifest, { signer: agent, privateKey: key.privateKey, publicKey: key.publicKey })).rejects.toThrow(/Only people sign a metrics report/);
    await expect(signMetricsReport(pkgManifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey, alg: "es256" })).rejects.toThrow(/ml-dsa-87/);

    // 4. Attaching a metrics package into a #2294 RecordSetManifest binds it under the exact same ML-DSA-87 signature.
    const withSheet = commit(rev1, { type: "create_sheet", sheetId: "sh-1", number: "G-997", name: "METRICS PACKAGE" });
    const pkgOnSheetRev = metricsPackage(withSheet, SET);
    const plan = recordSetPlan(withSheet, { from: "as_built", sheets: ["G-997"] });
    const pdfDigests = { "sh-1": contentDigestOfSync(new TextEncoder().encode("g997.pdf"), "sha512") };
    const rsManifest = recordSetManifest(plan, {
      name: "As-Built Record Set + Metrics",
      modelId: withSheet.modelId,
      issuedAt: "2026-12-30T12:00:00Z",
      pdfDigests,
      metricsReport: pkgOnSheetRev,
    });
    const rsSig = writeSignatureEnvelope(await signRecordSet(rsManifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey }));
    const verifiedRs = await verifyRecordSet(rsManifest, pdfDigests, rsSig, { trustedKeys: [trusted], metricsPayload: pkgOnSheetRev });
    expect(verifiedRs).toMatchObject({ status: "signed", alg: ML_DSA_87_ALG, metricsReportVerified: true });
    const brokenRs = await verifyRecordSet(rsManifest, pdfDigests, rsSig, {
      trustedKeys: [trusted],
      metricsPayload: { ...pkgOnSheetRev, values: pkgOnSheetRev.values.map((v) => (v.id === "walls" && v.state === "computed" ? { ...v, value: 0 } : v)) },
    });
    expect(brokenRs).toMatchObject({ status: "broken", metricsReportVerified: false });
  });

  it("exercises the full #2294 ML-DSA-87 + interim P-384 signing, verification, tamper fail-closed, and agent refusal flow on every Node runtime", async () => {
    // Deterministic test SubtleCrypto delegating P-384 to real WebCrypto and simulating ML-DSA-87 via keyed SHA-512 MAC on runtimes < Node 24.7.
    const realSubtle = globalThis.crypto.subtle;
    const mac = (secret: Uint8Array, data: Uint8Array) => new Uint8Array(createHmac("sha512", secret).update(data).digest());
    const testSubtle = {
      async generateKey(alg: { name: string }, extractable: boolean, usages: KeyUsage[]) {
        return realSubtle.generateKey(alg as EcKeyGenParams, extractable, usages);
      },
      async exportKey(format: "spki" | "pkcs8", key: CryptoKey) {
        return realSubtle.exportKey(format, key);
      },
      async importKey(format: "spki" | "pkcs8", keyData: ArrayBuffer, alg: { name: string }, extractable: boolean, usages: KeyUsage[]) {
        if (alg.name === "ML-DSA-87") return { algorithm: { name: "ML-DSA-87" }, bytes: new Uint8Array(keyData) } as unknown as CryptoKey;
        return realSubtle.importKey(format, keyData, alg as EcKeyImportParams, extractable, usages);
      },
      async sign(alg: { name: string }, key: CryptoKey, data: ArrayBuffer) {
        if (alg.name === "ML-DSA-87") {
          const k = (key as unknown as { bytes: Uint8Array }).bytes;
          return mac(k, new Uint8Array(data)).buffer;
        }
        return realSubtle.sign(alg as EcdsaParams, key, data);
      },
      async verify(alg: { name: string }, key: CryptoKey, sig: ArrayBuffer, data: ArrayBuffer) {
        if (alg.name === "ML-DSA-87") {
          const k = (key as unknown as { bytes: Uint8Array }).bytes;
          const expected = mac(k, new Uint8Array(data));
          const got = new Uint8Array(sig);
          return expected.length === got.length && expected.every((b, i) => b === got[i]);
        }
        return realSubtle.verify(alg as EcdsaParams, key, sig, data);
      },
    } as unknown as Parameters<typeof signMetricsReport>[2];

    const person: AuthorRef = { provider: "record-key", subject: "pe-1", kind: "person", displayName: "R. Engineer" };
    const agent: AuthorRef = { provider: "record-key", subject: "agent-1", kind: "agent", onBehalfOf: person } as AuthorRef;
    const mlBytes = new Uint8Array(64).fill(7);
    const keyId = mlDsa87KeyId(mlBytes);
    const trusted = { subject: "pe-1", displayName: "R. Engineer", keyId, publicKey: base64UrlEncode(mlBytes) };

    const rev1 = m;
    const rev2 = commit(rev1, { type: "answer_question", questionId: "q-1", answer: "Closed." });
    const pkg = metricsPackage(rev1, SET);
    const series = metricsPackageSeries(
      [
        { label: "Issue 1", versionId: "v-1", revision: rev1.revision, model: rev1 },
        { label: "Issue 2", versionId: "v-2", revision: rev2.revision, model: rev2 },
      ],
      SET,
    );

    // 1. Direct ML-DSA-87 formal metrics package signing & tamper checks
    const manifest = metricsReportManifest(pkg, { name: "Milestone 1 Metrics", source: { version: "Issue 1" }, issuedAt: "2026-12-30T10:00:00Z" });
    const env = writeSignatureEnvelope(await signMetricsReport(manifest, { signer: person, privateKey: mlBytes, publicKey: mlBytes, signedAt: "2026-12-30T10:00:00Z" }, testSubtle));
    const ok = await verifySignedMetricsPackage(pkg, manifest, env, { trustedKeys: [trusted], subtle: testSubtle });
    expect(ok).toMatchObject({ status: "signed", alg: ML_DSA_87_ALG, signingMode: ML_DSA_87_ALG, signer: { subject: "pe-1" }, payloadIntact: true, payloadMatchesManifest: true, reasons: [] });
    expect((await verifySignedMetricsPackage(pkg, manifest, null, { trustedKeys: [trusted], subtle: testSubtle })).status).toBe("unsigned");
    expect((await verifySignedMetricsPackage(pkg, manifest, env, { subtle: testSubtle })).status).toBe("unverifiable");
    // 1-byte mutation to a metric value fails closed
    const badVal = { ...pkg, values: pkg.values.map((v) => (v.id === "walls" && v.state === "computed" ? { ...v, value: v.value + 0.001 } : v)) };
    expect((await verifySignedMetricsPackage(badVal, manifest, env, { trustedKeys: [trusted], subtle: testSubtle })).status).toBe("broken");
    // 1-byte mutation to revision or digest fails closed
    expect((await verifySignedMetricsPackage(pkg, { ...manifest, revision: manifest.revision + 1 }, env, { trustedKeys: [trusted], subtle: testSubtle })).status).toBe("broken");
    expect((await verifySignedMetricsPackage(pkg, { ...manifest, reportDigest: `sha512:${"f".repeat(128)}` }, env, { trustedKeys: [trusted], subtle: testSubtle })).status).toBe("broken");

    // 2. Interim real P-384 + ML-DSA-87 counter-signature over a milestone series
    const p384 = await generateP384Key();
    const trustedInterim = { subject: "pe-1", displayName: "R. Engineer", keyId: p384.keyId, publicKey: base64UrlEncode(p384.publicKey) };
    const seriesManifest = metricsReportManifest(series, { name: "Milestone Series Report", source: { version: "Issue 2" }, issuedAt: "2026-12-30T11:00:00Z" });
    const seriesEnv = writeSignatureEnvelope(await signMetricsReportInterim(seriesManifest, {
      signer: person,
      interimPrivateKey: p384.privateKey,
      interimPublicKey: p384.publicKey,
      counterSigner: person,
      counterPrivateKey: mlBytes,
      counterPublicKey: mlBytes,
      signedAt: "2026-12-30T11:00:00Z",
    }, testSubtle));
    const okSeries = await verifySignedMetricsPackage(series, seriesManifest, seriesEnv, {
      trustedKeys: [trusted],
      trustedInterimKeys: [trustedInterim],
      subtle: testSubtle,
    });
    expect(okSeries).toMatchObject({ status: "signed", alg: RECORD_SET_INTERIM_ALG, signingMode: RECORD_SET_INTERIM_ALG, payloadIntact: true, payloadMatchesManifest: true });

    // 3. Human-only enforcement & forbidden algorithm refusal
    await expect(signMetricsReport(manifest, { signer: agent, privateKey: mlBytes, publicKey: mlBytes }, testSubtle)).rejects.toThrow(/Only people sign a metrics report/);
    await expect(signMetricsReport(manifest, { signer: person, privateKey: mlBytes, publicKey: mlBytes, alg: "es256" }, testSubtle)).rejects.toThrow(/ml-dsa-87/);
    await expect(signMetricsReport(manifest, { signer: person, privateKey: mlBytes, publicKey: mlBytes, alg: "es384" }, testSubtle)).rejects.toThrow(/counter-signature/);

    // 4. Record-set bundle attachment (`recordSetManifest(..., { metricsReport })` + `verifyRecordSet`)
    const withSheet = commit(rev1, { type: "create_sheet", sheetId: "sh-1", number: "G-997", name: "METRICS PACKAGE" });
    const pkgOnSheet = metricsPackage(withSheet, SET);
    const plan = recordSetPlan(withSheet, { from: "as_built", sheets: ["G-997"] });
    const pdfDigests = { "sh-1": contentDigestOfSync(new TextEncoder().encode("g997.pdf"), "sha512") };
    const rsManifest = recordSetManifest(plan, {
      name: "As-Built Record Set + Metrics",
      modelId: withSheet.modelId,
      issuedAt: "2026-12-30T12:00:00Z",
      pdfDigests,
      metricsReport: pkgOnSheet,
    });
    const rsEnv = writeSignatureEnvelope(await signRecordSet(rsManifest, { signer: person, privateKey: mlBytes, publicKey: mlBytes }, testSubtle));
    expect(await verifyRecordSet(rsManifest, pdfDigests, rsEnv, { trustedKeys: [trusted], metricsPayload: pkgOnSheet, subtle: testSubtle })).toMatchObject({
      status: "signed",
      alg: ML_DSA_87_ALG,
      metricsReportVerified: true,
    });
    expect(await verifyRecordSet(rsManifest, pdfDigests, rsEnv, {
      trustedKeys: [trusted],
      metricsPayload: { ...pkgOnSheet, revision: pkgOnSheet.revision + 1 },
      subtle: testSubtle,
    })).toMatchObject({
      status: "broken",
      metricsReportVerified: false,
    });
  });
});
