/** @jest-environment ./tools/jest/part-environment.cjs */
// One part of assistant-scripts.test.ts, so CI can run it on several workers. Add tests there, not here: see tools/jest/parts.cjs.
import "./assistant-scripts.test";
