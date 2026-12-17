/**
 * `@permitzip/bim-script-runner`: runs one MutinyBIM script in a fresh
 * process with the kit's caps. Hosts that run other people's scripts put the
 * two bundled files on a sealed machine (`ContainerScriptRunner` starts one
 * sealed container per run); `LocalScriptRunner` runs them on this computer
 * for one person's own scripts.
 */
export { NEVER_FINISHED_WORDS, RUN_MESSAGE_MAX, SCRIPT_CHILD_FILE, SCRIPT_RUNNER_CAPS, SCRIPT_RUNNER_FILE, UNAWAITED_WORDS, childEnv, childNodeArgs, clampLimits, clipRunMessage, exitWords, type ChildLine, type ScriptRunnerLimits, type ScriptRunnerRequestFile } from "./protocol";
export { superviseRun, type SupervisedResult, type SuperviseOptions } from "./supervisor";
export { buildScriptRunner, type BuildScriptRunnerOptions } from "./build";
export { RUNNER_RESULT_SCHEMA, toScriptRunResult, type RunnerResultLine } from "./result";
export { LocalScriptRunner, type LocalRunnerAvailability, type LocalScriptRunnerOptions } from "./local";
export { CONTAINER_NODE, CONTAINER_PROBE_REPORT_SCHEMA, CONTAINER_PROBE_SOURCE, CONTAINER_REQUEST, CONTAINER_RUNNER_DIR, ContainerScriptRunner, DEFAULT_SCRIPT_RUNNER_IMAGE, containerArgs, containerMemoryMb, containerProbeProblem, containerStartWords, type ContainerCaps, type ContainerProbeReport, type ContainerRunnerAvailability, type ContainerScriptRunnerOptions } from "./container";
export * from "./sandbox";
export { previewPart } from "./part-preview";
