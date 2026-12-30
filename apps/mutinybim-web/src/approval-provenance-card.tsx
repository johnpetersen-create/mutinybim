/** @jsxRuntime automatic */
import type { ReactNode } from "react";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Separator } from "@permitzip/bim-ui";
import { formatAgentRunLine, formatChecksAndPreviews, formatReadSummary } from "@permitzip/bim-agent/provenance";
import type { ApprovalProvenance } from "./approval-provenance";

function shortHash(hash: string | null | undefined): string | null {
  if (!hash) return null;
  return hash.length > 24 ? `${hash.slice(0, 23)}…` : hash;
}

/**
 * "How the AI got here" card on the hosted approval page: script source
 * (folded, with digest matching its preview), server-observed checks and
 * previews, what it read, and the AI metadata (clearly labelled when
 * reported by an outside assistant rather than verified by MutinyBIM).
 *
 * Uses only @permitzip/bim-ui primitives and --mutiny-* theme tokens so light
 * and dark modes stay consistent.
 */
export function ApprovalProvenanceCard({ provenance }: { readonly provenance: ApprovalProvenance }) {
  const { trail, agentRun } = provenance;
  const checksLine = formatChecksAndPreviews(trail);
  const readLine = formatReadSummary(trail.read);
  const aiLine = agentRun ? formatAgentRunLine(agentRun) : null;
  const script = trail.script;
  const scriptHash = shortHash(script?.digest);
  const matchesPreview = !!script?.outputHash && script.outputHash === trail.previews.outputHash;
  const sections: { readonly key: string; readonly node: ReactNode }[] = [];

  if (script?.source || scriptHash) {
    sections.push({
      key: "script",
      node: (
        <section className="flex flex-col gap-1.5" data-testid="approval-provenance-script">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span>Script</span>
            {scriptHash ? <Badge variant="outline">{scriptHash}</Badge> : null}
            {matchesPreview ? <Badge variant="secondary">Matches preview</Badge> : null}
          </div>
          {script?.source ? (
            <details className="min-w-0 text-sm text-(--mutiny-muted)">
              <summary className="cursor-pointer py-1 font-medium text-(--mutiny-ink)">Show script source</summary>
              <p>The digest covers the original script. This view may hide sensitive text or shorten long scripts.</p>
              <pre
                className="mt-1.5 max-h-80 overflow-auto rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-canvas) p-3 text-xs/relaxed whitespace-pre-wrap text-(--mutiny-ink)"
                aria-label="Script source"
              >
                <code>{script.source}</code>
              </pre>
            </details>
          ) : (
            <p className="text-xs/relaxed text-(--mutiny-muted)">Script source omitted.</p>
          )}
        </section>
      ),
    });
  }

  if (checksLine) {
    sections.push({
      key: "checks",
      node: (
        <section className="flex flex-col gap-1" data-testid="approval-provenance-checks">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span>Checks and previews</span>
            {trail.checks.failed > 0 ? (
              <Badge variant="destructive">{trail.checks.failed} failed</Badge>
            ) : trail.checks.total > 0 ? (
              <Badge variant="secondary">Checks passed</Badge>
            ) : null}
            {trail.previews.lastFindings !== null ? (
              <Badge variant={trail.previews.lastFindings > 0 ? "destructive" : "outline"}>
                {trail.previews.lastFindings} finding{trail.previews.lastFindings === 1 ? "" : "s"}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs/relaxed break-words text-(--mutiny-muted)">{checksLine}</p>
        </section>
      ),
    });
  }

  if (readLine) {
    sections.push({
      key: "read",
      node: (
        <section className="flex flex-col gap-1" data-testid="approval-provenance-read">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span>Read</span>
            {trail.read.queriedCount > 0 ? (
              <Badge variant="outline">
                {trail.read.queriedCount} element{trail.read.queriedCount === 1 ? "" : "s"}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs/relaxed break-words text-(--mutiny-muted)">{readLine}</p>
        </section>
      ),
    });
  }

  if (agentRun && aiLine) {
    sections.push({
      key: "ai",
      node: (
        <section className="flex flex-col gap-1" data-testid="approval-provenance-ai">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span>AI</span>
            <Badge variant={agentRun.verified ? "secondary" : "outline"}>
              {agentRun.verified ? "Verified by MutinyBIM" : "Reported by the assistant, not checked"}
            </Badge>
            {agentRun.cost.usd === null ? (
              <Badge variant="outline">Unpriced</Badge>
            ) : (
              <Badge variant="outline">${agentRun.cost.usd.toFixed(4)}</Badge>
            )}
          </div>
          <p className="text-xs/relaxed break-words text-(--mutiny-muted)">{aiLine}</p>
        </section>
      ),
    });
  }

  if (sections.length === 0) return null;

  return (
    <Card data-testid="approval-provenance" aria-label="How the AI got here">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span>How the AI got here</span>
          {agentRun && !agentRun.verified ? (
            <Badge variant="outline">AI details not checked</Badge>
          ) : null}
        </CardTitle>
        <CardDescription>
          Script, checks, previews and reads observed by MutinyBIM in this session.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {sections.map((section, i) => (
          <div key={section.key} className="flex flex-col gap-3">
            {i > 0 ? <Separator /> : null}
            {section.node}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
