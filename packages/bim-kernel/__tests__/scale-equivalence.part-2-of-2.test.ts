/** @jest-environment ./tools/jest/part-environment.cjs */
// One part of scale-equivalence.test.ts, so CI can run it on several workers. Add tests there, not here: see tools/jest/parts.cjs.
import "./scale-equivalence.test";
