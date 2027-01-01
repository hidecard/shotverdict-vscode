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

/** Pinned CLI version for the npx fallback: never @latest. */
export const PINNED_CLI_VERSION = '3.0.0';

// ------------------------------------------------------------------
// Secret redaction (v0.1.1): URLs with credentials/tokens must not
// reach the output channel, status bar, tree, or stored state.
// Mirrors the CLI's redact.ts (evidence is already redacted there;
// this covers user-typed URLs and older evidence files).
// ------------------------------------------------------------------

const SENSITIVE_PARAMS = new Set([
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'authtoken', 'apikey',
  'key', 'secret', 'clientsecret', 'password', 'passwd', 'pwd', 'auth',
  'authorization', 'session', 'sessionid', 'sid', 'signature', 'sig',
  'xamzsignature', 'code', 'otp', 'privatekey', 'credential', 'jwt',
]);

export function isSensitiveParam(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_]/g, '');
  return (
    SENSITIVE_PARAMS.has(normalized) ||
    /(token|secret|password|passwd|apikey|privatekey|signature)$/.test(normalized)
  );
}

export function redactUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return redactText(input);
  }
  if (url.username) url.username = '***';
  if (url.password) url.password = '***';
  for (const key of [...url.searchParams.keys()]) {
    if (isSensitiveParam(key)) url.searchParams.set(key, '***');
  }
  if (url.hash.length > 1 && url.hash.includes('=')) {
    const fragment = new URLSearchParams(url.hash.slice(1));
    let changed = false;
    for (const key of [...fragment.keys()]) {
      if (isSensitiveParam(key)) {
        fragment.set(key, '***');
        changed = true;
      }
    }
    if (changed) url.hash = fragment.toString();
  }
  return url.toString().replace(/%2A%2A%2A/gi, '***');
}

