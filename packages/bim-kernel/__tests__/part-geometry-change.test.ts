/**
 * @jest-environment node
 *
 * Whoever waits for parts' shapes to change (the Coordination panel) hears of every source of shapes that comes or
 * goes, also one that says what it holds per model (`heldKey`) and so leaves the shared count alone.
 */
import { addImportedBodyFallback, onPartGeometryChange } from "../src/part-model/bodies";

describe("onPartGeometryChange", () => {
  it.each([
    ["one that says what it holds", { body: () => null, heldKey: () => 1 }],
    ["one that doesn't", { body: () => null }],
  ])("is told when a source of shapes, %s, is added and when it is taken away", (_, source) => {
    let heard = 0;
    const stop = onPartGeometryChange(() => heard++);
    const release = addImportedBodyFallback(source);
    expect(heard).toBe(1);
    release();
    expect(heard).toBe(2);
    stop();
  });
});
