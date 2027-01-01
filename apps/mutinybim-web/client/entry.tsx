/**
 * The editor page of the hosted app: the full Building Model editor against
 * this app's model server, with a model menu with the way back to the model
 * list, Ask AI (the person's own key, browser to provider) and, when the
 * deployment has one, the quote link. Package imports only.
 */
import { StrictMode, useCallback, useState, type ReactNode } from 'react'
import type { ModelState } from '@permitzip/bim-kernel'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { Button, MutinyThemeProvider, isMutinyColorScheme, useMutinyPortalContainer, type ColorSchemeAdapter, type MutinyColorScheme } from '@permitzip/bim-ui'
import { Ellipsis } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@permitzip/bim-editor/ui/dropdown-menu'
import { listDrawingFiles, lookupPdf } from './drawing-files'
import { hostedProposals } from './ifc-proposals'
import { hostedReferences } from './ifc-references'
import { modelPictures } from './model-pictures'
import { modelMeshFiles, noLinkedModels, walkPeople } from './mesh-files'
import { uploadFile } from './upload'
import { editorFiles } from './editor-files'
import { withoutUnsavedRecords } from './local-ports'
import { meetingRelay } from './meeting-relay'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { EditorHostProvider } from '@permitzip/bim-editor/host'
import { editorIfcExport, meetingVoiceWorker, paintPatternsBesidePage } from '../../../packages/bim-editor/demo/browser-exports'
import { createLocalEditorHost, createLocalShellHost } from '@permitzip/bim-editor/host/local'
import { PortalContainerProvider } from '@permitzip/bim-editor/ui/overlay-boundary'
import { TooltipProvider } from '@permitzip/bim-editor/ui/tooltip'
import { BuildingModelSurface, type BuildingModelView } from '@permitzip/bim-editor/editor/BuildingModelSurface'
import { mutinyToShadcnVars } from '../../../packages/bim-editor/demo/theme'
import { pageBuildPort } from '../../../packages/bim-editor/demo/page-build'
import { registerOptInAddOns } from '../../../packages/bim-editor/demo/opt-in-addons'

registerOptInAddOns()
paintPatternsBesidePage()
import { Reconciliation, UpdateCount } from './Reconciliation'
import { AskAiOverlay } from './AskAi'
import { ApprovalNotices } from './ApprovalNotices'
import { Approvals } from './approvals'
import { assistantConnected } from './assistant-connected'
import { hostedPullRequests, hostedResponsibilities } from './merges'
import { hostedGuestLink } from './guest-links'
import { Reviews, type ActiveCopy, type ReviewComparisonSession } from './Reviews'
import { hostedReviewPreferences } from './review-preferences'
import { hostedHrefFor } from './saved-version-links'

import { onReviewRoute, useCurrentReview } from './useCurrentReview'
import { Decision, ReviewChoices, ReviewProgress, type BranchReview } from './Decision'

interface PageData {
  readonly branchReview?: BranchReview
  readonly modelId: string
  readonly modelName: string
  readonly userId: string
  readonly displayName: string
  readonly quoteLabel: string | null
  readonly ifc: boolean
  readonly ifcImport: boolean
  readonly uploads: boolean
  readonly canShareSavedVersions: boolean
  readonly accountReviewMarkers: boolean
  readonly accountBranchReviewMarkers: boolean
  readonly reconciliation: boolean
  readonly reviewsEnabled?: boolean
  /** owner, edit or view (view: the model server refuses edits). */
  readonly access: 'owner' | 'edit' | 'view'
  /** They may review merges: that goes by their access to the model, whatever they may do on the copy that is open. */
  readonly mergeReviews: boolean
  /** Whose model it is, when it was shared with this person. */
  readonly owner: string | null
  readonly colorScheme: MutinyColorScheme
}

