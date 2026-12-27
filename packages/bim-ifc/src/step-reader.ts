// The offline verifier reads issued STEP bytes. Loading the model importer,
// exporter and kernel in its bounded worker would spend its budget on startup.
export { isIfcGuid } from "./guid";
export { readStep, type ReadEntity, type StepFile, type StepToken } from "./read";
