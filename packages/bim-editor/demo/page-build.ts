/**
 * Which build of the editor a tab runs, and which one the server has now.
 * build.ts names each build by a digest of the files a browser downloads,
 * writes that name to build.json and puts it on the end of app.js, so the two
 * differ in a tab only when a deploy or rebuild changed the page's own code.
 */
import type { EditorPageBuildPort } from '@permitzip/bim-editor-host'

export const PAGE_BUILD_FILE = 'build.json'
const PAGE_BUILD_GLOBAL = '__mutinybimPageBuild'

/** The line build.ts puts on the end of app.js. */
export function pageBuildStamp(build: string): string {
  return `globalThis.${PAGE_BUILD_GLOBAL}=${JSON.stringify(build)};\n`
}

/** For a page whose bundle build.ts made and server.ts serves: the local demo and the hosted app. */
export const pageBuildPort: EditorPageBuildPort = {
  running() {
    const build: unknown = Reflect.get(globalThis, PAGE_BUILD_GLOBAL)
    return typeof build === 'string' && build !== '' ? build : null
  },
  read: ({ signal }) => fetch(`/dist/${PAGE_BUILD_FILE}`, { signal }),
}
