'use client'

import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Search, ShieldCheck } from 'lucide-react'
import type { Command, ModelState } from '@permitzip/bim-kernel'
import { withModelStatePacks } from '@permitzip/bim-kernel/packs'
import {
  ALL_RULES,
  DEFAULT_LINT_CONFIG,
  activeLintRules,
  effectiveLintConfig,
  inspectLintRules,
  planRuleSettings,
  resolveRuleConfig,
  ruleParamProblem,
  ruleSettingSources,
  storedRuleOverrides,
  type LintConfig,
  type RuleConfigEntry,
  type RuleOverride,
  type RuleOverrideMap,
  type RuleParamEntry,
  type RuleParamValue,
  type RuleSettingPatch,
  type RuleSettingSource,
  type Severity,
} from '@permitzip/bim-lint'
import { Badge, Button, FieldHint, Label, NativeSelect, Switch, Textarea } from '@permitzip/bim-ui'
import { Input } from '../../ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemHeader, ItemTitle } from '../../ui/item'

/**
 * Inspectable active lint rules panel inside CoordinationPane: every rule, its
 * source (Kernel vs Add-on), the severity and parameter values in force, which
 * layer set them (the firm's or the project's record in the model, or this
 * session), and a Strict Provenance Enforcement policy toggle.
 *
 * Opening a rule sets it for the project: off or on, its severity and each
 * parameter it declares. That is one edit to the model's project record
 * (`save_catalog_entry`, the same record `checks.configureRules` stages), so
 * it is one undo and everyone who opens the model checks with it. The row's
 * switch stays this session's own skip.
 */

const SEVERITY_VARIANT = { error: 'destructive', warning: 'secondary', info: 'outline' } as const
const SEVERITIES: readonly Severity[] = ['error', 'warning', 'info']
const SOURCE_LABEL: Readonly<Record<RuleSettingSource, string>> = { firm: 'Firm', project: 'Project', session: 'Session' }

export interface LintRulesPanelProps {
  readonly config: LintConfig & { readonly rule_overrides?: RuleOverrideMap }
  readonly onConfigChange: (next: LintConfig) => void
  readonly model: ModelState | null
  /** Optional explicit callback when the engineer toggles strict provenance enforcement. */
  readonly onToggleStrictProvenance?: (enabled: boolean) => void
  /** Submits an edit to the open model: strict provenance, and the project's rule settings. Absent: the rules are read-only. */
  readonly submit?: (command: Command, undoLabel: string) => string | null
  readonly canEdit?: boolean
  readonly blockedReason?: string
  /**
   * Why this person can't change the project's rule settings: only a model
   * manager may. The rules stay readable and the session's own switch still
   * works; the project fields are read-only with this note.
   */
  readonly manageBlocked?: string | null
}

function valueText(value: RuleParamValue): string {
  return Array.isArray(value) ? value.join(', ') : String(value)
}