export function redactText(text: string): string {
  return text
    .replace(/https?:\/\/[^\s<>"'`]+/gi, (match) => {
      const trailing = match.match(/[),.;\]]+$/)?.[0] || '';
      const core = trailing ? match.slice(0, -trailing.length) : match;
      return redactUrl(core) + trailing;
    })
    .replace(/\b(authorization\s*:\s*(?:bearer|basic)\s+)[^\s"']+/gi, '$1***')
    .replace(
      /(["']?(?:[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[-_]?key|signature))["']?\s*[:=]\s*["']?)([^\s"',&}]+)/gi,
      (match, prefix: string, value: string) =>
        value === '***' ? match : `${prefix}***`
    );
}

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
  /** Evidence contract version (CLI v1.7.0+ writes "1.0"). */
  schemaVersion?: string;
  /** Timing summary total/workers, when the CLI recorded it. */
  timing?: { totalMs: number; workers?: number };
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
        message: typeof raw.message === 'string' ? redactText(raw.message) : '',
        measured,
        fixHint: typeof raw.fixHint === 'string' ? redactText(raw.fixHint) : '',
        route: typeof raw.route === 'string' ? redactText(raw.route) : '',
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
  const timingRaw = isRecord(parsed.timing) ? parsed.timing : undefined;
  return {
    tool: typeof parsed.tool === 'string' ? parsed.tool : undefined,
    version: typeof parsed.version === 'string' ? parsed.version : undefined,
    schemaVersion: typeof parsed.schemaVersion === 'string' ? parsed.schemaVersion : undefined,
    timing:
      timingRaw && typeof timingRaw.totalMs === 'number'
        ? {
            totalMs: timingRaw.totalMs,
            workers: typeof timingRaw.workers === 'number' ? timingRaw.workers : undefined,
          }
        : undefined,
    generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : undefined,
    target: typeof parsed.target === 'string' ? redactText(parsed.target) : undefined,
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
      .map((r) => ({
        route: redactText(String(r.route || '')),
        reason: redactText(String(r.incomplete)),
      })),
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
  return redactText(lines.join('\n'));
}

export interface ResolvedCli {
  command: string;
  argsPrefix: string[];
  /** Where the command came from, for the output channel. */
  source: 'configured' | 'local-binary' | 'pinned-npx';
  detail: string;
}

/**
 * Decide how to run the CLI (v0.1.1), in preference order:
 * 1. an explicitly configured `shotverdict.command` (not "npx"/""),
 * 2. the workspace-local binary `node_modules/.bin/shotverdict`
 *    (when `preferLocalBinary`, default true) — the version the
 *    project itself pinned,
 * 3. pinned npx: `npx shotverdict@<cliVersion>` (default
 *    PINNED_CLI_VERSION) — never an unpinned @latest download.
 * `exists` is injected so this stays unit-testable without fs.
 */
export function resolveCliCommand(options: {
  configuredCommand?: string;
  argsPrefix?: string[];
  workspaceRoot?: string;
  preferLocalBinary?: boolean;
  cliVersion?: string;
  platform?: string;
  exists: (candidate: string) => boolean;
  joinPath: (...parts: string[]) => string;
}): ResolvedCli {
  const configured = (options.configuredCommand || '').trim();
  if (configured && configured !== 'npx') {
    return {
      command: configured,
      argsPrefix: options.argsPrefix || [],
      source: 'configured',
      detail: `configured command "${configured}"`,
    };
  }
  if (options.preferLocalBinary !== false && options.workspaceRoot) {
    const binName =
      (options.platform || '') === 'win32' ? 'shotverdict.cmd' : 'shotverdict';
    const local = options.joinPath(
      options.workspaceRoot,
      'node_modules',
      '.bin',
      binName
    );
    if (options.exists(local)) {
      return {
        command: local,
        argsPrefix: [],
        source: 'local-binary',
        detail: `workspace-local binary ${local}`,
      };
    }
  }
  const version = (options.cliVersion || PINNED_CLI_VERSION).trim() || PINNED_CLI_VERSION;
  return {
    command: 'npx',
    argsPrefix: [`shotverdict@${version}`],
    source: 'pinned-npx',
    detail: `pinned npx shotverdict@${version}`,
  };
}

/**
 * CLI invocation for "Run on URL". When the command is npx and no
 * package spec is in argsPrefix, the pinned package
 * `shotverdict@<cliVersion>` is inserted; a local/configured binary
 * is invoked directly.
 */
export function buildCliArgs(options: {
  command: string;
  argsPrefix?: string[];
  url: string;
  outputDir: string;
  failOn?: string;
  extraArgs?: string[];
  cliVersion?: string;
}): { command: string; args: string[] } {
  const args: string[] = [...(options.argsPrefix || [])];
  const base = options.command.split(/[\\/]/).pop()?.toLowerCase() || '';
  if ((base === 'npx' || base === 'npx.cmd') && !args.some((a) => a.startsWith('shotverdict'))) {
    const version = (options.cliVersion || PINNED_CLI_VERSION).trim() || PINNED_CLI_VERSION;
    args.push(`shotverdict@${version}`);
  }
  args.push('check', options.url, '--out', options.outputDir);
  if (options.failOn && options.failOn !== 'error') {
    args.push('--fail-on', options.failOn);
  }
  if (options.extraArgs) args.push(...options.extraArgs);
  return { command: options.command, args };
}

export type StatusKind = 'idle' | 'running' | 'pass' | 'fail' | 'incomplete';

/** Status-bar text/tooltip for the current evidence (v0.1.1). */
export function statusBarState(
  evidence: Evidence | undefined,
  running: boolean
): { kind: StatusKind; text: string; tooltip: string } {
  if (running) {
    return {
      kind: 'running',
      text: '$(sync~spin) ShotVerdict…',
      tooltip: 'ShotVerdict is checking…',
    };
  }
  if (!evidence) {
    return {
      kind: 'idle',
      text: '$(checklist) ShotVerdict',
      tooltip: 'ShotVerdict: no evidence yet — run "ShotVerdict: Run on URL"',
    };
  }
  const { summary } = evidence;
  const timing = evidence.timing
    ? ` · ${(evidence.timing.totalMs / 1000).toFixed(1)}s`
    : '';
  if (summary.incomplete > 0) {
    return {
      kind: 'incomplete',
      text: `$(warning) ShotVerdict INCOMPLETE ${summary.incomplete}`,
      tooltip:
        `ShotVerdict: ${summary.incomplete} render(s) INCOMPLETE (not checked, not clean) · ` +
        `${summary.errors} error(s), ${summary.warnings} warning(s), ${summary.renders} renders${timing}`,
    };
  }
  if (summary.errors > 0) {
    return {
      kind: 'fail',
      text: `$(error) ShotVerdict ${summary.errors} error${summary.errors === 1 ? '' : 's'}`,
      tooltip:
        `ShotVerdict: ${summary.errors} error(s), ${summary.warnings} warning(s) · ` +
        `${summary.renders} renders, ${summary.routes} route(s)${timing}`,
    };
  }
  return {
    kind: 'pass',
    text: '$(pass) ShotVerdict PASS',
    tooltip:
      `ShotVerdict: PASS — ${summary.renders} renders, ${summary.routes} route(s), ` +
      `${summary.warnings} warning(s)${timing}`,
  };
}

/** True when extra args would start the app (--start): needs confirm. */
export function extraArgsStartApp(extraArgs: string[] | undefined): boolean {
  return Boolean(extraArgs?.includes('--start'));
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

export interface DiagnosticEntry {
  severity: Severity;
  code: string;
  message: string;
  route: string;
  selector: string;
  occurrences: number;
  renders: string[];
  /** Fix payload for quick fixes (v0.2.0); absent for INCOMPLETE. */
  fixHint?: string;
  suggestedFix?: { css?: string; diff?: string; note?: string };
}
/**
 * Problems-panel diagnostics (v0.1.2): dedupe the same
 * check+selector+route across renders (phone/desktop x light/dark
 * would otherwise flood Problems with 4 copies), keep worst
 * severity + occurrence count + render labels. INCOMPLETE renders
 * become error diagnostics — not checked is never clean.
 */
export function buildDiagnostics(evidence: Evidence | undefined): DiagnosticEntry[] {
  if (!evidence) return [];
  const map = new Map<string, DiagnosticEntry>();
  for (const f of evidence.findings) {
    if (f.baselined) continue;
    const key = `${f.check}\n${f.route}\n${f.selector}`;
    const label = renderLabel(f);
    const existing = map.get(key);
    if (existing) {
      existing.occurrences += 1;
      if (!existing.renders.includes(label)) existing.renders.push(label);
      if (SEVERITY_ORDER[f.severity] < SEVERITY_ORDER[existing.severity]) existing.severity = f.severity;
      // Prefer a deduped occurrence that carries applicable CSS.
      if (f.suggestedFix?.css && !existing.suggestedFix?.css) existing.suggestedFix = f.suggestedFix;
      else if (f.suggestedFix && !existing.suggestedFix) existing.suggestedFix = f.suggestedFix;
      if (f.fixHint && !existing.fixHint) existing.fixHint = f.fixHint;
    } else {
      map.set(key, {
        severity: f.severity, code: f.check,
        message: redactText(`${f.message} [${f.route} · ${f.selector}]${f.fixHint ? ` Fix: ${f.fixHint}` : ''}`),
        route: f.route, selector: f.selector, occurrences: 1, renders: [label],
        fixHint: f.fixHint || undefined, suggestedFix: f.suggestedFix,
      });
    }
  }
  const out = [...map.values()].map((d) => ({
    ...d,
    message: d.occurrences > 1 ? `${d.message} (${d.occurrences} renders: ${d.renders.join('; ')})` : d.message,
  }));
  for (const r of evidence.incompleteRenders) {
    out.push({ severity: 'error', code: 'incomplete', message: redactText(`INCOMPLETE — ${r.route} was not checked: ${r.reason}`), route: r.route, selector: 'document', occurrences: 1, renders: [] });
  }
  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.code.localeCompare(b.code) || a.route.localeCompare(b.route));
}
