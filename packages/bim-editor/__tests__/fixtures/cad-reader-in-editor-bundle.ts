/**
 * Bundles the CAD reader the way the editor bundle is minified (EDITOR_MINIFY),
 * then reads one DXF with the bundled copy and with the source, and fails when
 * they disagree. Run by cad-reader-in-editor-bundle.test.ts in plain Node.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { parseCadFile } from '@permitzip/bim-cad'
import { EDITOR_MINIFY, PACKAGES_DIR, REPO_ROOT } from '../../demo/build'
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
      stdin: { contents: "export { parseCadFile } from '@permitzip/bim-cad'", resolveDir: REPO_ROOT, loader: 'ts' },
      absWorkingDir: REPO_ROOT,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      outfile: out,
      ...EDITOR_MINIFY,
      tsconfig: path.join(PACKAGES_DIR, 'tsconfig.bim.json'),
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'node-builtins-external', setup: (b) => { b.onResolve({ filter: /^node:/ }, (a) => ({ path: a.path, external: true })) } }],
      logLevel: 'error',
    })
    const bundled = (await import(pathToFileURL(out).href)) as { parseCadFile: typeof parseCadFile }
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