function formatParams(params: RuleConfigEntry['params']): string {
  return Object.entries(params)
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(',') : String(v)}`)
    .join(', ')
}

/** What a person typed for a parameter, as the value to store; a reason in words when it can't be one. */
function readParam(param: RuleParamEntry, text: string): { readonly value: RuleParamValue } | { readonly problem: string } {
  const trimmed = text.trim()
  let value: RuleParamValue
  if (param.type === 'number') {
    if (trimmed === '' || Number.isNaN(Number(trimmed))) return { problem: `${param.name} is a number${param.unit ? ` in ${param.unit}` : ''}` }
    value = Number(trimmed)
  } else if (param.type === 'string_list') {
    value = trimmed === '' ? [] : trimmed.split(',').map((part) => part.trim()).filter((part) => part !== '')
  } else {
    value = trimmed
  }
  const problem = ruleParamProblem(param.name, param, value)
  return problem ? { problem } : { value }
}

interface RuleSettingsEditorProps {
  readonly entry: RuleConfigEntry
  readonly sessionParams: RuleOverride['params']
  /** What the project's record sets on this rule now. */
  readonly project: RuleOverride | undefined
  readonly disabled: boolean
  readonly disabledReason: string | undefined
  /** Saves a change to the project's record; the refusal in words, or null. */
  readonly save: (patch: RuleSettingPatch | null, undoLabel: string) => string | null
}

function RuleSettingsEditor({ entry, sessionParams, project, disabled, disabledReason, save }: RuleSettingsEditorProps) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({})
  const [problem, setProblem] = useState<string | null>(null)
  // The reason starts empty every time: a saved one is shown, never reused for a new setting.
  const [noteDraft, setNoteDraft] = useState('')
  const id = (part: string) => `lint-rule-${entry.id}-${part}`
  const title = disabled ? disabledReason : undefined

  const run = (patch: RuleSettingPatch | null, undoLabel: string): boolean => {
    if (disabled) return false
    const refusal = save(patch, undoLabel)
    setProblem(refusal)
    return refusal === null
  }
  /** A change to whether the rule runs or how serious it is carries the reason typed now, or none. */
  const runDeparture = (patch: RuleSettingPatch, undoLabel: string) => {
    const note = noteDraft.trim()
    if (run({ ...patch, ...(note ? { note } : {}) }, undoLabel)) setNoteDraft('')
  }

  const commitParam = (param: RuleParamEntry) => {
    const text = drafts[param.name]
    if (text === undefined) return
    const read = readParam(param, text)
    if ('problem' in read) {
      setProblem(read.problem)
      return
    }
    // The planner compares with the saved project layer, even if a session masks it.
    if (run({ params: { [param.name]: read.value } }, `Set ${entry.id} ${param.name}`)) setDrafts(({ [param.name]: _done, ...rest }) => rest)
  }

  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-(--mutiny-border) pt-2" data-testid={`lint-rule-settings-${entry.id}`}>
      <p className="text-[11px] text-(--mutiny-muted)">
        Project settings are saved in the model. Session overrides still apply until the session ends.
      </p>
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={id('severity')} className="text-xs">Severity</Label>
          <NativeSelect
            id={id('severity')}
            className="h-8 text-xs"
            value={project?.severity ?? ''}
            disabled={disabled}
            title={title}
            onChange={(e) => {
              const next = e.target.value
              runDeparture({ severity: next === '' ? null : (next as Severity) }, `Set ${entry.id} severity`)
            }}
            data-testid={`lint-rule-severity-${entry.id}`}
          >
            <option value="">As shipped ({entry.defaultSeverity})</option>
            {SEVERITIES.map((severity) => (
              <option key={severity} value={severity}>{severity}</option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={id('enabled')} className="text-xs">Runs</Label>
          <NativeSelect
            id={id('enabled')}
            className="h-8 text-xs"
            value={project?.enabled === undefined ? '' : project.enabled ? 'on' : 'off'}
            disabled={disabled}
            title={title}
            onChange={(e) => {
              const next = e.target.value
              runDeparture({ enabled: next === '' ? null : next === 'on' }, next === 'off' ? `Turn ${entry.id} off for the project` : `Turn ${entry.id} on for the project`)
            }}
            data-testid={`lint-rule-enabled-${entry.id}`}
          >
            <option value="">As the check says</option>
            <option value="off">Off for this project</option>
            <option value="on">On (over the firm&rsquo;s off)</option>
          </NativeSelect>
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={id('note')} className="text-xs">Reason</Label>
        <Textarea
          id={id('note')}
          className="min-h-14 text-xs"
          maxLength={240}
          value={noteDraft}
          disabled={disabled}
          title={title}
          placeholder="The approval, variance or standard that allows it"
          onChange={(e) => setNoteDraft(e.target.value)}
          data-testid={`lint-rule-note-${entry.id}`}
        />
        <FieldHint className="text-[11px]">
          Needed to turn off or lower a rule that cites a code clause. Type it before you change Severity or Runs.
        </FieldHint>
        {project?.note ? (
          <p className="text-[11px] text-(--mutiny-muted)" data-testid={`lint-rule-saved-note-${entry.id}`}>
            Saved reason: {project.note}
          </p>
        ) : null}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || project === undefined || noteDraft.trim() === ''}
            title={title ?? (project === undefined ? 'Set this rule for the project first' : undefined)}
            onClick={() => {
              const note = noteDraft.trim()
              if (run({ note }, `Set the reason for ${entry.id}`)) setNoteDraft('')
            }}
            data-testid={`lint-rule-note-save-${entry.id}`}
          >
            Save reason
          </Button>
        </div>
      </div>

      {entry.parameters.length === 0 ? (
        <p className="text-[11px] text-(--mutiny-muted)" data-testid={`lint-rule-no-params-${entry.id}`}>This rule has no parameters to set.</p>
      ) : (
        entry.parameters.map((param) => {
          const projectValue = project?.params?.[param.name]
          const sessionValue = sessionParams?.[param.name]
          return (
            <div key={param.name} className="flex min-w-0 flex-col gap-1" data-testid={`lint-rule-param-${entry.id}-${param.name}`}>
              <div className="flex flex-wrap items-center gap-1.5">
                <Label htmlFor={id(`param-${param.name}`)} className="font-mono text-xs">{param.name}</Label>
                {param.unit ? <Badge variant="outline" className="text-[10px]">{param.unit}</Badge> : null}
                {projectValue !== undefined ? <Badge variant="default" className="text-[10px]">Project</Badge> : param.overridden ? <Badge variant="secondary" className="text-[10px]">Firm</Badge> : null}
                {sessionValue !== undefined && !ruleParamProblem(param.name, param, sessionValue) ? (
                  <span className="break-all text-[11px] text-(--mutiny-muted)">Session uses {valueText(sessionValue) || 'none'}</span>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5">
                {param.type === 'boolean' ? (
                  <Switch
                    id={id(`param-${param.name}`)}
                    checked={param.value === true}
                    disabled={disabled}
                    title={title}
                    aria-label={`${entry.id} ${param.name}`}
                    onCheckedChange={(checked) => run({ params: { [param.name]: checked } }, `Set ${entry.id} ${param.name}`)}
                    data-testid={`lint-rule-param-input-${entry.id}-${param.name}`}
                  />
                ) : param.type === 'string' && param.options ? (
                  <NativeSelect
                    id={id(`param-${param.name}`)}
                    className="h-8 text-xs"
                    value={String(param.value)}
                    disabled={disabled}
                    title={title}
                    onChange={(e) => run({ params: { [param.name]: e.target.value } }, `Set ${entry.id} ${param.name}`)}
                    data-testid={`lint-rule-param-input-${entry.id}-${param.name}`}
                  >
                    {param.options.map((option) => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </NativeSelect>
                ) : (
                  <Input
                    id={id(`param-${param.name}`)}
                    className="h-8 text-xs"
                    inputMode={param.type === 'number' ? 'decimal' : 'text'}
                    value={drafts[param.name] ?? valueText(param.value)}
                    disabled={disabled}
                    title={title}
                    placeholder={param.type === 'string_list' ? 'Words separated by commas' : undefined}
                    onChange={(e) => setDrafts((d) => ({ ...d, [param.name]: e.target.value }))}
                    onBlur={() => commitParam(param)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitParam(param)
                    }}
                    data-testid={`lint-rule-param-input-${entry.id}-${param.name}`}
                  />
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled || projectValue === undefined}
                  title={title ?? 'Remove the project’s value'}
                  onClick={() => {
                    setDrafts(({ [param.name]: _done, ...rest }) => rest)
                    run({ params: { [param.name]: null } }, `Reset ${entry.id} ${param.name}`)
                  }}
                  data-testid={`lint-rule-param-reset-${entry.id}-${param.name}`}
                >
                  Reset
                </Button>
              </div>
              <FieldHint className="text-[11px]">
                {param.description} Default {valueText(param.default) || 'none'}{param.unit ? ` ${param.unit}` : ''}
                {param.min !== undefined || param.max !== undefined ? `; ${param.min ?? '…'} to ${param.max ?? '…'}` : ''}.
              </FieldHint>
            </div>
          )
        })
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || project === undefined}
          title={title}
          onClick={() => {
            setDrafts({})
            run(null, `Reset ${entry.id} for the project`)
          }}
          data-testid={`lint-rule-reset-${entry.id}`}
        >
          Reset this rule for the project
        </Button>
        {problem ? (
          <p className="text-xs text-(--mutiny-danger)" role="alert" data-testid={`lint-rule-problem-${entry.id}`}>
            {problem}
          </p>
        ) : null}
      </div>
    </div>
  )
}

export function LintRulesPanel({
  config,
  onConfigChange,
  model,
  onToggleStrictProvenance,
  submit,
  canEdit = true,
  blockedReason,
  manageBlocked = null,
}: LintRulesPanelProps) {
  const [query, setQuery] = useState('')
  const [localStrict, setLocalStrict] = useState<boolean | null>(null)
  const [strictError, setStrictError] = useState<string | null>(null)
  const [openRule, setOpenRule] = useState<string | null>(null)

  const modelStrict = model?.settings.strictProvenance === true
  useEffect(() => {
    setLocalStrict(null)
  }, [modelStrict])

  const strictProvenance = localStrict ?? modelStrict

  const rules = useMemo(() => (model ? withModelStatePacks(model, () => activeLintRules()) : activeLintRules()), [model])
  // What a check of this model runs: the model's firm and project records under this session's settings.
  const effective = useMemo(() => model ? effectiveLintConfig(model, config) : config, [model, config])
  const entries = useMemo(() => {
    const builtinIds = new Set(ALL_RULES.map((r) => r.id))
    return inspectLintRules(rules, effective, builtinIds, ruleSettingSources(model, config))
  }, [rules, model, config, effective])
  const projectSettings = useMemo(() => (model ? storedRuleOverrides(model).project : {}), [model])
  // The summary shows the active session. Edit the stored project values,
  // including their inherited firm or default values when a field is unset.
  const projectEntry = useMemo(() => {
    if (!model || !openRule) return null
    const rule = rules.find((r) => r.id === openRule)
    return rule ? resolveRuleConfig(rule, effectiveLintConfig(model, DEFAULT_LINT_CONFIG)) : null
  }, [model, openRule, rules])
  const canSetProject = canEdit && manageBlocked === null && submit !== undefined && model !== null
  const projectBlocked = !canEdit ? blockedReason : manageBlocked !== null ? manageBlocked : submit === undefined || model === null ? 'Open a model you can edit to set rules for the project' : undefined

  const saveProjectRule = (ruleId: string, patch: RuleSettingPatch | null, undoLabel: string): string | null => {
    if (!model || !submit) return 'Open a model you can edit to set rules for the project'
    const plan = planRuleSettings(model, rules, { layer: 'Project', rules: { [ruleId]: patch } })
    if (!plan.ok) return plan.problem
    if (!plan.entry) return null
    return submit({ type: 'save_catalog_entry', entry: plan.entry }, undoLabel)
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return entries
    return entries.filter(
      (e) =>
        e.id.toLowerCase().includes(q) ||
        e.title.toLowerCase().includes(q) ||
        e.pack.toLowerCase().includes(q) ||
        e.source.includes(q),
    )
  }, [entries, query])

  const activeCount = entries.filter((e) => e.enabled).length
  const kernelCount = entries.filter((e) => e.source === 'kernel').length
  const addonCount = entries.length - kernelCount
  const overrideCount = entries.filter((e) => e.hasOverride || config.disabled_rules.includes(e.id)).length
  const projectCount = Object.keys(projectSettings).length

  const toggleRule = (ruleId: string, nextEnabled: boolean) => {
    const nextDisabled = nextEnabled
      ? config.disabled_rules.filter((id) => id !== ruleId)
      : [...new Set([...config.disabled_rules, ruleId])]
    onConfigChange({ ...config, disabled_rules: nextDisabled })
  }

  const handleToggleStrict = (next: boolean) => {
    setStrictError(null)
    if (onToggleStrictProvenance) {
      setLocalStrict(next)
      onToggleStrictProvenance(next)
      return
    }
    if (submit) {
      const refusal = submit(
        { type: 'set_strict_provenance', enabled: next },
        next ? 'Enable strict provenance enforcement' : 'Disable strict provenance enforcement',
      )
      if (refusal) {
        setStrictError(refusal)
        return
      }
      setLocalStrict(next)
      return
    }
    setLocalStrict(next)
  }

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Configured lint rules" data-testid="lint-rules-panel">
      <div
        className={`flex items-start justify-between gap-3 rounded-(--mutiny-radius) border border-(--mutiny-border) p-2.5 ${
          strictProvenance ? 'border-(--mutiny-accent) bg-(--mutiny-subtle)' : 'bg-(--mutiny-subtle)'
        }`}
        data-testid="strict-provenance-row"
        data-strict-active={strictProvenance ? 'true' : 'false'}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <ShieldCheck className={`size-3.5 ${strictProvenance ? 'text-(--mutiny-text)' : 'text-(--mutiny-muted)'}`} aria-hidden />
            <span className="text-xs font-medium">Strict provenance enforcement</span>
            <Badge variant={strictProvenance ? 'default' : 'outline'} data-testid="strict-provenance-status">
              {strictProvenance ? 'On' : 'Off'}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-(--mutiny-muted)">
            {strictProvenance
              ? 'Active: edits to elements or systems governed by an active decision require superseding or explicitly overriding that determination.'
              : 'Refuse edits to elements or systems governed by an active decision unless the edit supersedes or explicitly overrides it.'}
          </p>
          {strictError ? (
            <p className="mt-1 text-xs text-(--mutiny-danger)" role="alert">
              {strictError}
            </p>
          ) : null}
        </div>
        <Switch
          checked={strictProvenance}
          disabled={!canEdit}
          aria-label="Strict provenance enforcement"
          title={!canEdit && blockedReason ? blockedReason : 'Toggle strict provenance enforcement'}
          onCheckedChange={handleToggleStrict}
          data-testid="strict-provenance-toggle"
        />
      </div>

      {manageBlocked !== null ? (
        <p className="rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-subtle) p-2 text-xs text-(--mutiny-text)" role="note" data-testid="lint-rules-manager-only">
          {manageBlocked}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="lint-rules-summary">
        <Badge variant="secondary">
          {activeCount} / {entries.length} active
        </Badge>
        <Badge variant="outline">{kernelCount} kernel</Badge>
        <Badge variant="outline">{addonCount} add-on</Badge>
        {overrideCount > 0 ? <Badge variant="default">{overrideCount} overridden</Badge> : null}
        {projectCount > 0 ? <Badge variant="secondary" data-testid="lint-rules-project-count">{projectCount} set for the project</Badge> : null}
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-(--mutiny-muted)" aria-hidden />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter rules by id, pack, or source…"
          aria-label="Filter lint rules"
          className="h-8 pl-8 text-xs"
          data-testid="lint-rules-filter"
        />
      </div>

      <ItemGroup className="max-h-80 gap-1.5 overflow-y-auto pr-1" data-testid="lint-rules-list">
        {filtered.map((entry) => {
          const sessionParams = config.rule_overrides?.[entry.id]?.params
          const setParams = Object.fromEntries(entry.parameters.filter((p) => p.overridden || sessionParams?.[p.name] !== undefined).map((p) => [p.name, p.value]))
          const undeclared = Object.fromEntries(Object.entries(entry.params).filter(([name]) => !entry.parameters.some((p) => p.name === name)))
          const paramsText = formatParams({ ...setParams, ...undeclared })
          const isDisabledOverride = !entry.enabled && config.disabled_rules.includes(entry.id)
          // A skip can only toggle a rule the current rule set would otherwise run.
          const switchBlocked = config.rule_overrides?.[entry.id]?.enabled !== undefined
            ? 'The session has an explicit setting for this rule'
            : !entry.inRuleset
              ? 'The current rule set does not include this rule'
              : effective.rule_overrides?.[entry.id]?.enabled === false
                ? projectBlocked ?? 'Open Settings to turn this rule on for the project'
                : undefined
          const showOverrideBadge = entry.hasOverride || isDisabledOverride
          const open = openRule === entry.id
          return (
            <Item
              key={entry.id}
              variant={entry.enabled ? 'outline' : 'muted'}
              size="sm"
              data-testid={`lint-rule-row-${entry.id}`}
              data-source={entry.source}
              data-enabled={entry.enabled ? 'true' : 'false'}
            >
              <ItemHeader className="min-w-0 flex-wrap gap-1.5">
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <ItemTitle className="font-mono text-xs">{entry.id}</ItemTitle>
                  <Badge variant={entry.source === 'kernel' ? 'outline' : 'secondary'} className="text-[10px]">
                    {entry.source === 'kernel' ? 'Kernel' : `Add-on · ${entry.pack}`}
                  </Badge>
                  <Badge variant={SEVERITY_VARIANT[entry.severity]} className="text-[10px]">
                    {entry.severity}
                  </Badge>
                  {showOverrideBadge ? (
                    <Badge variant="default" className="text-[10px]" data-testid={`lint-rule-override-${entry.id}`}>
                      {isDisabledOverride ? 'Disabled' : !entry.enabled && entry.inRuleset ? 'Off' : entry.severity !== entry.defaultSeverity ? `Severity: ${entry.severity}` : 'Overridden'}
                    </Badge>
                  ) : null}
                  {(entry.setBy ?? []).map((source) => (
                    <Badge key={source} variant="outline" className="text-[10px]" data-testid={`lint-rule-set-by-${entry.id}-${source}`}>
                      {SOURCE_LABEL[source]}
                    </Badge>
                  ))}
                </span>
                <ItemActions className="ml-auto">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-expanded={open}
                    aria-controls={`lint-rule-settings-${entry.id}`}
                    onClick={() => setOpenRule(open ? null : entry.id)}
                    data-testid={`lint-rule-edit-${entry.id}`}
                  >
                    {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                    Settings
                  </Button>
                  <Switch
                    checked={entry.enabled}
                    disabled={switchBlocked !== undefined}
                    title={switchBlocked}
                    aria-label={`Enable rule ${entry.id}`}
                    onCheckedChange={(checked) => toggleRule(entry.id, checked)}
                    data-testid={`lint-rule-switch-${entry.id}`}
                  />
                </ItemActions>
              </ItemHeader>
              <ItemContent className="min-w-0 basis-full">
                <ItemDescription className="line-clamp-none text-xs">{entry.title}</ItemDescription>
                {paramsText ? (
                  <p className="mt-0.5 font-mono text-[11px] text-(--mutiny-muted)" data-testid={`lint-rule-params-${entry.id}`}>
                    {sessionParams ? 'In this session' : 'Overrides'}: {paramsText}
                  </p>
                ) : null}
                {open ? (
                  <div id={`lint-rule-settings-${entry.id}`}>
                    {/* Discard a pending draft on a role change. Disabling a focused input can fire its save-on-blur. */}
                    <RuleSettingsEditor
                      key={canSetProject ? 'manage' : 'read'}
                      entry={projectEntry ?? entry}
                      sessionParams={sessionParams}
                      project={projectSettings[entry.id]}
                      disabled={!canSetProject}
                      disabledReason={projectBlocked}
                      save={(patch, undoLabel) => saveProjectRule(entry.id, patch, undoLabel)}
                    />
                  </div>
                ) : null}
              </ItemContent>
            </Item>
          )
        })}
        {filtered.length === 0 ? (
          <p className="px-2 py-3 text-xs text-(--mutiny-muted)">No configured rules match &ldquo;{query}&rdquo;.</p>
        ) : null}
      </ItemGroup>
    </section>
  )
}
