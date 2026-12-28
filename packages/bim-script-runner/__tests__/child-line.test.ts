// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The supervisor reads one JSON line at a time from the script process. Text or a number used to crash the
 * supervisor, because it looked for `ready` in whatever the line held.
 */
import { isChildLine } from "../src/protocol";

const read = (line: string) => isChildLine(JSON.parse(line));

describe("a line from the script process", () => {
  it.each([
    ['{"ready":true,"heapLimitMb":512}'],
    ['{"ok":true,"output":{"kind":"edits"},"manifest":{}}'],
    ['{"ok":true,"output":null}'],
    ['{"ok":false,"message":"It stopped."}'],
    ['{"ok":false,"message":"Refused.","kernel_code":"NOT_FOUND","element_ids":["w1"],"newer":1}'],
  ])("takes %s", (line) => {
    expect(read(line)).toBe(true);
  });

  it.each([["5"], ['"done"'], ["null"], ["[]"], ["{}"], ['{"ready":true}'], ['{"ready":false,"heapLimitMb":512}'], ['{"ok":true}'], ['{"ok":false}'], ['{"ok":"yes","output":1}']])("refuses %s", (line) => {
    expect(read(line)).toBe(false);
  });
});
