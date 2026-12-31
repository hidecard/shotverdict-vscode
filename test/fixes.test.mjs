import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  appendCssInsertion,
  applicableCss,
  codeActionDescriptors,
  cssAlreadyPresent,
  cssPreview,
  fixText,
  isPathInside,
  rankStylesheetCandidates,
} from '../out/fixes.js';
import { buildDiagnostics, parseEvidence } from '../out/evidence.js';

const tap = {
  check: 'tap-target',
  selector: 'a.cta',
  route: 'http://localhost:3000/pricing',
  fixHint: 'Make it at least 44x44.',
  suggestedFix: {
    css: 'a.cta {\n  min-width: 44px;\n  min-height: 44px;\n}',
    diff: '--- a/styles.css\n+++ b/styles.css\n@@\n+a.cta { min-height: 44px; }',
    note: 'Re-run to confirm.',
  },
};

test('codeActionDescriptors: safe CSS gets apply (preferred) + copy + report', () => {
  const actions = codeActionDescriptors(tap);
  assert.deepEqual(actions.map((a) => a.kind), ['apply-css', 'copy-fix', 'open-report']);
  assert.equal(actions[0].isPreferred, true);
  assert.match(actions[0].title, /Apply suggested CSS fix \(tap-target\)/);
});

test('codeActionDescriptors: diff/note-only and INCOMPLETE never get apply', () => {
  const header = {
    check: 'security-header', selector: 'response header content-security-policy',
    route: 'http://x/', suggestedFix: { diff: '+Content-Security-Policy: …', note: 'Add it.' },
  };
  assert.deepEqual(codeActionDescriptors(header).map((a) => a.kind), ['copy-fix', 'open-report']);
  assert.match(codeActionDescriptors(header)[0].title, /Copy suggested diff/);
  const noteOnly = { check: 'contrast', selector: 'p', route: '', suggestedFix: { note: 'Darken.' } };
  assert.deepEqual(codeActionDescriptors(noteOnly).map((a) => a.kind), ['copy-fix', 'open-report']);
  assert.deepEqual(codeActionDescriptors(undefined).map((a) => a.kind), ['open-report']);
  assert.deepEqual(
    codeActionDescriptors({ check: 'x', selector: 'p', route: '' }).map((a) => a.kind),
    ['open-report']
  );
});

test('applicableCss: unsafe or malformed CSS is copy-only', () => {
  for (const css of [
    '@import url("https://evil.example/x.css");\na { color: red; }',
    'a { background: url(https://evil.example/x.png); }',
    'a { background: url(javascript:alert(1)); }',
    '</style><script>alert(1)</script>',
    'a { color: red;', // unbalanced
    'color: red;', // not a rule
    `a { ${'color: red; '.repeat(900)} }`, // oversize
    '',
  ]) {
    assert.equal(applicableCss({ css }).ok, false, css.slice(0, 60));
  }
  assert.equal(applicableCss(undefined).ok, false);
  // Media queries and braces in strings/comments are fine.
  assert.equal(
    applicableCss({ css: '@media (prefers-reduced-motion: reduce) {\n  * { animation: none; }\n}' }).ok,
    true
  );
  assert.equal(applicableCss({ css: 'a::after { content: "}"; } /* } */' }).ok, true);
  // Unsafe CSS still copies, never applies.
  const unsafe = { ...tap, suggestedFix: { css: '@import "x.css";\na.cta { min-height: 44px; }' } };
  assert.deepEqual(codeActionDescriptors(unsafe).map((a) => a.kind), ['copy-fix', 'open-report']);
});

test('fixText: css > diff > note > fixHint', () => {
  assert.match(fixText(tap), /min-height/);
  assert.match(fixText({ ...tap, suggestedFix: { diff: '+x', note: 'n' } }), /\+x/);
  assert.equal(fixText({ ...tap, suggestedFix: { note: 'n' } }), 'n');
  assert.equal(fixText({ ...tap, suggestedFix: undefined }), 'Make it at least 44x44.');
  assert.equal(fixText({ check: 'x', selector: 'p', route: '' }), undefined);
});

