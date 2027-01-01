// SPDX-License-Identifier: Apache-2.0
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");

function abandoned(lock) {
  try {
    const owner = fs.readFileSync(lock, "utf8");
    try {
      process.kill(Number(owner.split("-")[0]), 0); // liveness only
      return false;
    } catch (probe) {
      if (probe.code === "EPERM") return false;
      if (probe.code !== "ESRCH") throw probe;
      return fs.readFileSync(lock, "utf8") === owner;
    }
  } catch (read) {
    if (read.code === "ENOENT") return false; // the owner just finished
    throw read;
  }
}

/** One cold build across Jest workers. The run folder is private to this
 * invocation. A hard link publishes an already complete owner record and
 * fails atomically if another worker won. Only the owner removes its link. */
module.exports = function sharedBuild(file, buildInto, waitMs = 15 * 60_000) {
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const deadline = performance.now() + waitMs;
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const token = `${process.pid}-${randomUUID()}`;
  const claim = `${file}.${token}.owner`;
  const staged = `${file}.${token}.staged`;
  fs.writeFileSync(claim, token, { flag: "wx" });
  try {
    let generation = 0;
    while (!fs.existsSync(file)) {
      const lock = `${file}.building-${generation}`;
      try {
        fs.linkSync(claim, lock);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (performance.now() >= deadline) throw new Error("Timed out waiting for another worker to build the Showcase.");
        // Never unlink a peer's lock. If it died, all waiters advance to
        // the same next slot. A surviving child can only write its stage.
        if (abandoned(lock)) { generation++; continue; }
        Atomics.wait(signal, 0, 0, 50);
        continue;
      }
      try {
        if (!fs.existsSync(file)) {
          buildInto(staged);
          fs.renameSync(staged, file);
        }
      } finally {
        fs.unlinkSync(lock);
      }
    }
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(staged, { force: true });
    fs.rmSync(claim, { force: true });
  }
};
