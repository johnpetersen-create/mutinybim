'use client'

import { clientOnly as dynamic } from '@permitzip/bim-editor/client-only'
import { Spinner } from '../../ui/spinner'
import { LoadingLine } from '../LoadingLine'

// Load the view browser beside the canvas. SurfaceRail keeps these mounted,
// so search and group state survive rail page changes after the chunk loads.
export const ViewsSheetsPanel = dynamic(() => import('./ViewsSheetsPanel').then((m) => m.ViewsSheetsPanel), { ssr: false, loading: () => <LoadingLine label="Loading views and sheets…" /> })
// Reserve the icon button's width so the loading state leaves room for the rail title.
export const NewViewOrSheetMenu = dynamic(() => import('./ViewsSheetsPanel').then((m) => m.NewViewOrSheetMenu), {
  ssr: false,
  loading: () => (
    <span className="flex size-7 items-center justify-center text-muted-foreground">
      <Spinner aria-label="Loading view actions…" />
    </span>
  ),
})