function readPageData(): PageData {
  const el = document.getElementById('mutinybim-page')
  if (!el?.textContent) throw new Error('[mutinybim-web] the editor page has no page data')
  const parsed: unknown = JSON.parse(el.textContent)
  if (typeof parsed !== 'object' || parsed === null) throw new Error('[mutinybim-web] the editor page data is not an object')
  const p = parsed as Record<string, unknown>
  const text = (key: string) => {
    const value = p[key]
    if (typeof value !== 'string') throw new Error(`[mutinybim-web] the editor page data has no ${key}`)
    return value
  }
  const access = p.access === 'edit' || p.access === 'view' ? p.access : 'owner'
  return {
    ...(p.branchReview && typeof p.branchReview === 'object' ? { branchReview: p.branchReview as BranchReview } : {}),
    modelId: text('modelId'),
    modelName: text('modelName'),
    userId: text('userId'),
    displayName: text('displayName'),
    quoteLabel: typeof p.quoteLabel === 'string' ? p.quoteLabel : null,
    ifc: p.ifc === true,
    ifcImport: p.ifcImport === true,
    uploads: p.uploads === true,
    canShareSavedVersions: p.canShareSavedVersions === true,
    accountReviewMarkers: p.accountReviewMarkers === true,
    accountBranchReviewMarkers: p.accountBranchReviewMarkers === true,
    reconciliation: p.reconciliation === true,
    reviewsEnabled: p.reviewsEnabled === true,
    access,
    mergeReviews: p.mergeReviews === true,
    owner: typeof p.owner === 'string' ? p.owner : null,
    colorScheme: isMutinyColorScheme(p.colorScheme) ? p.colorScheme : 'system',
  }
}

