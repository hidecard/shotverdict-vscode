import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  buildCliArgs,
  buildDiagnostics,
  Evidence,
  EvidenceFinding,
  extraArgsStartApp,
  findingMarkdown,
  groupByRoute,
  normalizeUrl,
  parseEvidence,
  redactText,
  redactUrl,
  renderLabel,
  resolveCliCommand,
  RouteGroup,
  statusBarState,
} from './evidence';

/**
 * ShotVerdict VS Code extension.
 *
 * - "ShotVerdict: Run on URL" runs the shotverdict CLI (npx by
 *   default) against a URL, writing report.html / evidence.json /
 *   screenshots to the configured output directory.
 * - The Findings tree (activity bar) reads evidence.json — from the
 *   last run, or any existing shotverdict-report/ in the workspace —
 *   grouped by route, errors first. It refreshes when evidence.json
 *   changes on disk (CLI/CI runs included).
 * - "ShotVerdict: Open Report" opens report.html in the browser
 *   (annotated screenshot crops are relative to it, so the browser
 *   is the honest surface, not a webview copy).
 * - Clicking a finding opens its detail (measured values, fix hint,
 *   suggested fix) as a Markdown document.
 */

const VIEW_ID = 'shotverdict.findings';

type Node =
  | { kind: 'message'; text: string; detail?: string }
  | { kind: 'route'; group: RouteGroup }
  | { kind: 'finding'; finding: EvidenceFinding }
  | { kind: 'incomplete'; route: string; reason: string };

class FindingsProvider implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  evidence: Evidence | undefined;
  evidencePath: string | undefined;
  loadError: string | undefined;

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'message') {
      const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
      item.description = node.detail;
      item.iconPath = new vscode.ThemeIcon('info');
      return item;
    }
    if (node.kind === 'incomplete') {
      const item = new vscode.TreeItem(
        `INCOMPLETE — ${node.route}`,
        vscode.TreeItemCollapsibleState.None
      );
      item.description = 'not checked, not clean';
      item.tooltip = node.reason;
      item.iconPath = new vscode.ThemeIcon('warning');
      return item;
    }
    if (node.kind === 'route') {
      const { group } = node;
      const label = group.routeName || group.route;
      const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded);
      const counts = [
        group.errors ? `${group.errors} error${group.errors === 1 ? '' : 's'}` : '',
        group.warnings ? `${group.warnings} warning${group.warnings === 1 ? '' : 's'}` : '',
        group.infos ? `${group.infos} info` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      item.description = group.routeName ? `${counts} — ${group.route}` : counts;
      item.tooltip = group.route;
      item.iconPath = new vscode.ThemeIcon(
        group.errors ? 'error' : group.warnings ? 'warning' : 'pass'
      );
      item.contextValue = 'shotverdictRoute';
      return item;
    }
    const { finding } = node;
    const pluginLabel = this.evidence?.plugins?.find((p) => p.name === finding.check)?.label;
    const item = new vscode.TreeItem(
      `${pluginLabel || finding.check} — ${finding.selector}`,
      vscode.TreeItemCollapsibleState.None
    );
    item.description = renderLabel(finding);
    item.tooltip = new vscode.MarkdownString(
      `**${finding.severity}** · \`${finding.check}\`\n\n${finding.message}\n\n${finding.fixHint}`
    );
    item.iconPath = new vscode.ThemeIcon(
      finding.severity === 'error' ? 'error' : finding.severity === 'warn' ? 'warning' : 'info'
    );
    item.contextValue = 'shotverdictFinding';
    item.command = {
      command: 'shotverdict.showFinding',
      title: 'Show Finding',
      arguments: [finding],
    };
    return item;
  }

  getChildren(node?: Node): Node[] {
    if (!node) {
      if (this.loadError) {
        return [{ kind: 'message', text: 'Could not read evidence.json', detail: this.loadError }];
      }
      if (!this.evidence) {
        return [
          {
            kind: 'message',
            text: 'No ShotVerdict evidence yet',
            detail: 'Run "ShotVerdict: Run on URL"',
          },
        ];
      }
      const children: Node[] = this.evidence.incompleteRenders.map((r) => ({
        kind: 'incomplete' as const,
        route: r.route,
        reason: r.reason,
      }));
      if (this.evidence.findings.length === 0 && children.length === 0) {
        const { summary } = this.evidence;
        return [
          {
            kind: 'message',
            text: `Clean — 0 findings (${summary.renders} renders, ${summary.routes} route(s))`,
            detail: this.evidence.target,
          },
        ];
      }
      children.push(
        ...groupByRoute(this.evidence.findings).map((group) => ({
          kind: 'route' as const,
          group,
        }))
      );
      return children;
    }
    if (node.kind === 'route') {
      return node.group.findings.map((finding) => ({ kind: 'finding' as const, finding }));
    }
    return [];
  }
}

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('shotverdict');
}

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/** Configured report dir, resolved against the workspace root. */
function outputDir(): string {
  const configured = config().get<string>('outputDir') || 'shotverdict-report';
  if (path.isAbsolute(configured)) return configured;
  const root = workspaceRoot();
  return root ? path.join(root, configured) : path.resolve(configured);
}

