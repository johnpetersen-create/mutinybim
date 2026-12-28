import { RUNNER_CONTRACT } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";

/**
 * No time limit on the check after a save, for a test of what that check finds: with the live limits
 * (`landedCheckLimits` in host.ts) a slow machine leaves the clash check out and says so in `findings.note`.
 */
export const UNTIMED_LANDED_CHECK = { findingsMs: Infinity, clashStepMs: Infinity } as const;

/**
 * One local script runner for a test file that runs many scripts, disposed
 * after the file. The runner is bundled once (about a second each time);
 * every script still runs in its own fresh capped process, as on a local
 * tool server. Pass it as `runner` to `runExample` or `runScriptThroughCoreTools`.
 */
export function withSuiteRunner(repoRoot: string): LocalScriptRunner {
  const runner = new LocalScriptRunner({ repoRoot, limits: RUNNER_CONTRACT });
  afterAll(() => runner.dispose());
  return runner;
}
