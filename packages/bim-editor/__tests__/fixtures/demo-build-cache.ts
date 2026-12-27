import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { ensureEditorDemoBuilt, type BuildOptions, type BuildReport } from '../../demo/build'

const dir = await mkdtemp(path.join(os.tmpdir(), 'mutinybim-demo-cache-'))
const entry = path.join(dir, 'entry.ts')
const outDir = path.join(dir, 'dist')
let builds = 0
const options: BuildOptions = {
  entry, outDir,
  plugins: [{ name: 'count-test-builds', setup(build) { build.onStart(() => { builds++ }) } }],
}
const bundle = () => readFile(path.join(outDir, 'app.js'), 'utf8')

async function edit(source: string, previous: BuildReport) {
  await writeFile(entry, source)
  // A tracked input newer than the last build, without a wall-clock sleep.
  const newer = new Date(Date.parse(previous.builtAt) + 1)
  await utimes(entry, newer, newer)
}

try {
  await writeFile(entry, 'document.body.textContent = "before-edit";')
  // Keep the initial input unambiguously older than the first build, even if
  // the write and build start land in the same millisecond on a fast runner.
  await utimes(entry, new Date(0), new Date(0))
  switch (process.argv[2]) {
    case 'serves split imports without rebuilding until a page or entry reload': {
      const { createEditorDemo } = await import('../../demo/server')
      const demo = createEditorDemo({ ...options, mainModelId: async () => 'demo', authority: async () => ({ error: 'unused' }) })
      await writeFile(entry, 'void import("./part");')
      await writeFile(path.join(dir, 'part.ts'), 'document.body.textContent = "lazy-part";')
      const server = createServer((req, res) => {
        void demo.handle(req, res, new URL(req.url ?? '/', 'http://localhost')).then((handled) => {
          if (!handled) res.writeHead(404).end()
        }).catch((err) => res.destroy(err))
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      try {
        const addr = server.address()
        assert.ok(addr && typeof addr !== 'string')
        const get = async (pathname: string) => {
          const response = await fetch(`http://127.0.0.1:${addr.port}${pathname}`)
          assert.equal(response.status, 200)
          return response.text()
        }
        const page = await get('/m/demo')
        const pinnedEntry = page.match(/src="(\/dist\/app.js\?build=[^"]+)"/)?.[1]
        assert.ok(pinnedEntry)
        const origin = `http://127.0.0.1:${addr.port}`
        const response = await fetch(origin + pinnedEntry)
        assert.equal(response.status, 200)
        const etag = response.headers.get('etag')
        assert.ok(etag)
        await response.text()
        const unchanged = await fetch(origin + pinnedEntry, { headers: { 'If-None-Match': etag } })
        assert.equal(unchanged.status, 304)
        const chunk = (await bundle()).match(/chunks\/part-[\w-]+\.js/)?.[0]
        assert.ok(chunk)
        const report = () => readFile(path.join(outDir, 'report.json'), 'utf8').then(JSON.parse)
        await edit('document.body.textContent = "second";', await report())
        assert.match(await get(pinnedEntry), /part-/)
        const lazy = await fetch(origin + '/dist/' + chunk)
        assert.match(lazy.headers.get('cache-control') ?? '', /immutable/)
        assert.match(await lazy.text(), /lazy-part/)
        assert.equal(builds, 1)
        await get('/m/demo')
        assert.match(await bundle(), /second/)
        await edit('document.body.textContent = "third";', await report())
        assert.match(await get('/dist/app.js'), /third/)
        assert.equal(builds, 3)
      } finally {
        server.close()
      }
      break
    }
    case 'shares a build and reuses unchanged output': {
      const first = ensureEditorDemoBuilt(options)
      assert.equal(ensureEditorDemoBuilt(options), first)
      const report = await first
      const writtenAt = (await stat(path.join(outDir, 'app.js'))).mtimeMs
      assert.deepEqual(await ensureEditorDemoBuilt(options), report)
      assert.equal((await stat(path.join(outDir, 'app.js'))).mtimeMs, writtenAt)
      assert.equal(builds, 1)
      assert.match(await bundle(), /before-edit/)
      break
    }
    case 'rebuilds changed sources after success and cache hits': {
      const report = await ensureEditorDemoBuilt(options)
      await ensureEditorDemoBuilt(options)
      await edit('document.body.textContent = "after-edit";', report)
      const rebuild = ensureEditorDemoBuilt(options)
      assert.equal(ensureEditorDemoBuilt(options), rebuild)
      await rebuild
      assert.match(await bundle(), /after-edit/)
      assert.doesNotMatch(await bundle(), /before-edit/)
      assert.equal(builds, 2)
      break
    }
    case 'rebuilds missing output': {
      await ensureEditorDemoBuilt(options)
      await rm(path.join(outDir, 'app.js'))
      await ensureEditorDemoBuilt(options)
      assert.match(await bundle(), /before-edit/)
      assert.equal(builds, 2)
      break
    }
    case 'keeps good output and recovers after a failed rebuild': {
      const report = await ensureEditorDemoBuilt(options)
      await edit('export const = ;', report)
      await assert.rejects(ensureEditorDemoBuilt(options))
      assert.match(await bundle(), /before-edit/)
      await edit('document.body.textContent = "recovered-edit";', report)
      await ensureEditorDemoBuilt(options)
      assert.match(await bundle(), /recovered-edit/)
      assert.equal(builds, 3)
      break
    }
    case 'retries a failed first build': {
      await writeFile(entry, 'export const = ;')
      await assert.rejects(ensureEditorDemoBuilt(options))
      await writeFile(entry, 'document.body.textContent = "first-success";')
      await ensureEditorDemoBuilt(options)
      assert.match(await bundle(), /first-success/)
      assert.equal(builds, 2)
      break
    }
    case 'keeps the first build when not watching sources': {
      const fixed = { ...options, watchSources: false }
      const report = await ensureEditorDemoBuilt(fixed)
      await edit('document.body.textContent = "after-edit";', report)
      assert.deepEqual(await ensureEditorDemoBuilt(fixed), report)
      assert.match(await bundle(), /before-edit/)
      assert.equal(builds, 1)
      break
    }
    case 'names a build by its content and serves the name the page carries': {
      const { createEditorDemo } = await import('../../demo/server')
      const { pageBuildPort } = await import('../../demo/page-build')
      const served = async () => {
        // A new server each time, as after a deploy.
        const demo = createEditorDemo({ ...options, mainModelId: async () => 'demo', authority: async () => ({ error: 'unused' }) })
        const server = createServer((req, res) => void demo.handle(req, res, new URL(req.url ?? '/', 'http://localhost')))
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')
        try {
          const addr = server.address()
          assert.ok(addr && typeof addr !== 'string')
          const response = await fetch(`http://127.0.0.1:${addr.port}/dist/build.json`)
          assert.equal(response.status, 200)
          assert.equal(response.headers.get('cache-control'), 'private, no-cache')
          const body: unknown = await response.json()
          assert.deepEqual(Object.keys(body as object), ['build'])
          return (body as { build: string }).build
        } finally {
          server.close()
        }
      }
      /** The name the page's own script leaves behind once it has run. */
      const carried = async () => {
        const script = await bundle()
        assert.match(script, /\n\/\/# sourceMappingURL=app\.js\.map\s*$/)
        const stamp = script.split('\n').find((line) => line.startsWith('globalThis.__mutinybim'))
        assert.ok(stamp)
        new Function(stamp)()
        return pageBuildPort.running()
      }
      assert.equal(pageBuildPort.running(), null)
      const first = await served()
      assert.match(first, /^[\w-]{32}$/)
      assert.equal(await carried(), first)
      // The same sources built again are the same page: nothing to tell anyone.
      await rm(path.join(outDir, 'app.js'))
      assert.equal(await served(), first)
      assert.equal(builds, 2)
      const report = await ensureEditorDemoBuilt(options)
      await edit('document.body.textContent = "after-edit";', report)
      const second = await served()
      assert.notEqual(second, first)
      assert.equal(await carried(), second)
      // A build from before builds had names is made again.
      await rm(path.join(outDir, 'build.json'))
      assert.equal(await served(), second)
      break
    }
    default: throw new Error(`Unknown build-cache scenario: ${process.argv[2]}`)
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
