import { asElementId, executeCommand, serviceLinksByRun, type ModelState } from "../../src";

/** Leave the shared segment and its record anchors intact while removing
 * just that segment from each rack feeder's physical route. */
export function releaseBuswaySegment(model: ModelState, id: string): ModelState {
  const segment = asElementId(id);
  const feeders = serviceLinksByRun(model.elements).get(segment) ?? [];
  expect(feeders.length).toBeGreaterThan(1);
  const cleared = executeCommand(model, {
    type: "batch_edits",
    commands: feeders.map(link => ({
      type: "edit_service_link" as const,
      linkId: link.id,
      realizedBy: link.realizedBy!.filter(run => run !== segment),
    })),
  });
  if (!cleared.ok) throw new Error(cleared.error.message);
  expect(serviceLinksByRun(cleared.model.elements).has(segment)).toBe(false);
  expect(cleared.model.elements[segment]).toEqual(model.elements[segment]);
  return cleared.model;
}