test('appendCssInsertion: provenance header, separators, duplicate refusal', () => {
  const insertion = appendCssInsertion('body { margin: 0; }', tap);
  assert.match(insertion, /^\n\n\/\* ShotVerdict suggested fix: tap-target — a\.cta/);
  assert.match(insertion, /min-height: 44px;\n\}\n$/);
  assert.ok(appendCssInsertion('', tap).startsWith('/* ShotVerdict'));
  assert.ok(appendCssInsertion('body {}\n', tap).startsWith('\n/* ShotVerdict'));
  assert.ok(appendCssInsertion('body {}\n\n', tap).startsWith('/* ShotVerdict'));
  // Exact rule already there (any whitespace) -> no second copy.
  const existing = `a.cta{min-width:44px;min-height:44px;}`;
  assert.equal(cssAlreadyPresent(existing, tap.suggestedFix.css), true);
  assert.equal(appendCssInsertion(existing, tap), undefined);
  // Evidence text cannot close the header comment early.
  const hostile = { ...tap, selector: 'a */ body { display: none; } /*' };
  const header = appendCssInsertion('', hostile).split('\n')[0];
  assert.ok(!header.slice(2, -2).includes('*/'), header);
  // Copy-only fixes produce no insertion at all.
  assert.equal(appendCssInsertion('', { ...tap, suggestedFix: { diff: '+x' } }), undefined);
});

test('rankStylesheetCandidates: active first, globals next, generated dropped', () => {
  const ranked = rankStylesheetCandidates(
    [
      '/ws/src/components/card.css',
      '/ws/node_modules/pkg/style.css',
      '/ws/shotverdict-report/x.css',
      '/ws/dist/app.css',
      '/ws/src/app.css',
      '/ws/src/globals.css',
      '/ws/src/app.css', // duplicate
      '/ws/README.md',
      '/ws/src/theme.scss',
    ],
    '/ws/src/theme.scss'
  );
  assert.deepEqual(ranked, [
    '/ws/src/theme.scss',
    '/ws/src/globals.css',
    '/ws/src/app.css',
    '/ws/src/components/card.css',
  ]);
});

test('isPathInside: workspace boundary, no sibling-prefix trick', () => {
  assert.equal(isPathInside('/ws', '/ws/src/app.css'), true);
  assert.equal(isPathInside('/ws', '/ws'), true);
  assert.equal(isPathInside('/ws', '/ws-other/app.css'), false);
  assert.equal(isPathInside('/ws', '/etc/passwd'), false);
  assert.equal(isPathInside('C:\\ws', 'c:\\ws\\src\\app.css'), true);
  assert.equal(isPathInside('C:\\ws', 'C:\\ws2\\app.css'), false);
});

test('cssPreview truncates with a count', () => {
  assert.equal(cssPreview('a { color: red; }'), 'a { color: red; }');
  assert.match(cssPreview('x'.repeat(50), 10), /40 more chars/);
});

test('buildDiagnostics carries suggestedFix for quick fixes, preferring CSS (v0.2.0)', () => {
  const evidence = parseEvidence(JSON.stringify({
    summary: { routes: 1, renders: 2, errors: 2, warnings: 0, infos: 0, incomplete: 1, byCheck: {} },
    renders: [{ route: 'http://x/blocked', incomplete: 'blocked' }],
    findings: [
      {
        id: 'f1', check: 'tap-target', severity: 'error', selector: 'a.cta',
        message: 'small', measured: {}, fixHint: '44px', route: 'http://x/',
        viewport: { name: 'phone', width: 390, height: 844 }, theme: 'light',
        suggestedFix: { note: 'note only in this render' },
      },
      {
        id: 'f2', check: 'tap-target', severity: 'error', selector: 'a.cta',
        message: 'small', measured: {}, fixHint: '44px', route: 'http://x/',
        viewport: { name: 'desktop', width: 1440, height: 900 }, theme: 'dark',
        suggestedFix: { css: 'a.cta { min-height: 44px; }' },
      },
    ],
  }));
  const diags = buildDiagnostics(evidence);
  const tapDiag = diags.find((d) => d.code === 'tap-target');
  assert.equal(tapDiag.occurrences, 2);
  assert.match(tapDiag.suggestedFix.css, /min-height/);
  assert.equal(diags.find((d) => d.code === 'incomplete').suggestedFix, undefined);
});

test('extension shell: CodeActions are command-only, apply is confirm-gated (v0.2.0)', () => {
  const source = readFileSync(new URL('../src/extension.ts', import.meta.url), 'utf8');
  assert.match(source, /registerCodeActionsProvider/);
  // The safety contract: no pre-baked edit on a CodeAction, ever.
  assert.ok(!/action\.edit\s*=/.test(source), 'CodeAction must not carry an edit');
  assert.match(source, /modal: true/, 'apply must modal-confirm');
  assert.match(source, /isPathInside/, 'apply must check the workspace boundary');
  assert.ok(!/document\.save\(\)/.test(source), 'apply must not save for the user');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '0.2.0');
  assert.equal(
    pkg.contributes.configuration.properties['shotverdict.cliVersion'].default,
    '2.0.0',
    'pinned CLI 2.0.0'
  );
  const commands = pkg.contributes.commands.map((c) => c.command);
  assert.ok(commands.includes('shotverdict.applySuggestedFix'));
  assert.ok(commands.includes('shotverdict.copySuggestedFix'));
});
