/**
 * Pure evidence.json handling for the ShotVerdict VS Code extension.
 * No `vscode` import here, so this file is unit-tested with plain
 * `node --test` (see test/evidence.test.mjs).
 *
 * evidence.json is written by `shotverdict check` (report dir,
 * default `shotverdict-report/`): { tool, version, target, summary,
 * renders, findings: [{ id, check, severity, selector, message,
 * measured, fixHint, suggestedFix?, route, viewport, theme, ... }] }.
 */

export type Severity = 'error' | 'warn' | 'info';

export interface EvidenceFinding {
  id: string;
  check: string;
  severity: Severity;
  selector: string;
  message: string;
  measured: Record<string, number | string>;
  fixHint: string;
  route: string;
  routeName?: string;
  viewport: { name: string; width: number; height: number };
  theme: string;
  expansionPercent?: number;
  fontScale?: number;
  scenario?: string;
  stressScript?: string;
  reducedMotion?: boolean;
  screenshot?: string;
  baselined?: boolean;
  plugin?: string;
  confidence?: string;
  source?: string;
  suggestedFix?: { css?: string; diff?: string; note?: string };
}

export interface EvidenceSummary {
  routes: number;
  renders: number;
  errors: number;
  warnings: number;
  infos: number;
  incomplete: number;
  byCheck: Record<string, number>;
}

export interface Evidence {
  tool?: string;
  version?: string;
  generatedAt?: string;
  target?: string;
  plugins?: Array<{ name: string; label?: string; description?: string }>;
  summary: EvidenceSummary;
  findings: EvidenceFinding[];
  incompleteRenders: Array<{ route: string; reason: string }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asSeverity(value: unknown): Severity {
  return value === 'error' || value === 'info' ? value : 'warn';
}

/** Parse an evidence.json document; throws with a readable reason. */
export function parseEvidence(text: string): Evidence {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`evidence.json is not valid JSON: ${(err as Error).message}`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.findings)) {
    throw new Error(
      'evidence.json does not look like ShotVerdict evidence (no "findings" array). ' +
        'Run "ShotVerdict: Run on URL" to generate one.'
    );
  }
  const findings: EvidenceFinding[] = parsed.findings
    .filter(isRecord)
    .map((raw, index) => {
      const viewport = isRecord(raw.viewport) ? raw.viewport : {};
      const measured: Record<string, number | string> = {};
      if (isRecord(raw.measured)) {
        for (const [key, value] of Object.entries(raw.measured)) {
          if (typeof value === 'number' || typeof value === 'string') measured[key] = value;
        }
      }
      return {
        id: typeof raw.id === 'string' ? raw.id : `f${index + 1}`,
        check: typeof raw.check === 'string' ? raw.check : 'unknown-check',
        severity: asSeverity(raw.severity),
        selector: typeof raw.selector === 'string' ? raw.selector : 'document',
        message: typeof raw.message === 'string' ? raw.message : '',
        measured,
        fixHint: typeof raw.fixHint === 'string' ? raw.fixHint : '',
        route: typeof raw.route === 'string' ? raw.route : '',
        routeName: typeof raw.routeName === 'string' ? raw.routeName : undefined,
        viewport: {
          name: typeof viewport.name === 'string' ? viewport.name : 'viewport',
          width: typeof viewport.width === 'number' ? viewport.width : 0,
          height: typeof viewport.height === 'number' ? viewport.height : 0,
        },
        theme: typeof raw.theme === 'string' ? raw.theme : 'light',
        expansionPercent:
          typeof raw.expansionPercent === 'number' ? raw.expansionPercent : undefined,
        fontScale: typeof raw.fontScale === 'number' ? raw.fontScale : undefined,
        scenario: typeof raw.scenario === 'string' ? raw.scenario : undefined,
        stressScript: typeof raw.stressScript === 'string' ? raw.stressScript : undefined,
        reducedMotion: raw.reducedMotion === true ? true : undefined,
        screenshot: typeof raw.screenshot === 'string' ? raw.screenshot : undefined,
        baselined: typeof raw.baselined === 'boolean' ? raw.baselined : undefined,
        plugin: typeof raw.plugin === 'string' ? raw.plugin : undefined,
        confidence: typeof raw.confidence === 'string' ? raw.confidence : undefined,
        source: typeof raw.source === 'string' ? raw.source : undefined,
        suggestedFix: isRecord(raw.suggestedFix)
          ? {
              css: typeof raw.suggestedFix.css === 'string' ? raw.suggestedFix.css : undefined,
              diff: typeof raw.suggestedFix.diff === 'string' ? raw.suggestedFix.diff : undefined,
              note: typeof raw.suggestedFix.note === 'string' ? raw.suggestedFix.note : undefined,
            }
          : undefined,
      };
    });
  const summaryRaw = isRecord(parsed.summary) ? parsed.summary : {};
  const num = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const renders = Array.isArray(parsed.renders) ? parsed.renders.filter(isRecord) : [];
  return {
    tool: typeof parsed.tool === 'string' ? parsed.tool : undefined,
    version: typeof parsed.version === 'string' ? parsed.version : undefined,
    generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : undefined,
    target: typeof parsed.target === 'string' ? parsed.target : undefined,
    plugins: Array.isArray(parsed.plugins)
      ? parsed.plugins.filter(isRecord).map((p) => ({
          name: String(p.name || ''),
          label: typeof p.label === 'string' ? p.label : undefined,
          description: typeof p.description === 'string' ? p.description : undefined,
        }))
      : undefined,
    summary: {
      routes: num(summaryRaw.routes, 0),
      renders: num(summaryRaw.renders, renders.length),
      errors: num(summaryRaw.errors, findings.filter((f) => f.severity === 'error').length),
      warnings: num(summaryRaw.warnings, findings.filter((f) => f.severity === 'warn').length),
      infos: num(summaryRaw.infos, findings.filter((f) => f.severity === 'info').length),
      incomplete: num(summaryRaw.incomplete, renders.filter((r) => r.incomplete).length),
      byCheck: isRecord(summaryRaw.byCheck)
        ? Object.fromEntries(
            Object.entries(summaryRaw.byCheck).filter(
              (entry): entry is [string, number] => typeof entry[1] === 'number'
            )
          )
        : {},
    },
    findings,
    incompleteRenders: renders
      .filter((r) => typeof r.incomplete === 'string' && r.incomplete)
      .map((r) => ({ route: String(r.route || ''), reason: String(r.incomplete) })),
  };
}

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

