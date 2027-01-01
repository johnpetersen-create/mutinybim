// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { studyWorker } from "../../packages/bim-editor/demo/room-study-worker.ts";

test("private solver files are removed after success, failure and a forced cancellation",
  {skip:process.platform!=="linux"},async t=>{
    const home = await mkdtemp(join(tmpdir(),"room-scratch-test-"));
    const previous = process.env.TMPDIR;
    const controller = new AbortController();
    t.after(async()=>{
      controller.abort();
      if (previous===undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
      await rm(home,{force:true,recursive:true});
    });
    process.env.TMPDIR = home;
    const run = studyWorker(fileURLToPath(new URL("./worker-scratch-fixture.mjs",import.meta.url)));
    const {root} = await run({},controller.signal);
    assert.equal(dirname(root),home);
    assert.deepEqual(await readdir(home),[]);
    await assert.rejects(run({crash:true},controller.signal));
    assert.deepEqual(await readdir(home),[]);
    const stopped = assert.rejects(run({hold:true},controller.signal));
    const until = performance.now()+10000;
    while (true) {
      const [folder] = await readdir(home);
      if (folder && (await readdir(join(home,folder))).includes("case.dat")) {
        assert.equal((await stat(join(home,folder))).mode&0o077,0);
        break;
      }
      assert.ok(performance.now()<until,"Worker did not create its private case.");
      await sleep(25);
    }
    controller.abort();
    await stopped;
    assert.deepEqual(await readdir(home),[]);
  });
