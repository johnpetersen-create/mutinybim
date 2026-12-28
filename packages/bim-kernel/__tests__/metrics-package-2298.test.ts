/**
 * @jest-environment node
 *
 * #2298: a metrics package. A metric set is data; the package computes it on
 * one revision and gives each value with its unit, source and state. A value
 * the model can't give is not_available with the reason, never filled in.
 * The same set on the same model gives the same digest; one changed value
 * changes it. Values and names here are synthetic.
 */
import { metricSetDigest, metricSetProblem, metricsPackage, metricsPackageDifferences, metricsPackageIntact, metricValues, type MetricSet, type ModelState } from "../src";
import { exportTo, METRICS_JSON_TARGET } from "../src/formats";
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
});