export interface RouteGroup {
  route: string;
  routeName?: string;
  errors: number;
  warnings: number;
  infos: number;
  findings: EvidenceFinding[];
}

/** Group findings by route (errors first inside each route). */
export function groupByRoute(findings: EvidenceFinding[]): RouteGroup[] {
  const groups = new Map<string, RouteGroup>();
  for (const finding of findings) {
    const key = finding.routeName ? `${finding.routeName}\n${finding.route}` : finding.route;
    let group = groups.get(key);
    if (!group) {
      group = {
        route: finding.route,
        routeName: finding.routeName,
        errors: 0,
        warnings: 0,
        infos: 0,
        findings: [],
      };
      groups.set(key, group);
    }
    group.findings.push(finding);
    if (finding.severity === 'error') group.errors += 1;
    else if (finding.severity === 'warn') group.warnings += 1;
    else group.infos += 1;
  }
  for (const group of groups.values()) {
    group.findings.sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
        a.check.localeCompare(b.check) ||
        a.selector.localeCompare(b.selector)
    );
  }
  return [...groups.values()].sort(
    (a, b) => b.errors - a.errors || b.warnings - a.warnings || a.route.localeCompare(b.route)
  );
}

/** One-line render label: "phone 390x844 · light · scenario "menu"". */
export function renderLabel(finding: EvidenceFinding): string {
  const parts = [
    `${finding.viewport.name} ${finding.viewport.width}x${finding.viewport.height}`,
    `${finding.theme} theme`,
  ];
  if (finding.expansionPercent) parts.push(`+${finding.expansionPercent}% text expansion`);
  if (finding.fontScale) parts.push(`font scale ${finding.fontScale}%`);
  if (finding.scenario) parts.push(`scenario "${finding.scenario}"`);
  if (finding.stressScript) parts.push(`script stress ${finding.stressScript}`);
  if (finding.reducedMotion) parts.push('reduced motion');
  if (finding.baselined) parts.push('baselined');
  return parts.join(' · ');
}

/** Markdown detail document for one finding (click in the tree). */
export function findingMarkdown(finding: EvidenceFinding, label?: string): string {
  const lines: string[] = [
    `# ${label || finding.check} (${finding.severity})`,
    '',
    `- Check: \`${finding.check}\`${finding.plugin ? ` (custom check, plugin \`${finding.plugin}\`)` : ''}`,
    `- Route: ${finding.routeName ? `${finding.routeName} — ` : ''}${finding.route}`,
    `- Render: ${renderLabel(finding)}`,
    `- Selector: \`${finding.selector}\``,
  ];
  if (finding.confidence || finding.source) {
    lines.push(
      `- Confidence: ${finding.confidence || '—'} · Source: ${finding.source || '—'}`
    );
  }
  lines.push('', finding.message, '');
  const measured = Object.entries(finding.measured);
  if (measured.length > 0) {
    lines.push('## Measured', '', '| | |', '|---|---|');
    for (const [key, value] of measured) lines.push(`| ${key} | ${value} |`);
    lines.push('');
  }
  if (finding.fixHint) lines.push('## Fix', '', finding.fixHint, '');
  const fix = finding.suggestedFix;
  if (fix && (fix.css || fix.diff)) {
    lines.push('## Suggested fix (review before applying)', '', '```', fix.css || fix.diff || '', '```', '');
    if (fix.note) lines.push(fix.note, '');
  }
  if (finding.screenshot) {
    lines.push(`Screenshot crop: \`${finding.screenshot}\` (in the report directory).`, '');
  }
  return lines.join('\n');
}

/**
 * CLI invocation for "Run on URL". `command` is the configured
 * executable (default "npx"); when it is npx the package name is
 * inserted, otherwise the command is assumed to be shotverdict
 * itself (e.g. a local build: node /path/to/dist/cli.js via
 * command "node" + argsPrefix ["/path/to/dist/cli.js"]).
 */
export function buildCliArgs(options: {
  command: string;
  argsPrefix?: string[];
  url: string;
  outputDir: string;
  failOn?: string;
  extraArgs?: string[];
}): { command: string; args: string[] } {
  const args: string[] = [...(options.argsPrefix || [])];
  const base = options.command.split(/[\\/]/).pop()?.toLowerCase() || '';
  if (base === 'npx' || base === 'npx.cmd') args.push('shotverdict');
  args.push('check', options.url, '--out', options.outputDir);
  if (options.failOn && options.failOn !== 'error') {
    args.push('--fail-on', options.failOn);
  }
  if (options.extraArgs) args.push(...options.extraArgs);
  return { command: options.command, args };
}

/** Normalise a user-typed URL: "localhost:3000" -> "http://localhost:3000". */
export function normalizeUrl(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const url = new URL(withScheme);
    return url.hostname ? withScheme : undefined;
  } catch {
    return undefined;
  }
}
