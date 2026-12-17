import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc } from "@permitzip/bim-ifc";

/** Issue actual IFC bytes from a native model, without virtual IDS rules or client data. */
export function issueSyntheticIfc(names: readonly string[]) {
  installFirstPartyAddOns();
  let model: ModelState = { modelId: "ids-synthetic-sample", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const edit = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  edit({
    type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: Math.max(6000, 1200 * (names.length + 2)), y: 0 } },
  });
  names.forEach((mark, i) => edit({
    type: "create_hosted", elementId: `door-${i}`, kind: "opening", openingType: "door", mark,
    hostId: "w1", s: 1200 * (i + 1), side: 1, size: { widthMm: 900, heightMm: 2100 },
  }));
  return exportIfc({
    model, project: { id: "ids-synthetic-sample", name: "Synthetic entrance" },
    timeStamp: "2026-12-03T00:00:00Z",
  });
}
