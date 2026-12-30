/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asRevision, DEFAULT_SETTINGS, executeCommand, explainPlanVisibility, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { showcaseWallCopy, showcaseWallCopySheet, showcaseWallCopySource, WALL_COPY_VIEWS } from "../src/seed/showcase-wall-copy";
import { showcaseJoinedWallCopy, showcaseJoinedWallCopySheet, showcaseJoinedWallCopySource, JOINED_WALL_COPY_VIEWS } from "../src/seed/showcase-joined-wall-copy";
import { showcaseMountedWallCopy, showcaseMountedWallCopySheet, showcaseMountedWallCopySource, MOUNTED_WALL_COPY_VIEWS } from "../src/seed/showcase-mounted-wall-copy";

installFirstPartyAddOns();

it("keeps each wall study out of the other study's two plans despite their shared group", () => {
  let m: ModelState = { modelId: "wall-studies", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const apply = (commands: readonly Command[]) => withUpgradePolicy(() => true, () => {
    for (const command of commands) {
      const result = executeCommand(m, command);
      if (!result.ok) throw Error(result.error.message);
      m = { ...result.model, revision: asRevision(m.revision + 1) };
    }
  });
  apply([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 },
    ...showcaseWallCopySource(),
  ]);
  const single = showcaseWallCopy(m);
  apply(single.commands);
  apply(showcaseWallCopySheet(m, single.leftBehind));
  apply(showcaseJoinedWallCopySource());
  const joined = showcaseJoinedWallCopy(m);
  apply(joined.commands);
  apply(showcaseJoinedWallCopySheet(m, joined.plan));
  apply(showcaseMountedWallCopySource());
  const mounted = showcaseMountedWallCopy(m);
  expect(mounted.plan.copies[0]?.mountedParts.map(p => [p.copyId, p.hostId])).toEqual([
    ["a1173-rec-2k-1", "a1173-w-2k-north"],
    ["a1173-rec-2k-2", "a1173-w-2k-north"],
  ]);
  expect(mounted.plan.leftBehind.map(l => [l.id, l.kind])).toEqual([["a1173-rec-1k-3", "wall_mounted_part"]]);
  apply(mounted.commands);
  apply(showcaseMountedWallCopySheet(m, mounted.plan));
  const drawn = (id: string) => explainPlanVisibility(m, id)?.elements
    .filter(e => e.drawn && (e.kind === "wall" || e.kind === "opening")).map(e => e.id) ?? [];
  for (const level of ["L1", "L2"] as const) {
    const singlePlan = drawn(WALL_COPY_VIEWS[level]), joinedPlan = drawn(JOINED_WALL_COPY_VIEWS[level]), mountedPlan = drawn(MOUNTED_WALL_COPY_VIEWS[level]);
    expect(singlePlan.filter(id => !id.startsWith("a1170-"))).toEqual([]);
    expect(joinedPlan.filter(id => !id.startsWith("a1171-"))).toEqual([]);
    expect(mountedPlan.filter(id => !id.startsWith("a1173-"))).toEqual([]);
    expect(mountedPlan).toHaveLength(2);
    expect(singlePlan).toHaveLength(level === "L1" ? 4 : 3);
    expect(joinedPlan).toHaveLength(6);
  }
});
