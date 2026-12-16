/**
 * Bundle Draco, KTX2 and CAD with the editor settings. Start the workers
 * in isolation and compare the bundled DXF reader with the source reader.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { parseCadFile } from '@permitzip/bim-cad'
import { editorMinify, PACKAGES_DIR, REPO_ROOT } from '../../demo/build'
import { sampleFloorPlanDxf } from '../../demo/sample-dxf'

/** The showcase's sample plan: lines, an arc and labels, the entities a minified bundle used to lose. */
const DXF = sampleFloorPlanDxf()

function summary(read: ReturnType<typeof parseCadFile>) {
  return {
    segments: read.vectors.segments.length,
    texts: (read.vectors.texts ?? []).map((t) => t.text),
    bounds: read.vectors.bounds,
  }
}

async function main(): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cad-reader-bundle-'))
  try {
    const out = path.join(dir, 'cad.mjs')
    await build({
      stdin: {
        contents: `
          export { parseCadFile } from '@permitzip/bim-cad'
          export { FileLoader } from 'three'
          export { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
          export { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
        `,
        resolveDir: REPO_ROOT,
      },
      absWorkingDir: REPO_ROOT,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      outfile: out,
      tsconfig: path.join(PACKAGES_DIR, 'tsconfig.bim.json'),
      define: { 'process.env.NODE_ENV': '"production"' },
      external: ['node:*'],
      ...editorMinify([]),
      logLevel: 'error',
    })
    const bundled = await import(pathToFileURL(out).href)
    // Three stringifies the worker into a Blob. Run it without access to the
    // enclosing bundle, using Three's local decoder instead of a CDN.
    const loader = new bundled.DRACOLoader()
    try {
      const decoderDir = path.join(REPO_ROOT, 'node_modules/three/examples/jsm/libs/draco/gltf')
      loader.setDecoderPath(decoderDir + path.sep)
      loader._loadLibrary = async (file: string, type: string) => {
        const bytes = await readFile(file)
        return type === 'text' ? bytes.toString() : Uint8Array.from(bytes).buffer
      }
      await loader._initDecoder()
      const body = await (await fetch(loader.workerSourceURL)).text()
      // One triangle encoded with Draco 1.5.7, position attribute 0.
      const triangle = Buffer.from('RFJBQ08CAgEBAAAAAwEAAQAAAQf/AREB/wAAAQAJAwAAAAAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAAAAAA==', 'base64')
      let timeout: ReturnType<typeof setTimeout> | undefined
      await new Promise<void>((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Draco worker did not respond')), 10_000)
        const worker = {
          onmessage: (_event: unknown) => { throw new Error('Draco worker did not start') },
          postMessage(message: { error?: string; geometry?: { index: { array: Uint32Array } } }) {
            if (message.geometry?.index.array.length === 3) resolve()
            else reject(new Error(message.error ?? 'Expected one decoded triangle'))
          },
          console,
        }
        runInNewContext('globalThis.self = globalThis;\n' + body, worker)
        worker.onmessage({ data: { type: 'init', decoderConfig: loader.decoderConfig } })
        worker.onmessage({ data: {
          type: 'decode',
          buffer: Uint8Array.from(triangle).buffer,
          taskConfig: { attributeIDs: { position: 0 }, attributeTypes: { position: 'Float32Array' }, useUniqueIDs: true },
        } })
      }).finally(() => clearTimeout(timeout))
    } finally {
      loader.dispose()
    }

    // KTX2 also stringifies its worker. Supply the local Basis files to
    // Three's loader and verify that its generated Blob registers a handler.
    const ktx2 = new bundled.KTX2Loader()
    const loadAsync = bundled.FileLoader.prototype.loadAsync
    try {
      ktx2.setTranscoderPath(path.join(REPO_ROOT, 'node_modules/three/examples/jsm/libs/basis') + path.sep)
      bundled.FileLoader.prototype.loadAsync = async function (this: { path: string }, file: string) {
        const bytes = await readFile(path.join(this.path, file))
        return file.endsWith('.js') ? bytes.toString() : Uint8Array.from(bytes).buffer
      }
      await ktx2.init()
      const body = await (await fetch(ktx2.workerSourceURL)).text()
      let listening = false
      runInNewContext('globalThis.self = globalThis;\n' + body, {
        addEventListener(type: string, handler: unknown) {
          if (type === 'message' && typeof handler === 'function') listening = true
        },
      })
      if (!listening) throw new Error('KTX2 worker did not start')
    } finally {
      bundled.FileLoader.prototype.loadAsync = loadAsync
      ktx2.dispose()
    }

    const bytes = new TextEncoder().encode(DXF)
    const expected = summary(parseCadFile(bytes, { fileName: 'plan.dxf' }))
    const actual = summary(bundled.parseCadFile(bytes, { fileName: 'plan.dxf' }))
    if (expected.segments !== 80 || expected.texts.length !== 5) {
      throw new Error(`the source reader itself misread the fixture: ${JSON.stringify(expected)}`)
    }
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`the minified editor bundle reads the DXF differently.\nsource:  ${JSON.stringify(expected)}\nbundled: ${JSON.stringify(actual)}`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
