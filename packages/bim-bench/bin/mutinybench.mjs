#!/usr/bin/env node
// mutinybench: run MutinyBench against your own agent (run `mutinybench --help`).
// The same CLI as `npm run mutinybench -- ...` from a MutinyBIM checkout.
// It runs your agent command and MutinyBIM scripts as local processes with your
// own permissions: run only agents and request sets you trust.
import "tsx";

const cli = await import(new URL("../src/cli.ts", import.meta.url).href);
const main = cli.main ?? cli.default?.main;
main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exit(1);
  },
);
