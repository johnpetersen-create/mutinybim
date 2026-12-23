/** @jest-environment node */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * `npm run demo` bundles the dev server into a temporary folder
 * (`scripts/start.mjs`), so a server file that finds things beside it through
 * `import.meta.url` must be on the list that keeps its own location. Linked
 * models' 3D conversion failed in the demo when it wasn't. Scripts the server
 * runs in their own process are not bundled.
 */
const SRC = path.resolve(__dirname, '../src');
const OWN_PROCESS = new Set(['linked-convert.ts', 'linked-read.ts']);

it('keeps the location of every bundled server file that reads import.meta.url', () => {
  const start = readFileSync(path.resolve(__dirname, '../scripts/start.mjs'), 'utf8');
  const filter = start.match(/onLoad\(\{ filter: (\/.+\/)\s*\}/)?.[1];
  expect(filter).toBeDefined();
  const keeps = new RegExp(filter!.slice(1, -1));
  const reading = readdirSync(SRC).filter((f) => f.endsWith('.ts') && !OWN_PROCESS.has(f) && readFileSync(path.join(SRC, f), 'utf8').includes('import.meta.url'));
  expect(reading).toEqual(expect.arrayContaining(['linked-models.ts', 'local-proposals.ts']));
  expect(reading.filter((f) => !keeps.test(path.join(SRC, f)))).toEqual([]);
});

it("keeps the location of the shared linked IFC reader, whose Fragments worker runs beside it", () => {
  const start = readFileSync(path.resolve(__dirname, '../scripts/start.mjs'), 'utf8');
  const keeps = new RegExp(start.match(/onLoad\(\{ filter: (\/.+\/)\s*\}/)![1]!.slice(1, -1));
  const reader = path.resolve(__dirname, '../../bim-mcp/src/linked-ifc/surfaces.ts');
  expect(readFileSync(reader, 'utf8')).toContain('import.meta.url');
  expect(keeps.test(reader)).toBe(true);
  expect(keeps.test(path.resolve(__dirname, '../../bim-mcp/src/linked-ifc/stated.ts'))).toBe(false);
});
