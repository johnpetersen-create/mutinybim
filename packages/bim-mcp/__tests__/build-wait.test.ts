// SPDX-License-Identifier: Apache-2.0
import { buildWait } from "../src/machine/build-wait";

it("bounds retries even when a rolling deploy alternates replicas or accepts another job", () => {
  let now = 10_000;
  const lines: string[] = [];
  const window = buildWait({ machine: "test", waitMs: 600, now: () => now, log: (line) => lines.push(line) });
  const first = now;
  expect(window.refused("old A", first)).toBe(600);
  now += 500;
  expect(window.refused("old B", now)).toBe(100);
  now += 100;
  expect(window.refused("old A", now)).toBe(0);
  expect(window.refused("old B", now)).toBe(0);
  expect(lines.filter((line) => line.includes("still differ"))).toHaveLength(1);
  window.matched();
  expect(window.refused("old B", first)).toBe(0);
  expect(window.refused("old B", now)).toBe(600);
});
