import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildCliArgs,
  findingMarkdown,
  groupByRoute,
  normalizeUrl,
  parseEvidence,
  renderLabel,
} from '../out/evidence.js';

const evidenceJson = JSON.stringify({
  tool: 'ShotVerdict',
  version: '1.5.0',
  target: 'http://localhost:3000/',
  plugins: [{ name: 'no-lorem-ipsum', label: 'Placeholder copy' }],
  summary: { routes: 2, renders: 8, errors: 1, warnings: 1, infos: 0, incomplete: 1, byCheck: { contrast: 1 } },
  renders: [
    { route: 'http://localhost:3000/', incomplete: null },
    { route: 'http://localhost:3000/blocked', incomplete: 'Block page, not the app.' },
  ],
  findings: [
    {
      id: 'f2', check: 'tap-target', severity: 'warn', selector: 'a.cta',
      message: 'Tap target is 32x20.', measured: { width: 32, height: 20 },
      fixHint: 'Make it at least 44x44.', route: 'http://localhost:3000/pricing',
      viewport: { name: 'phone', width: 390, height: 844 }, theme: 'light',
    },
    {
      id: 'f1', check: 'no-lorem-ipsum', severity: 'error', selector: 'p',
      message: 'Placeholder copy.', measured: {}, fixHint: 'Write real copy.',
      route: 'http://localhost:3000/', viewport: { name: 'phone', width: 390, height: 844 },
      theme: 'dark', plugin: 'no-lorem-ipsum', source: 'plugin:no-lorem-ipsum',
      suggestedFix: { note: 'Replace the paragraph.' },
    },
  ],
});

test('parseEvidence: findings, summary, plugins, incomplete renders', () => {
  const evidence = parseEvidence(evidenceJson);
  assert.equal(evidence.findings.length, 2);
  assert.equal(evidence.summary.errors, 1);
  assert.equal(evidence.plugins[0].label, 'Placeholder copy');
  assert.equal(evidence.incompleteRenders.length, 1);
  assert.match(evidence.incompleteRenders[0].reason, /Block page/);
  assert.throws(() => parseEvidence('not json'), /not valid JSON/);
  assert.throws(() => parseEvidence('{"hello":1}'), /no "findings" array/);
});

test('groupByRoute: route with errors first, findings severity-sorted', () => {
  const groups = groupByRoute(parseEvidence(evidenceJson).findings);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].route, 'http://localhost:3000/');
  assert.equal(groups[0].errors, 1);
  assert.equal(groups[1].warnings, 1);
});

test('renderLabel + findingMarkdown carry render, measured and fix', () => {
  const [finding] = parseEvidence(evidenceJson).findings.filter((f) => f.check === 'tap-target');
  assert.equal(renderLabel(finding), 'phone 390x844 · light theme');
  const md = findingMarkdown(finding);
  assert.match(md, /# tap-target \(warn\)/);
  assert.match(md, /\| width \| 32 \|/);
  assert.match(md, /Make it at least 44x44/);
  const [pluginFinding] = parseEvidence(evidenceJson).findings.filter((f) => f.plugin);
  assert.match(findingMarkdown(pluginFinding, 'Placeholder copy'), /custom check, plugin/);
});

test('buildCliArgs: npx inserts package, custom command does not', () => {
  assert.deepEqual(
    buildCliArgs({ command: 'npx', url: 'http://localhost:3000', outputDir: 'shotverdict-report' }),
    { command: 'npx', args: ['shotverdict', 'check', 'http://localhost:3000', '--out', 'shotverdict-report'] }
  );
  assert.deepEqual(
    buildCliArgs({
      command: 'node',
      argsPrefix: ['/repo/dist/cli.js'],
      url: 'http://x',
      outputDir: 'out',
      failOn: 'warn',
      extraArgs: ['--expand', '40'],
    }).args,
    ['/repo/dist/cli.js', 'check', 'http://x', '--out', 'out', '--fail-on', 'warn', '--expand', '40']
  );
});

test('normalizeUrl: bare host gets http://, garbage rejected', () => {
  assert.equal(normalizeUrl('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeUrl(' https://example.com/x '), 'https://example.com/x');
  assert.equal(normalizeUrl(''), undefined);
  assert.equal(normalizeUrl('http://'), undefined);
});
