import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as path from 'path';
import {
  PINNED_CLI_VERSION,
  buildCliArgs,
  buildDiagnostics,
  extraArgsStartApp,
  findingMarkdown,
  groupByRoute,
  normalizeUrl,
  parseEvidence,
  redactText,
  redactUrl,
  renderLabel,
  resolveCliCommand,
  statusBarState,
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

test('buildCliArgs: npx inserts PINNED package, custom command does not', () => {
  assert.equal(PINNED_CLI_VERSION, '3.0.0');
  assert.deepEqual(
    buildCliArgs({ command: 'npx', url: 'http://localhost:3000', outputDir: 'shotverdict-report' }),
    { command: 'npx', args: ['shotverdict@3.0.0', 'check', 'http://localhost:3000', '--out', 'shotverdict-report'] }
  );
  assert.deepEqual(
    buildCliArgs({ command: 'npx', argsPrefix: ['shotverdict@3.0.0'], url: 'http://x', outputDir: 'out' }).args,
    ['shotverdict@3.0.0', 'check', 'http://x', '--out', 'out'],
    'pinned spec from resolveCliCommand is not duplicated'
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

test('resolveCliCommand: configured > local binary > pinned npx', () => {
  const joinPath = (...parts) => path.join(...parts);
  const local = path.join('/ws', 'node_modules', '.bin', 'shotverdict');
  const exists = (candidate) => candidate === local;
  assert.equal(
    resolveCliCommand({ configuredCommand: '/opt/sv', workspaceRoot: '/ws', exists, joinPath }).source,
    'configured'
  );
  const localResolved = resolveCliCommand({ configuredCommand: '', workspaceRoot: '/ws', exists, joinPath });
  assert.equal(localResolved.source, 'local-binary');
  assert.equal(localResolved.command, local);
  assert.equal(
    resolveCliCommand({ workspaceRoot: '/ws', preferLocalBinary: false, exists, joinPath }).source,
    'pinned-npx'
  );
  const npx = resolveCliCommand({ workspaceRoot: '/other', exists, joinPath });
  assert.deepEqual([npx.command, npx.argsPrefix], ['npx', ['shotverdict@3.0.0']]);
  assert.deepEqual(
    resolveCliCommand({ cliVersion: '1.6.0', exists: () => false, joinPath }).argsPrefix,
    ['shotverdict@1.6.0']
  );
  // Windows local binary name.
  const win = resolveCliCommand({
    workspaceRoot: 'C:\\ws', platform: 'win32', joinPath,
    exists: (c) => c.endsWith('shotverdict.cmd'),
  });
  assert.equal(win.source, 'local-binary');
});

test('redaction: secret URL params/userinfo never reach UI surfaces', () => {
  assert.equal(
    redactUrl('https://user:pw@example.com/a?token=abc&page=2'),
    'https://***:***@example.com/a?token=***&page=2'
  );
  assert.ok(!redactText('run https://h.test/?api_key=xyz now').includes('xyz'));
  const evidence = parseEvidence(JSON.stringify({
    schemaVersion: '1.0',
    target: 'https://h.test/?token=leaked',
    timing: { totalMs: 1234, workers: 2 },
    summary: { routes: 1, renders: 1, errors: 0, warnings: 0, infos: 0, incomplete: 0, byCheck: {} },
    renders: [{ route: 'https://h.test/?token=leaked', incomplete: 'blocked ?token=leaked' }],
    findings: [{
      id: 'f1', check: 'contrast', severity: 'error', selector: 'p',
      message: 'see https://h.test/?token=leaked', measured: {}, fixHint: 'fix',
      route: 'https://h.test/?token=leaked',
      viewport: { name: 'phone', width: 390, height: 844 }, theme: 'light',
    }],
  }));
  assert.equal(evidence.schemaVersion, '1.0');
  assert.equal(evidence.timing.totalMs, 1234);
  assert.ok(!JSON.stringify(evidence).includes('leaked'));
  assert.ok(!findingMarkdown(evidence.findings[0]).includes('leaked'));
});

test('statusBarState: idle/running/pass/fail/incomplete', () => {
  assert.equal(statusBarState(undefined, false).kind, 'idle');
  assert.equal(statusBarState(undefined, true).kind, 'running');
  const base = parseEvidence(evidenceJson);
  assert.equal(statusBarState(base, false).kind, 'incomplete');
  const clean = { ...base, summary: { ...base.summary, errors: 0, incomplete: 0 } };
  assert.match(statusBarState(clean, false).text, /PASS/);
  const failing = { ...base, summary: { ...base.summary, incomplete: 0 } };
  assert.match(statusBarState(failing, false).text, /1 error/);
  assert.equal(extraArgsStartApp(['--workers', '2', '--start']), true);
  assert.equal(extraArgsStartApp(['--expand', '40']), false);
  assert.equal(extraArgsStartApp(undefined), false);
});

test('buildDiagnostics: dedupe across renders, incomplete=error, baselined skipped (v0.1.2)', () => {
  const ev = parseEvidence(evidenceJson);
  // duplicate tap-target in another render + a baselined finding
  ev.findings.push({ ...ev.findings[0], id: 'f3', theme: 'dark' });
  ev.findings.push({ ...ev.findings[0], id: 'f4', check: 'contrast', baselined: true });
  const diags = buildDiagnostics(ev);
  const tap = diags.find((d) => d.code === 'tap-target');
  assert.equal(tap.occurrences, 2);
  assert.match(tap.message, /2 renders/);
  assert.ok(!diags.some((d) => d.code === 'contrast'));
  assert.ok(diags.some((d) => d.code === 'incomplete' && d.severity === 'error'));
  assert.equal(diags[0].severity, 'error');
  assert.deepEqual(buildDiagnostics(undefined), []);
  assert.equal(PINNED_CLI_VERSION, '3.0.0');
});
