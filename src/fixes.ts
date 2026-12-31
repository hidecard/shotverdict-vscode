/**
 * Quick-fix logic for the ShotVerdict VS Code extension (v0.2.0).
 * No `vscode` import here, so this file is unit-tested with plain
 * `node --test` (see test/fixes.test.mjs).
 *
 * Safety contract: a suggested fix from evidence.json is untrusted
 * input (it may come from a CI artifact or a custom-check plugin).
 * Nothing in this module applies anything. The extension turns these
 * descriptors into CodeActions that carry a *command only* — never a
 * pre-baked WorkspaceEdit — so invoking one still goes through a
 * target-file picker and a modal confirmation showing the exact CSS.
 * CSS that could load remote content or break out of a stylesheet
 * (@import, url(), javascript:, </style>, …) is copy-only.
 */

export interface SuggestedFix {
  css?: string;
  diff?: string;
  note?: string;
}

/** Serializable payload handed from a CodeAction/tree item to a command. */
export interface FixPayload {
  check: string;
  selector: string;
  route: string;
  fixHint?: string;
  suggestedFix?: SuggestedFix;
}

export type CodeActionKindName = 'apply-css' | 'copy-fix' | 'open-report';

export interface CodeActionDescriptor {
  kind: CodeActionKindName;
  title: string;
  /** Preferred quick fix (shown first); still confirm-gated. */
  isPreferred?: boolean;
}

export const MAX_APPLICABLE_CSS_CHARS = 8000;

