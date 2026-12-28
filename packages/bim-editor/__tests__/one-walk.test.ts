/** @jest-environment node */
/**
 * A guest walks the same building the same way as everyone else
 * (docs/GAMING-ROOM.md), so what a walk can do is said once, in `useWalk` and
 * `WalkShell`. A page that opens a walk may only mount those two. This fails
 * when one of them starts to bring its own hands, hints, panels or games.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.join(__dirname, '../../..')
const EDITOR = 'packages/bim-editor/src/editor'
const text = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')
const names = (file: string) => {
  const found = new Map<string, string[]>()
  for (const [, what = '', from = ''] of text(file).matchAll(/import\s+(?:type\s+)?([^'"]*?)\s*from\s*['"]([^'"]+)['"]/g)) {
    found.set(from, [...(found.get(from) ?? []), ...what.replace(/[{}]/g, ',').split(',').map((n) => n.replace(/\btype\b/, '').trim()).filter(Boolean)])
  }
  return found
}

/** Parts of a walk: every file of the shared shell and the meeting, and what the shell itself is made of. */
const PARTS = [
  ...readdirSync(path.join(ROOT, EDITOR, 'walk')).map((f) => `walk/${f}`),
  ...readdirSync(path.join(ROOT, EDITOR, 'meet')).map((f) => `meet/${f}`),
].map((f) => f.replace(/\.tsx?$/, ''))
/** What a page with a walk in it may use of them. */
const MOUNTS = new Set(['walk/use-walk', 'walk/WalkShell'])

test('the editor and the guest page mount the walk and none of its parts', () => {
  expect(PARTS.length).toBeGreaterThan(8)
  const partsIn = (file: string, at: string) => [...names(file).keys()].filter((from) => from.startsWith('.')).map((from) => path.posix.normalize(path.posix.join(at, from))).filter((from) => PARTS.includes(from) || /Walk(?:Controls|AvatarPicker)$/.test(from) || /game|npc|hands/i.test(from))
  // The way in: a guest's line to the building, their name for the meeting, and when the link ends.
  const wayIn = new Set(['walk/guest-session', 'walk/link-end', 'meet/use-meet'])
  const guest = partsIn(`${EDITOR}/walk/GuestWalk.tsx`, 'walk').filter((from) => !MOUNTS.has(from) && !wayIn.has(from))
  expect(guest).toEqual([])
  // The header's own button and the owner's link sit outside a walk. The rest is camera and state, not anything a walk can do.
  const outside = new Set(['meet/MeetButton', 'meet/use-guest-link', 'walk/show-view-3d'])
  const editor = partsIn(`${EDITOR}/BuildingModelSurface.tsx`, '.').filter((from) => !MOUNTS.has(from) && !outside.has(from))
  expect(editor).toEqual([])
  for (const file of [`${EDITOR}/walk/GuestWalk.tsx`, `${EDITOR}/BuildingModelSurface.tsx`]) {
    expect(text(file)).toMatch(/useWalk\(/)
    expect(text(file)).toMatch(/<WalkShell /)
  }
})

test('neither page tells the 3D view about anything a walk does', () => {
  // Everything the shell asks of the viewer is a walk's own business.
  const asked = new Set(['use-walk.ts', 'WalkShell.tsx', 'WalkTools.tsx'].flatMap((f) => [...text(`${EDITOR}/walk/${f}`).matchAll(/viewer\??\.(\w+)/g)].map(([, name = '']) => name)))
  for (const name of ['gameWalking', 'walking', 'setWalk', 'enterWalk', 'setGameWalk', 'onGameWalkChange']) asked.delete(name)
  expect(asked.size).toBeGreaterThan(5)
  for (const file of [`${EDITOR}/walk/GuestWalk.tsx`, `${EDITOR}/walk/guest-session.ts`, `${EDITOR}/BuildingModelSurface.tsx`]) {
    const used = [...text(file).matchAll(/viewer\??\.(\w+)/gi)].map(([, name = '']) => name)
    expect([file, used.filter((name) => asked.has(name))]).toEqual([file, []])
  }
})

test("only the editor lends the walk a way to edit, and only to someone who may", () => {
  expect(text(`${EDITOR}/walk/GuestWalk.tsx`)).not.toMatch(/\bedit=|submitCommand|bim-pack-/)
  expect(text(`${EDITOR}/BuildingModelSurface.tsx`)).toMatch(/const mayEditInWalk = canEdit && !sessionChrome\.viewOnly && socketLive && switchModelId !== null && walkModelId === switchModelId\n\s*const walkEdit = useMemo\(\(\) => mayEditInWalk \?/)
  // Nothing in the 3D view's walk and games names the model's commands.
  const walks = readdirSync(path.join(ROOT, 'packages/bim-viewer-3d/src')).filter((f) => /^(walk|game-walk)/.test(f))
  expect(walks).toContain('walk-pull.ts')
  for (const file of walks) expect([file, text(`packages/bim-viewer-3d/src/${file}`).match(/set_element_thickness|batch_edits|\bplanCommit\b/)]).toEqual([file, null])
})

test("a guest's page has no assistant to ask, and doesn't load the part of the panel that asks one", () => {
  expect(text(`${EDITOR}/walk/GuestWalk.tsx`)).not.toMatch(/asker|assistant/)
  const users = PARTS.map((part) => `${EDITOR}/${part}`).flatMap((file) => ['.ts', '.tsx'].map((end) => `${file}${end}`)).filter((file) => existsSync(path.join(ROOT, file)))
  for (const file of users) expect([file, text(file).match(/^import (?!type ).*\/Asks'$/m)]).toEqual([file, null])
})

test('the hosted page knows how to get in and nothing about walking', () => {
  const own = [...names('apps/mutinybim-web/client/GuestWalk.tsx').keys()].filter((from) => from.startsWith('@permitzip/'))
  expect(own.sort()).toEqual(['@permitzip/bim-editor/contracts/read-answer', '@permitzip/bim-editor/editor/walk/GuestWalk', '@permitzip/bim-editor/ui/overlay-boundary', '@permitzip/bim-editor/ui/tooltip', '@permitzip/bim-ui'])
})
