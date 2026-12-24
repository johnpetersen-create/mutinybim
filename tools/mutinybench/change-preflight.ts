import { createHash } from "node:crypto";
import { MAY_CHANGE_FORMS, unreadableMayChange } from "./check";
import type { BenchRequest } from "./plan";

// Frozen, published probes predate the grammar. Never grandfather a new
// rule by file name or request id. Only normalize checkout line endings.
// SHA-384 of each file after CRLF -> LF.
const historicalBanks = new Set([
  "b16b9314edb77a0808dce41776b85ab12ec2e43de3e85d00bc2a0eb48db653c274bf8194e43d86cd1fa73ab963f83e8f", // pilot
  "8084f2a1b879ff7db89ef3efc334ebe814a0b0ffcec34d603fcce5b014555e919423ead36c67a494b98f7400d7f39a96", // v2
  "5ea8b7d384114653262ae8a5bee3ec67e995e37a932ab9d17aeb904c000c082ab93779add04711b03ce480a28799fd07", // v3
  "fc7309914c01b03c33ebdf00bc6a748261b47c6fc59d72cf05fdd7a14164215d1c57a93785ef91bf62a4fbf1f4b343d7", // v3 as reworded in #1551
]);

/** Call after parsing the same text. Do not copy private prompt or rule text into run logs. */
export function checkChangeRules(text: string, requests: readonly BenchRequest[], log: (message: string) => void): boolean {
  const problems = unreadableMayChange(requests);
  if (!problems.length) return true;
  const lines: number[] = [];
  text.split(/\r?\n/).forEach((line, i) => { if (line.trim()) lines.push(i + 1); });
  const byId = new Map(requests.map((r, i) => [r.id, lines[i]]));
  const historical = historicalBanks.has(createHash("sha384").update(text.replace(/\r\n/g, "\n")).digest("hex"));
  log(historical ? "Historical probes with unchecked may_change rules:" : "Cannot start. Unreadable may_change rules:");
  for (const id of new Set(problems.map((p) => p.id))) log("Line " + byId.get(id) + " (" + id + "): check may_change.");
  for (const form of MAY_CHANGE_FORMS) log("  " + form);
  log("Use mutinybench lint --requests <file> locally to inspect the rule text.");
  return historical;
}