const UNSAFE_CSS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /@import\b/i, reason: 'contains @import (loads another stylesheet)' },
  { pattern: /\burl\s*\(/i, reason: 'contains url() (loads a resource)' },
  { pattern: /javascript\s*:/i, reason: 'contains a javascript: URL' },
  { pattern: /expression\s*\(/i, reason: 'contains expression() (legacy script in CSS)' },
  { pattern: /<\s*\/?\s*(style|script)\b/i, reason: 'contains markup that could break out of a stylesheet' },
  { pattern: /<!--/, reason: 'contains an HTML comment opener' },
  { pattern: /@charset\b/i, reason: 'contains @charset (only valid at the top of a file)' },
];

/** Brace balance, ignoring braces inside comments and strings. */
function bracesBalanced(css: string): boolean {
  const stripped = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  let depth = 0;
  for (const ch of stripped) {
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

export function applicableCss(
  fix: SuggestedFix | undefined
): { ok: true; css: string } | { ok: false; reason: string } {
  const css = (fix?.css || '').trim();
  if (!css) return { ok: false, reason: 'no css in suggestedFix' };
  if (css.length > MAX_APPLICABLE_CSS_CHARS) {
    return { ok: false, reason: `css is ${css.length} chars (limit ${MAX_APPLICABLE_CSS_CHARS})` };
  }
  for (const { pattern, reason } of UNSAFE_CSS) {
    if (pattern.test(css)) return { ok: false, reason };
  }
  if (!bracesBalanced(css)) return { ok: false, reason: 'unbalanced braces' };
  if (!css.includes('{')) return { ok: false, reason: 'not a CSS rule (no { … })' };
  return { ok: true, css };
}

/** Text the copy action puts on the clipboard: css, else diff, else note/hint. */
export function fixText(payload: FixPayload): string | undefined {
  const fix = payload.suggestedFix;
  const text = (fix?.css || fix?.diff || fix?.note || payload.fixHint || '').trim();
  return text || undefined;
}

/**
 * Which quick fixes a diagnostic/finding gets. Apply only for safe
 * CSS; copy whenever there is fix text; open-report always (the
 * annotated crop is the evidence). INCOMPLETE entries have no fix
 * payload, so they get open-report only.
 */
export function codeActionDescriptors(payload: FixPayload | undefined): CodeActionDescriptor[] {
  const out: CodeActionDescriptor[] = [];
  if (payload && applicableCss(payload.suggestedFix).ok) {
    out.push({
      kind: 'apply-css',
      title: `ShotVerdict: Apply suggested CSS fix (${payload.check})…`,
      isPreferred: true,
    });
  }
  if (payload && fixText(payload)) {
    const what = payload.suggestedFix?.css
      ? 'CSS'
      : payload.suggestedFix?.diff
        ? 'diff'
        : 'fix note';
    out.push({ kind: 'copy-fix', title: `ShotVerdict: Copy suggested ${what} (${payload.check})` });
  }
  out.push({ kind: 'open-report', title: 'ShotVerdict: Open report' });
  return out;
}

/** Whitespace-insensitive form for duplicate detection. */
export function normalizeCss(css: string): string {
  return css.replace(/\s+/g, ' ').replace(/\s*([{}:;,])\s*/g, '$1').trim();
}

export function cssAlreadyPresent(fileText: string, css: string): boolean {
  const needle = normalizeCss(css);
  return needle.length > 0 && normalizeCss(fileText).includes(needle);
}

/** Keep evidence-derived text from closing the header comment early. */
export function sanitizeCommentText(text: string): string {
  return text.replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ').slice(0, 200);
}

/**
 * Text to insert at end-of-file for an approved fix: a provenance
 * comment plus the CSS verbatim, separated from existing content.
 * Returns undefined when the exact rule is already in the file.
 */
export function appendCssInsertion(
  fileText: string,
  payload: FixPayload
): string | undefined {
  const verdict = applicableCss(payload.suggestedFix);
  if (!verdict.ok) return undefined;
  if (cssAlreadyPresent(fileText, verdict.css)) return undefined;
  const header =
    `/* ShotVerdict suggested fix: ${sanitizeCommentText(payload.check)}` +
    ` — ${sanitizeCommentText(payload.selector)}` +
    (payload.route ? ` (${sanitizeCommentText(payload.route)})` : '') +
    `. Review, then re-run ShotVerdict to confirm. */`;
  const separator = fileText.length === 0 ? '' : fileText.endsWith('\n\n') ? '' : fileText.endsWith('\n') ? '\n' : '\n\n';
  return `${separator}${header}\n${verdict.css}\n`;
}

const STYLESHEET_EXT = /\.(css|scss|less|sass)$/i;
const EXCLUDED_SEGMENTS = new Set([
  'node_modules', 'shotverdict-report', 'dist', 'build', 'out', '.next',
  '.nuxt', '.git', 'coverage', 'vendor', '.svelte-kit', 'target',
]);

export function isStylesheetPath(filePath: string): boolean {
  return STYLESHEET_EXT.test(filePath);
}

export function isExcludedStylesheetPath(filePath: string): boolean {
  return filePath.split(/[\\/]/).some((segment) => EXCLUDED_SEGMENTS.has(segment));
}

const PREFERRED_BASENAMES = [
  'globals.css', 'global.css', 'styles.css', 'style.css', 'app.css',
  'index.css', 'main.css', 'globals.scss', 'styles.scss', 'app.scss',
];

/**
 * Order stylesheet candidates for the picker: the active editor's
 * file first (you are probably looking at it), then conventional
 * global stylesheets, then shorter paths. Excluded/generated paths
 * and non-stylesheets are dropped.
 */
export function rankStylesheetCandidates(
  candidates: string[],
  activePath?: string
): string[] {
  const seen = new Set<string>();
  const usable = candidates.filter((candidate) => {
    if (!isStylesheetPath(candidate) || isExcludedStylesheetPath(candidate)) return false;
    if (seen.has(candidate)) return false;
    seen.add(candidate);
    return true;
  });
  const rank = (candidate: string): number => {
    if (activePath && candidate === activePath) return -1;
    const base = candidate.split(/[\\/]/).pop()?.toLowerCase() || '';
    const preferred = PREFERRED_BASENAMES.indexOf(base);
    return preferred === -1 ? PREFERRED_BASENAMES.length : preferred;
  };
  return usable.sort(
    (a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b)
  );
}

/**
 * True when `candidate` is `root` itself or inside it. Segment-aware,
 * so `/ws-other/x.css` is not inside `/ws`. Handles Windows drive
 * letters and backslashes without needing the host platform.
 */
export function isPathInside(root: string, candidate: string): boolean {
  const normalize = (p: string): string => {
    let out = p.replace(/\\/g, '/').replace(/\/+$/, '');
    if (/^[a-zA-Z]:\//.test(out)) out = out[0].toLowerCase() + out.slice(1);
    return out || '/';
  };
  const r = normalize(root);
  const c = normalize(candidate);
  return c === r || c.startsWith(r === '/' ? '/' : `${r}/`);
}

/** Truncated CSS preview for the confirmation modal. */
export function cssPreview(css: string, maxChars = 1200): string {
  const trimmed = css.trim();
  return trimmed.length <= maxChars
    ? trimmed
    : `${trimmed.slice(0, maxChars)}\n… (${trimmed.length - maxChars} more chars)`;
}
