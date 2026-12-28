/** Limit shared by peer handshakes and script model slices. Deploy readers before advertising a longer list. */
export const MAX_PROTOCOL_FEATURES = 1000;

export {
  currentSchemaVersion,
  gatedRecordFeatures,
  registerSchemaStep,
  schemaSteps,
  schemaVersionOf,
  stepAllowed,
  storedSchemaVersion,
  unregisterSchemaSteps,
  withUpgradePolicy,
  withoutUpgrades,
  writerReads,
  type SchemaStep,
  type UpgradePolicy,
} from "./registry";
export { upgradeOnEdit } from "./upgrade";
import "./edit-hook";
