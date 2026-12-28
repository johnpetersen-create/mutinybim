/**
 * MutinyBench moved to packages/bim-bench (the bim-bench workspace package).
 * This shim keeps `node --import tsx tools/mutinybench/cli.ts ...` working.
 * Use `npm run mutinybench -- ...` or `npx mutinybench ...` instead. It can be
 * removed once nothing calls this path.
 */
import { main } from "../../packages/bim-bench/src/cli";

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exit(1);
  },
);
