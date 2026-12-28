/**
 * The counts block in the repository README, between `<!-- counts:start -->`
 * and `<!-- counts:end -->`. `npm run docs` fills it from the code, so a
 * number written there cannot go stale: `npm run docs:check` (and
 * `docs-current.test.ts`) fail when it no longer matches.
 *
 * A large count is rounded down to its leading digit ("600+" for 672), so the
 * line changes only when a count passes the next step, not with every pull
 * request that adds an example or a function. Two open pull requests then
 * rarely touch it, and when they do they write the same text. Counts under 20
 * are exact.
 *
 * Budgets, such as the 250,000-element performance budget, are not counts and
 * stay in the README prose as written.
 */

export const COUNTS_START = "<!-- counts:start -->";
export const COUNTS_END = "<!-- counts:end -->";

/** One row of the block: what is counted, how many, and the page that lists them. */
export interface ReadmeCount {
  readonly what: string;
  readonly count: number;
  readonly link: string;
}

/**
 * A count as the README states it: exact under 20, otherwise rounded down to
 * its leading digit with a "+" ("50+" for 53, "600+" for 672, "2,000+" for 2,345).
 */
export function shownCount(count: number): string {
  if (!Number.isInteger(count) || count < 0) throw new Error(`tools/docs: a README count must be a whole number, got ${count}`);
  if (count < 20) return String(count);
  const step = 10 ** (String(count).length - 1);
  return `${(Math.floor(count / step) * step).toLocaleString("en-US")}+`;
}

/** The text between the two markers: a note that it is generated, and a table. */
export function countsBlock(rows: readonly ReadmeCount[]): string {
  return [
    "<!-- Filled in by `npm run docs` from the code. Do not edit by hand. -->",
    "",
    "| In this repository | How many |",
    "| --- | --- |",
    ...rows.map((r) => `| [${r.what}](${r.link}) | ${shownCount(r.count)} |`),
  ].join("\n");
}

/**
 * The README with its counts block replaced. Throws when the markers are
 * missing, doubled or out of order, so a README edit cannot drop the block
 * without the generator saying so.
 */
export function withCounts(readme: string, block: string): string {
  const text = readme.replace(/\r\n/g, "\n");
  const start = text.indexOf(COUNTS_START);
  const end = text.indexOf(COUNTS_END);
  if (start < 0 || end < 0 || end < start || text.indexOf(COUNTS_START, start + 1) >= 0 || text.indexOf(COUNTS_END, end + 1) >= 0) {
    throw new Error(`tools/docs: README.md needs one ${COUNTS_START} line followed by one ${COUNTS_END} line.`);
  }
  return `${text.slice(0, start + COUNTS_START.length)}\n${block}\n${text.slice(end)}`;
}
