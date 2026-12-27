// Coverage queries only inspect bytes that the packet reader has already hashed.
const attached = new WeakMap();
export function attachCoverageInputs(check, inputs) {
  attached.set(check, new Map(inputs.map(({ path, contents }) => [path, contents.toString("utf8")])));
}
const contentsOf = (entry, path) => attached.get(entry)?.get(path);
const hashOf = (entry, path) => entry.artifacts.find((artifact) => artifact.path === path)?.sha256;
const json = (text) => {
  try { return JSON.parse(text); } catch { return undefined; }
};
const isCount = (value) => Number.isSafeInteger(value) && value > 0;
const sameHash = (a, b) => !!a && a === b;

function alloyReceipt(entry) {
  const receiptPath = entry.artifacts.find(({ path }) => path.endsWith("/receipt.json"))?.path;
  return json(contentsOf(entry, receiptPath))?.commands?.[entry.id];
}

function alloyCoverage(assertion, witness) {
  const positive = alloyReceipt(witness);
  const negative = alloyReceipt(assertion);
  return witness.method === "model-checked" && witness.role === "reachability" &&
    witness.packetSha256 === assertion.packetSha256 &&
    sameHash(assertion.artifacts.find(({ path }) => path.endsWith(".als"))?.sha256,
      witness.artifacts.find(({ path }) => path.endsWith(".als"))?.sha256) &&
    positive?.name === witness.id && positive.type === "run" &&
    Array.isArray(positive.solution) && positive.solution.some(({ instances } = {}) => instances?.length > 0) &&
    negative?.name === assertion.id && negative.type === "check" && !negative.solution?.length &&
    isCount(positive.overall) && positive.overall === negative.overall && positive.bitwidth === negative.bitwidth &&
    JSON.stringify(positive.scopes) === JSON.stringify(negative.scopes);
}

function tlcCoverage(assertion, witness, rule) {
  const log = contentsOf(witness, rule.path);
  const configuration = (entry, model) => contentsOf(entry, model.replace(/\.tla$/u, ".cfg"))?.split(/\r?\n/u);
  const invariant = (line) => line.startsWith("INVARIANTS ");
  const checked = configuration(assertion, rule.models[0]);
  const explored = configuration(witness, rule.models[1]);
  return sameHash(hashOf(assertion, rule.models[0]), hashOf(witness, rule.models[1])) &&
    !!checked?.some(invariant) && !!explored?.includes("CONSTANT Mutant = \"none\"") &&
    explored.includes("INVARIANTS " + rule.predicate) &&
    JSON.stringify(checked.filter((line) => !invariant(line))) === JSON.stringify(explored.filter((line) => !invariant(line))) &&
    !!log?.split(/\r?\n/u).includes("Error: Invariant " + rule.predicate + " is violated.") &&
    /^State [2-9][0-9]*: /mu.test(log);
}

function tapCoverage(output, test) {
  if (!output) return false;
  const lines = output.split(/\r?\n/u);
  return lines.includes("# fail 0") && lines.includes("# skipped 0") && lines.includes("# cancelled 0") &&
    lines.some((line) => /^# pass [1-9][0-9]*$/u.test(line)) &&
    lines.some((line) => line.replace(/^ok [1-9][0-9]* - /u, "") === test && line.startsWith("ok "));
}

function covers(assertion, witness, rule) {
  if (!witness || witness.outcome !== "pass" || witness.sourceRevision !== assertion.sourceRevision) return false;
  if (rule.kind === "alloy") return alloyCoverage(assertion, witness);
  if (witness.role !== "assertion") return false;
  if (rule.kind === "tlc") return tlcCoverage(assertion, witness, rule);
  const text = contentsOf(witness, rule.path);
  if (rule.kind === "tap") return tapCoverage(text, rule.test);
  if (rule.kind === "replay") {
    const replay = json(text?.split(/\r?\n/u)[0]);
    const steps = json(contentsOf(witness, rule.trace));
    return isCount(replay?.steps) && isCount(replay?.finalRevision) &&
      Array.isArray(steps) && steps.length === replay.steps && steps[0]?.[0] === "init" && steps.at(-1)?.[0] === "reply";
  }
  const output = json(text);
  if (rule.kind === "geometry-comparison") return output?.mode === "primitives" &&
    output.sourceRevision === assertion.sourceRevision && isCount(output.assertions) && output.checks?.length === output.assertions;
  if (rule.kind === "ids") return output?.format === "mutiny-formal-ids/1" && output.pass === true &&
    Array.isArray(output.checks) && output.checks.some((check) =>
      check.id === "wall-external" && isCount(check.applicable) && check.pass === true &&
      check.results?.some((result) => result.outcome === "pass" && result.value === false));
  if (rule.kind === "fidelity") return output?.format === "mutiny-formal-ifc-fidelity/1" &&
    output.pass === true && Array.isArray(output.verified) &&
    output.verified.some(({ actual } = {}) => actual?.label === "Host wall") &&
    output.verified.some(({ actual } = {}) => actual?.label === "Bottom elevation");
  if (rule.kind === "shacl") {
    const noFillers = json(contentsOf(witness, rule.negative));
    return output?.format === "mutiny-formal-shacl/1" && output.pass === true && isCount(output.triples) &&
      output.shapesSha256 && output.shapesSha256 === noFillers?.shapesSha256 && noFillers.pass === false &&
      output.graphSha256 !== noFillers.graphSha256 && noFillers.violations?.some(({ shape, constraint } = {}) =>
        shape === "urn:mutinybim:formal:ifc:DeliveryFillers" && constraint === "http://www.w3.org/ns/shacl#MinCountConstraintComponent");
  }
  return false;
}

export function claimCoverage(claim, byCheck) {
  return claim.assertions.map(({ id, witnesses }) => {
    const assertion = byCheck.get(claim.number + ":" + id);
    if (!assertion || assertion.role !== "assertion" || assertion.method !== claim.method || assertion.outcome !== "pass") {
      return { assertion: id, status: "missing-passing-assertion", missing: [] };
    }
    const missing = witnesses.filter((rule) => {
      const positive = rule.check ? byCheck.get(rule.check) : assertion;
      try { return !covers(assertion, positive, rule); } catch { return true; }
    }).map((rule) => ({ kind: rule.kind, check: rule.check ?? claim.number + ":" + id, ...(rule.path ? { path: rule.path } : {}) }));
    return { assertion: id, status: missing.length ? "missing-positive-witness" : "covered", missing };
  });
}
