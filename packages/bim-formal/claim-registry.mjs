import { readFileSync } from "node:fs";

const methods = new Set(["model-checked", "implementation-tested", "proved", "fixture-validated"]);
const kinds = new Set(["alloy", "tlc", "replay", "geometry-comparison", "tap", "ids", "fidelity", "shacl"]);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const checkKey = /^[1-9][0-9]*:[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
export const hasText = (value) => typeof value === "string" && value.trim().length > 0 && !/[\u0000-\u001f]/u.test(value);
export const validId = (value) => typeof value === "string" && idPattern.test(value);

export function safeRelativePath(path) {
  return typeof path === "string" && path.split("/").every((component) =>
    component && component !== "." && component !== ".." && !/[\\:\u0000-\u001f]/u.test(component));
}

function requireClaim(condition, message) {
  if (!condition) throw new Error("Claim registry: " + message);
}

function validWitness(witness) {
  if (!witness || !kinds.has(witness.kind) || (witness.check !== undefined && !checkKey.test(witness.check))) return false;
  if (witness.kind === "alloy") return typeof witness.check === "string";
  if (!safeRelativePath(witness.path)) return false;
  if (witness.kind === "tlc") return validId(witness.predicate) && Array.isArray(witness.models) &&
    witness.models.length === 2 && witness.models.every(safeRelativePath);
  if (witness.kind === "replay") return safeRelativePath(witness.trace);
  if (witness.kind === "tap") return hasText(witness.test);
  if (witness.kind === "shacl") return safeRelativePath(witness.negative);
  return true;
}

export function validateRegistry(document) {
  requireClaim(document?.format === "mutinybim-claim-registry/v1", "unknown format");
  requireClaim(Array.isArray(document.claims) && document.claims.length > 0, "no claims");
  const numbers = new Set(), ids = new Set();
  for (const claim of document.claims) {
    requireClaim(Number.isSafeInteger(claim?.number) && claim.number > 0 && !numbers.has(claim.number),
      "missing or duplicate item number");
    numbers.add(claim.number);
    requireClaim(validId(claim.id) && !ids.has(claim.id), "missing or duplicate stable claim ID");
    ids.add(claim.id);
    requireClaim(hasText(claim.name) && hasText(claim.owner) && hasText(claim.scope), claim.id + " needs a name, owner and scope");
    requireClaim(methods.has(claim.method), claim.id + " has an unknown evidence method");
    requireClaim(Array.isArray(claim.boundary) && claim.boundary.length > 0 && claim.boundary.every(safeRelativePath),
      claim.id + " needs its related code paths");
    requireClaim(Array.isArray(claim.assertions) && claim.assertions.length > 0, claim.id + " has no required assertions");
    const assertions = new Set();
    for (const assertion of claim.assertions) {
      requireClaim(validId(assertion?.id) && !assertions.has(assertion.id), claim.id + " has a missing or duplicate assertion");
      assertions.add(assertion.id);
      requireClaim(Array.isArray(assertion.witnesses) && assertion.witnesses.length > 0 && assertion.witnesses.every(validWitness),
        assertion.id + " needs at least one valid positive witness");
    }
  }
  return document.claims;
}

export const claims = validateRegistry(JSON.parse(readFileSync(new URL("./claims.json", import.meta.url), "utf8")));
export const validMethod = (method) => methods.has(method);