const data = readPageData()
const params = new URLSearchParams(window.location.search)
const viewParam = params.get('view')
const initialView: BuildingModelView = viewParam === '3d' || viewParam === 'sheet' ? viewParam : 'plan'
const authorityUrl = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/sync`
const editor = createLocalEditorHost({
  authorityUrl,
  linked: data.ifc ? {
    ...hostedReferences(data.modelId, data.access !== 'view'),
    ...(data.ifcImport ? { ifcImport: hostedProposals(data.modelId) } : {}),
  } : undefined,
  userId: data.userId,
  partPreview: true,
  displayName: data.displayName,
  // Export IFC writes the file in this browser from the saved model, as Export 3D does: anyone who can open the model can download it, view-only included.
  ifcExport: editorIfcExport(data.displayName),
  meetingVoiceWorker,
  pageBuild: pageBuildPort,
  token: 'session',
})
const filesBase = `/api/models/${encodeURIComponent(data.modelId)}/uploads/`
const ifcBackgrounds: Partial<EditorDataHost> = data.ifc ? {
  viewBackgrounds: {
    cut: ({ request }) => (request && typeof request === 'object' && 'kind' in request && request.kind === 'plan') ? fetch(filesBase + 'ifc?plan', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request), cache: 'no-store',
    }) : Promise.resolve(Response.json({ backgrounds: [], skipped: [] })),
  },
} : {}
const uploadPorts: Partial<EditorDataHost> = data.uploads ? {
  saveRender: data.access === 'view' ? undefined : async (file, signal) => {
    await uploadFile(data.modelId, file, signal)
  },
  drawingFiles: {
    tree: editorFiles(data.modelId, filesBase),
    lookupPdf: (_project, id, signal) => lookupPdf(filesBase, id, signal),
    list: (_project, signal) => listDrawingFiles(filesBase.slice(0, -1), signal),
    uploadPdf: data.access === 'view' ? undefined : (_project, file, signal) => uploadFile(data.modelId, file, signal),
    async read(_project, id, signal) {
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid file.')
      const reply = await fetch(filesBase + id, { signal, cache: 'no-store' })
      if (!reply.ok || Number(reply.headers.get('content-length')) > 150 * 1024 ** 2) throw new Error('Unable to open this drawing.')
      return reply.blob()
    },
  },
  sheetImages: {
    ...modelPictures(filesBase, (url, signal) => fetch(url, { signal })),
    async upload({ file }) {
      if (!(file instanceof File) || new URLSearchParams(location.search).has('branch')) return Response.json({ error: 'Add pictures on the main model.' }, { status: 403 })
      try {
        const id = await uploadFile(data.modelId, file, new AbortController().signal)
        return Response.json({ results: [{ ok: true, id }] })
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : 'Upload failed.' }, { status: 409 })
      }
    },
  },
} : {}
const localHost = { ...editor, data: { ...withoutUnsavedRecords(editor.data), ...ifcBackgrounds, ...uploadPorts } }
const approvals = new Approvals(data.modelId)
const host = {
  ...localHost,
  data: {
    ...localHost.data,
    privateEstimate: data.access === 'view' ? undefined : {
      read: ({ branch, revision, signal }: { branch: string; revision?: string; signal: AbortSignal }) =>
        fetch(`/api/models/${encodeURIComponent(data.modelId)}/private-estimate?branch=${encodeURIComponent(branch)}`, {
          cache: 'no-store', signal,
          headers: { 'x-estimate-user': data.userId, ...(revision ? { 'x-estimate-revision': revision } : {}) },
        }),
    },
    organizationLibrary: (input: object) => fetch('/api/organization-library', {
      method: 'POST', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-library-user': data.userId },
      body: JSON.stringify(input),
    }),
    references: { ...(localHost.data.references ?? noLinkedModels), meshFile: modelMeshFiles(data.modelId), walkPeople },
    meetingRelay: meetingRelay(data.modelId),
    ...(data.access === 'owner' ? { guestLink: hostedGuestLink(data.modelId) } : {}),
    approvals,
    assistantConnected,
    responsibilities: hostedResponsibilities(data.modelId, data.userId, fetch, data.mergeReviews),
    ...(!data.mergeReviews ? {} : { pullRequests: hostedPullRequests(data.modelId, data.userId) }),
  },
  shell: createLocalShellHost({ connectAgentHref: '/connect' }),
  links: data.canShareSavedVersions ? { hrefFor: hostedHrefFor(localHost.links.hrefFor, data.modelId, data.access) } : localHost.links,
  preferences: data.accountReviewMarkers ? hostedReviewPreferences(localHost.preferences, {
    providerId: localHost.identity.provider?.id ?? 'host', userId: data.userId, modelId: data.modelId, branches: data.accountBranchReviewMarkers,
  }) : localHost.preferences,
  capabilities: {
    ...localHost.capabilities, hostName: 'MutinyBIM', browserPrintSets: true,
    ...(data.accountReviewMarkers ? {
      reviewerProgress: 'account' as const,
      ...(data.accountBranchReviewMarkers ? {} : { accountReviewModelId: data.modelId }),
    } : { reviewerProgress: undefined }),
  },
}

/** The theme choice is kept in the account, so the model list and the editor agree. */
const schemeAdapter: ColorSchemeAdapter = {
  get: () => data.colorScheme,
  set: async (scheme) => {
    const response = await fetch('/settings/scheme', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scheme }) })
    if (!response.ok) throw new Error(response.status === 401 ? 'You are signed out, so the theme was not saved.' : 'The theme could not be saved. Try again.')
    document.documentElement.setAttribute('data-mutiny-scheme', scheme)
  },
}

const request = data.branchReview
const branchReview = request?.model.branchId ? {
  branchId: request.model.branchId, mainRevision: request.review.mainRevision, copyRevision: request.model.revision,
  title: request.review.title, reason: request.review.reason, sheetId: request.review.sheet?.id,
  context: [request.review.project, request.review.firm, request.review.location].join(' · '),
  items: request.review.groups.flatMap(group => group.items.map(item => ({ ...item, group: group.label, state: group.state }))),
  controls: <Decision detail={request} />,
} : undefined

// Only show a decision while its original model, login and review still agree.
// A background tab or a reconnected editor must qualify again before display.
const reviewUrl = window.location.href
/** Use the existing session check even when cross-window messaging is unavailable.
 * Unmount the review panel and any pending decisions together on a confirmed sign-out. */
function HostedEditor() {
  // Undefined until the first connection. Null means the copy was left.
  const [activeCopy, setActiveCopy] = useState<ActiveCopy>()
  const [dock, setDock] = useState<HTMLDivElement | null>(null)
  const [comparison, setComparison] = useState<ReviewComparisonSession | null>(null)
  const [signedOut, setSignedOut] = useState(false)
  const route = host.router.useLocation()
  const reviewing = request && branchReview && onReviewRoute(route, data.modelId, branchReview.branchId, request.id)
  const onReviewCopy = reviewing && activeCopy?.branchId === branchReview.branchId
  const reviewState = useCurrentReview(reviewUrl, !signedOut && onReviewCopy ? request?.version : undefined)
  const onSignedOut = useCallback(() => setSignedOut(true), [])
  if (signedOut) return <p role="alert" className="px-3 py-2 text-sm">You are signed out. Log in again and reopen this model.</p>
  return <>
    <ApprovalNotices approvals={approvals} modelId={data.modelId} modelName={data.modelName} onSignedOut={onSignedOut} />
    {reviewing && (activeCopy === undefined || onReviewCopy) &&
      <ReviewProgress connecting={activeCopy === undefined} state={reviewState} />}
    <ReviewChoices detail={reviewState === 'current' || reviewState === 'retrying' ? request : undefined}>
      <EditorHostProvider host={host}>
        <div className={data.reviewsEnabled ? 'flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row' : 'contents'}>
          <BuildingModelSurface compareMergeItems projectId={data.modelId} projectName={data.modelName} projectNumber="" userId={data.userId} userName={data.displayName} initialView={initialView} preferInitial3D={initialView === '3d' && params.get('opening') === '1'} initialSheetNumber={new URLSearchParams(location.search).get('sheet') ?? undefined}
            branchReview={reviewState === 'current' ? branchReview : undefined}
            workspaceActions={data.reviewsEnabled
              ? model => <HostedBar dock={dock} model={model} activeCopy={activeCopy ?? null} onComparison={setComparison} />
              : <HostedBar activeCopy={activeCopy ?? null} onComparison={setComparison} />}
            publishedReview={comparison?.review} onClosePublishedReview={comparison?.close} onPublishedReviewDetails={comparison?.details}
            publishedReviewDetailsLabel={comparison?.detailsLabel}
            onBranchChange={(data.reconciliation || data.reviewsEnabled || branchReview) ? setActiveCopy : undefined} />
          {data.reviewsEnabled && <div className="contents" ref={setDock} />}
        </div>
      </EditorHostProvider>
    </ReviewChoices>
  </>
}

function HostedBar({ activeCopy, onComparison, dock, model }: { readonly dock?: HTMLElement | null; readonly model?: ModelState | null; readonly activeCopy: ActiveCopy; readonly onComparison: (session: ReviewComparisonSession | null) => void }) {
  const [reconcile, setReconcile] = useState(false)
  const [askOpen, setAskOpen] = useState(false)
  const close = useCallback(() => setAskOpen(false), [])
  return (
    <div className="flex h-[37px] max-w-full min-w-0 items-center gap-1 overflow-x-auto border-b border-l border-(--mutiny-border) px-2 [scrollbar-width:none]" data-testid="hosted-bar">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Model menu" title="Model menu"><Ellipsis /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel className="break-words">{data.modelName}</DropdownMenuLabel>
          {data.owner && <p className="px-2 pb-2 text-xs text-(--mutiny-muted)">Owned by {data.owner}</p>}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild><a href="/models">My models</a></DropdownMenuItem>
          {data.reconciliation && !activeCopy && <DropdownMenuItem onSelect={() => setReconcile(true)}><span>Reconcile another model</span> <UpdateCount destination={data.modelId} /></DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => setAskOpen(true)}>Ask AI</DropdownMenuItem>
          <DropdownMenuItem asChild><a href="/connect">Connect an assistant</a></DropdownMenuItem>
          <DropdownMenuItem asChild><a href={`/models/${encodeURIComponent(data.modelId)}/copy-access`}>Private copies</a></DropdownMenuItem>
          {data.quoteLabel && <DropdownMenuItem asChild><a href={`/quote?model=${encodeURIComponent(data.modelId)}`}>{data.quoteLabel}</a></DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {data.reviewsEnabled ? <Reviews dock={dock} model={model} onComparison={onComparison} activeCopy={activeCopy} router={host.router} modelId={data.modelId} modelName={data.modelName} userId={data.userId} onOpen={close} /> : null}
      {reconcile && !activeCopy && <Reconciliation destination={data.modelId} onComparison={onComparison} close={() => setReconcile(false)} />}
      {askOpen && <AskAiOverlay model={data} onClose={close} />}
    </div>
  )
}

/** Menus, selects and dialogs mount inside the Mutiny root so they wear its palette. */
function Overlays({ children }: { children: ReactNode }) {
  const root = useMutinyPortalContainer()
  return <PortalContainerProvider container={root}>{children}</PortalContainerProvider>
}

const mount = document.getElementById('app')
if (!mount) throw new Error('[mutinybim-web] the page has no #app element')

createRoot(mount).render(
  <StrictMode>
    <MutinyThemeProvider presentation="standalone" initialStudioPreset="mutiny" hostVars={mutinyToShadcnVars} colorSchemeAdapter={schemeAdapter} initialColorScheme={data.colorScheme} applyToDocument className="flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-(--mutiny-surface)" data-testid="mutiny-root">
      <TooltipProvider>
        <Overlays>
          <HostedEditor />
        </Overlays>
      </TooltipProvider>
      <Toaster />
    </MutinyThemeProvider>
  </StrictMode>,
)