async function findEvidence(): Promise<string | undefined> {
  const configured = path.join(outputDir(), 'evidence.json');
  if (fs.existsSync(configured)) return configured;
  const found = await vscode.workspace.findFiles('**/evidence.json', '**/node_modules/**', 20);
  // Prefer a shotverdict-report/evidence.json over any other.
  const preferred = found.find((uri) => uri.fsPath.includes('shotverdict-report'));
  return (preferred || found[0])?.fsPath;
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('ShotVerdict');
  const provider = new FindingsProvider();
  // Status bar (v0.1.1): PASS / errors / INCOMPLETE at a glance;
  // click opens the Findings view.
  const statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    90
  );
  statusBar.command = 'workbench.view.extension.shotverdict';
  statusBar.name = 'ShotVerdict';
  let running = false;
  const updateStatusBar = (): void => {
    const state = statusBarState(provider.evidence, running);
    statusBar.text = state.text;
    statusBar.tooltip = state.tooltip;
    statusBar.backgroundColor =
      state.kind === 'fail' || state.kind === 'incomplete'
        ? new vscode.ThemeColor('statusBarItem.warningBackground')
        : undefined;
    statusBar.show();
  };
  context.subscriptions.push(statusBar);
  // Problems panel (v0.1.2): deduped diagnostics anchored to
  // evidence.json, refreshed with the tree; cleared when clean/gone.
  const diagnostics = vscode.languages.createDiagnosticCollection('shotverdict');
  context.subscriptions.push(diagnostics);
  const updateDiagnostics = (): void => {
    diagnostics.clear();
    if (!provider.evidence || !provider.evidencePath) return;
    const entries = buildDiagnostics(provider.evidence);
    if (!entries.length) return;
    diagnostics.set(
      vscode.Uri.file(provider.evidencePath),
      entries.map((e) => {
        const d = new vscode.Diagnostic(
          new vscode.Range(0, 0, 0, 1),
          e.message,
          e.severity === 'error' ? vscode.DiagnosticSeverity.Error
            : e.severity === 'warn' ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information
        );
        d.source = 'ShotVerdict';
        d.code = e.code;
        return d;
      })
    );
  };
  const tree = vscode.window.createTreeView(VIEW_ID, {
    treeDataProvider: provider,
    showCollapseAll: true,
  });
  context.subscriptions.push(output, tree);

  const loadEvidence = async (): Promise<void> => {
    const evidencePath = await findEvidence();
    provider.evidencePath = evidencePath;
    provider.loadError = undefined;
    if (!evidencePath) {
      provider.evidence = undefined;
      tree.message = undefined;
      provider.refresh();
      updateDiagnostics();
      return;
    }
    try {
      provider.evidence = parseEvidence(fs.readFileSync(evidencePath, 'utf8'));
      const { summary } = provider.evidence;
      tree.message =
        `${summary.errors} error(s) · ${summary.warnings} warning(s)` +
        (summary.incomplete ? ` · ${summary.incomplete} INCOMPLETE` : '') +
        ` — ${summary.renders} renders` +
        (provider.evidence.timing
          ? ` · ${(provider.evidence.timing.totalMs / 1000).toFixed(1)}s`
          : '') +
        (provider.evidence.generatedAt ? ` · ${provider.evidence.generatedAt}` : '');
    } catch (err) {
      provider.evidence = undefined;
      provider.loadError = (err as Error).message;
      tree.message = undefined;
    }
    provider.refresh();
    updateDiagnostics();
    updateStatusBar();
  };

  // Refresh when evidence.json changes (our run, CLI, or CI artifact).
  const watcher = vscode.workspace.createFileSystemWatcher('**/evidence.json');
  watcher.onDidChange(() => void loadEvidence());
  watcher.onDidCreate(() => void loadEvidence());
  watcher.onDidDelete(() => void loadEvidence());
  context.subscriptions.push(watcher);

  const runOnUrl = async (): Promise<void> => {
    const lastUrl = context.workspaceState.get<string>('shotverdict.lastUrl');
    const configuredUrl = config().get<string>('url') || '';
    const input = await vscode.window.showInputBox({
      title: 'ShotVerdict: Run on URL',
      prompt: 'URL to check (phone + desktop, light + dark)',
      value: lastUrl || configuredUrl || 'http://localhost:3000',
      validateInput: (value) =>
        normalizeUrl(value) ? undefined : 'Enter a URL, e.g. http://localhost:3000',
    });
    if (!input) return;
    const url = normalizeUrl(input);
    if (!url) return;
    // Store only the redacted URL: a signed/token URL must not sit
    // in workspace state. The real URL is used for this run only.
    await context.workspaceState.update('shotverdict.lastUrl', redactUrl(url));

    const extraArgs = config().get<string[]>('extraArgs') || [];
    // Workspace trust (v0.1.1): running the CLI executes code from
    // the workspace (local binary, JS config plugins, start
    // command). In Restricted Mode, confirm explicitly first.
    if (!vscode.workspace.isTrusted) {
      const choice = await vscode.window.showWarningMessage(
        'This workspace is not trusted (Restricted Mode). Running ShotVerdict executes the ' +
          'shotverdict CLI and any shotverdict.config.cjs plugins / start command from this workspace. Run anyway?',
        { modal: true },
        'Run Anyway'
      );
      if (choice !== 'Run Anyway') return;
    }
    if (extraArgsStartApp(extraArgs)) {
      const choice = await vscode.window.showWarningMessage(
        'shotverdict.extraArgs contains --start: ShotVerdict will start your app with the ' +
          'framework/config start command, check it, then stop it. Continue?',
        { modal: true },
        'Start and Check'
      );
      if (choice !== 'Start and Check') return;
    }

    const dir = outputDir();
    const cwd = workspaceRoot() || process.cwd();
    // Local binary preference, then pinned npx (v0.1.1).
    const resolved = resolveCliCommand({
      configuredCommand: config().get<string>('command') || '',
      argsPrefix: config().get<string[]>('argsPrefix') || [],
      workspaceRoot: workspaceRoot(),
      preferLocalBinary: config().get<boolean>('preferLocalBinary'),
      cliVersion: config().get<string>('cliVersion'),
      platform: process.platform,
      exists: (candidate) => fs.existsSync(candidate),
      joinPath: (...parts) => path.join(...parts),
    });
    const { command, args } = buildCliArgs({
      command: resolved.command,
      argsPrefix: resolved.argsPrefix,
      url,
      outputDir: dir,
      failOn: config().get<string>('failOn') || 'error',
      extraArgs,
      cliVersion: config().get<string>('cliVersion'),
    });
    output.show(true);
    output.appendLine(`ShotVerdict CLI: ${resolved.detail}`);
    output.appendLine(
      redactText(`$ ${command} ${args.join(' ')}  (cwd: ${cwd})`)
    );

    running = true;
    updateStatusBar();
    const exitCode = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `ShotVerdict checking ${redactUrl(url)}…`,
        cancellable: true,
      },
      (_progress, token) =>
        new Promise<number>((resolve) => {
          const child = spawn(
            process.platform === 'win32' && command === 'npx' ? 'npx.cmd' : command,
            args,
            { cwd, shell: false }
          );
          token.onCancellationRequested(() => child.kill());
          child.stdout.on('data', (data: Buffer) =>
            output.append(redactText(data.toString()))
          );
          child.stderr.on('data', (data: Buffer) =>
            output.append(redactText(data.toString()))
          );
          child.on('error', (err) => {
            output.appendLine(`Could not start "${command}": ${err.message}`);
            output.appendLine(
              'Install Node.js (for npx) or set shotverdict.command to your shotverdict executable.'
            );
            resolve(2);
          });
          child.on('close', (code) => resolve(code ?? 2));
        })
    );

    running = false;
    await loadEvidence();
    updateStatusBar();
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    const summary = provider.evidence?.summary;
    if (exitCode === 0) {
      void vscode.window.showInformationMessage(
        `ShotVerdict: PASS — ${summary ? `${summary.renders} renders, ` : ''}no findings at/above the fail level.`
      );
    } else if (exitCode === 1) {
      const open = 'Open Report';
      const choice = await vscode.window.showWarningMessage(
        `ShotVerdict: ${summary ? `${summary.errors} error(s), ${summary.warnings} warning(s)` : 'findings found'} — see the Findings tree.`,
        open
      );
      if (choice === open) await vscode.commands.executeCommand('shotverdict.openReport');
    } else {
      void vscode.window.showErrorMessage(
        'ShotVerdict could not complete the check (exit 2: INCOMPLETE render, unreachable URL, or usage error). See the ShotVerdict output channel.'
      );
    }
  };

  const openReport = async (): Promise<void> => {
    const evidencePath = provider.evidencePath || (await findEvidence());
    const reportPath = evidencePath
      ? path.join(path.dirname(evidencePath), 'report.html')
      : path.join(outputDir(), 'report.html');
    if (!fs.existsSync(reportPath)) {
      void vscode.window.showWarningMessage(
        `No report.html found at ${reportPath}. Run "ShotVerdict: Run on URL" first.`
      );
      return;
    }
    await vscode.env.openExternal(vscode.Uri.file(reportPath));
  };

  const openEvidence = async (): Promise<void> => {
    const evidencePath = provider.evidencePath || (await findEvidence());
    if (!evidencePath || !fs.existsSync(evidencePath)) {
      void vscode.window.showWarningMessage(
        'No evidence.json found. Run "ShotVerdict: Run on URL" first.'
      );
      return;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(evidencePath));
    await vscode.window.showTextDocument(doc);
  };

  const showFinding = async (finding: EvidenceFinding): Promise<void> => {
    const label = provider.evidence?.plugins?.find((p) => p.name === finding.check)?.label;
    const doc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: findingMarkdown(finding, label),
    });
    await vscode.window.showTextDocument(doc, { preview: true });
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('shotverdict.runOnUrl', runOnUrl),
    vscode.commands.registerCommand('shotverdict.openReport', openReport),
    vscode.commands.registerCommand('shotverdict.openEvidence', openEvidence),
    vscode.commands.registerCommand('shotverdict.refreshFindings', loadEvidence),
    vscode.commands.registerCommand('shotverdict.showFinding', showFinding)
  );

  updateStatusBar();
  void loadEvidence();
}

export function deactivate(): void {
  // Subscriptions (tree, watcher, output channel) dispose themselves.
}
