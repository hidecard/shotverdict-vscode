import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  buildCliArgs,
  buildDiagnostics,
  DiagnosticEntry,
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
import {
  appendCssInsertion,
  applicableCss,
  codeActionDescriptors,
  cssAlreadyPresent,
  cssPreview,
  fixText,
  FixPayload,
  isPathInside,
  isStylesheetPath,
  rankStylesheetCandidates,
} from './fixes';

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
 * - Quick fixes (v0.2.0): Problems diagnostics (and Findings tree
 *   items) offer CodeActions from evidence `suggestedFix` — apply
 *   the CSS to a workspace stylesheet, copy the fix, or open the
 *   report. Actions carry a command only, never a pre-baked edit:
 *   applying still needs a target-file pick + modal confirmation,
 *   appends unsaved (undoable), and never runs on its own.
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
    item.contextValue = applicableCss(finding.suggestedFix).ok
      ? 'shotverdictFindingCssFix'
      : fixText({ check: finding.check, selector: finding.selector, route: finding.route, fixHint: finding.fixHint, suggestedFix: finding.suggestedFix })
        ? 'shotverdictFindingFix'
        : 'shotverdictFinding';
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
  // Diagnostic -> fix payload, for the CodeAction provider (v0.2.0).
  const diagnosticEntries = new WeakMap<vscode.Diagnostic, DiagnosticEntry>();
  let lastDiagnosticEntries: DiagnosticEntry[] = [];
  const updateDiagnostics = (): void => {
    diagnostics.clear();
    lastDiagnosticEntries = [];
    if (!provider.evidence || !provider.evidencePath) return;
    const entries = buildDiagnostics(provider.evidence);
    lastDiagnosticEntries = entries;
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
        diagnosticEntries.set(d, e);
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


  // ---- Quick fixes (v0.2.0) -------------------------------------
  // A CodeAction/tree item hands us a FixPayload (or a tree Node, or
  // a finding). Nothing here runs without the user invoking the
  // action; applying additionally needs a file pick + modal confirm.
  const toFixPayload = (arg: unknown): FixPayload | undefined => {
    if (!arg || typeof arg !== 'object') return undefined;
    const node = arg as { kind?: string; finding?: EvidenceFinding };
    const raw = (node.kind === 'finding' && node.finding ? node.finding : arg) as Partial<FixPayload> & { check?: string };
    if (typeof raw.check !== 'string') return undefined;
    return {
      check: raw.check,
      selector: typeof raw.selector === 'string' ? raw.selector : 'document',
      route: typeof raw.route === 'string' ? raw.route : '',
      fixHint: typeof raw.fixHint === 'string' ? raw.fixHint : undefined,
      suggestedFix:
        raw.suggestedFix && typeof raw.suggestedFix === 'object' ? raw.suggestedFix : undefined,
    };
  };

  const copySuggestedFix = async (arg: unknown): Promise<void> => {
    const payload = toFixPayload(arg);
    const text = payload ? fixText(payload) : undefined;
    if (!payload || !text) {
      void vscode.window.showWarningMessage(
        'ShotVerdict: this finding has no suggested fix to copy. Open the report for the fix hint.'
      );
      return;
    }
    await vscode.env.clipboard.writeText(text);
    void vscode.window.showInformationMessage(
      `ShotVerdict: suggested fix for ${payload.check} copied — review before applying.`
    );
  };

  const applySuggestedFix = async (arg: unknown): Promise<void> => {
    const payload = toFixPayload(arg);
    if (!payload) return;
    const verdict = applicableCss(payload.suggestedFix);
    if (!verdict.ok) {
      const copy = 'Copy Fix Instead';
      const choice = await vscode.window.showWarningMessage(
        `ShotVerdict: this suggested fix is copy-only (${verdict.reason}). ` +
          'It will not be written to a file automatically.',
        copy
      );
      if (choice === copy) await copySuggestedFix(payload);
      return;
    }
    const folders = vscode.workspace.workspaceFolders || [];
    if (!folders.length) {
      void vscode.window.showWarningMessage(
        'ShotVerdict: open a workspace folder first — the fix is only applied to a file inside your workspace.'
      );
      return;
    }

    // 1. Pick the target stylesheet (active editor first, then
    // conventional globals; generated/report dirs excluded).
    const found = await vscode.workspace.findFiles(
      '**/*.{css,scss,less,sass}',
      '**/{node_modules,shotverdict-report,dist,build,out,.next,.nuxt,coverage,vendor}/**',
      300
    );
    const activePath = vscode.window.activeTextEditor?.document.uri.fsPath;
    const candidates = rankStylesheetCandidates(
      found.map((uri) => uri.fsPath),
      activePath && isStylesheetPath(activePath) ? activePath : undefined
    );
    type Pick = vscode.QuickPickItem & { fsPath?: string; browse?: boolean; create?: boolean };
    const picks: Pick[] = candidates.map((fsPath) => ({
      label: `$(file-code) ${vscode.workspace.asRelativePath(fsPath)}`,
      description: fsPath === activePath ? 'active editor' : undefined,
      fsPath,
    }));
    picks.push({ label: '$(folder-opened) Choose another stylesheet…', browse: true });
    if (!candidates.length) {
      picks.unshift({
        label: '$(new-file) Create shotverdict-fixes.css in the workspace root',
        description: 'you must import it yourself — nothing imports it for you',
        create: true,
      });
    }
    const picked = await vscode.window.showQuickPick(picks, {
      title: `ShotVerdict: append ${payload.check} CSS fix to…`,
      placeHolder: 'Stylesheet that should receive the suggested rule (appended at the end)',
      matchOnDescription: true,
    });
    if (!picked) return;

    let targetPath: string;
    let createFile = false;
    if (picked.browse) {
      const chosen = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        filters: { Stylesheets: ['css', 'scss', 'less', 'sass'] },
        title: 'Choose the stylesheet to append the ShotVerdict fix to',
      });
      if (!chosen?.length) return;
      targetPath = chosen[0].fsPath;
    } else if (picked.create) {
      targetPath = path.join(folders[0].uri.fsPath, 'shotverdict-fixes.css');
      createFile = !fs.existsSync(targetPath);
    } else {
      targetPath = picked.fsPath as string;
    }

    // 2. Workspace-boundary check (incl. symlinks): never write
    // outside the workspace, whatever evidence or a dialog said.
    const insideWorkspace = (candidate: string): boolean =>
      folders.some((folder) => isPathInside(folder.uri.fsPath, candidate));
    let realTarget = targetPath;
    try {
      realTarget = fs.realpathSync(targetPath);
    } catch {
      // New file: realpath the parent instead.
      try {
        realTarget = path.join(fs.realpathSync(path.dirname(targetPath)), path.basename(targetPath));
      } catch { /* keep lexical path; boundary check below still applies */ }
    }
    if (!insideWorkspace(targetPath) || !insideWorkspace(realTarget)) {
      void vscode.window.showErrorMessage(
        `ShotVerdict: ${targetPath} is outside the workspace — fix not applied. Copy the fix instead if you meant that file.`
      );
      return;
    }

    const existingText = fs.existsSync(targetPath)
      ? fs.readFileSync(targetPath, 'utf8')
      : '';
    if (cssAlreadyPresent(existingText, verdict.css)) {
      const open = 'Open File';
      const choice = await vscode.window.showInformationMessage(
        `ShotVerdict: this exact rule is already in ${vscode.workspace.asRelativePath(targetPath)} — not appended again.`,
        open
      );
      if (choice === open) {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(targetPath));
        await vscode.window.showTextDocument(doc);
      }
      return;
    }

    // 3. Modal confirmation with the exact CSS. This is the gate:
    // invoking the quick fix alone never writes anything.
    const relative = vscode.workspace.asRelativePath(targetPath);
    const confirm = await vscode.window.showWarningMessage(
      `Append this suggested CSS to ${relative}?`,
      {
        modal: true,
        detail:
          `${payload.check} — ${payload.selector}${payload.route ? `\n${payload.route}` : ''}\n\n` +
          `${cssPreview(verdict.css)}\n\n` +
          (payload.suggestedFix?.note ? `${payload.suggestedFix.note}\n\n` : '') +
          'Appended at the end of the file, unsaved (undo with Ctrl+Z). ' +
          'The selector is the rendered element\'s — it may not be the source rule that styles it, ' +
          'and later/more-specific rules can still win. Review, save, then re-run ShotVerdict to confirm.' +
          (createFile ? '\n\nThis creates shotverdict-fixes.css; nothing imports it until you add the import.' : ''),
      },
      'Append CSS'
    );
    if (confirm !== 'Append CSS') return;

    // 4. Apply as a normal editor edit: dirty buffer, undoable,
    // not saved for you.
    if (createFile) fs.writeFileSync(targetPath, '', 'utf8');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(targetPath));
    const insertion = appendCssInsertion(document.getText(), payload);
    if (!insertion) {
      void vscode.window.showInformationMessage(
        'ShotVerdict: rule already present (or no longer applicable) — nothing appended.'
      );
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    const end = document.lineAt(document.lineCount - 1).range.end;
    edit.insert(document.uri, end, insertion);
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) {
      void vscode.window.showErrorMessage(
        `ShotVerdict: VS Code refused the edit to ${relative} — nothing was changed.`
      );
      return;
    }
    await vscode.window.showTextDocument(document);
    output.appendLine(
      redactText(`Appended suggested CSS fix (${payload.check}, ${payload.selector}) to ${relative} (unsaved).`)
    );
    void vscode.window.showInformationMessage(
      `ShotVerdict: CSS appended to ${relative} (unsaved). Review it, save, then re-run "ShotVerdict: Run on URL".`
    );
  };

  // CodeActions on ShotVerdict Problems diagnostics. Command-only:
  // deliberately no `action.edit`, so VS Code cannot apply anything
  // before the picker + confirmation above have run.
  const codeActionProvider: vscode.CodeActionProvider = {
    provideCodeActions(_document, _range, context) {
      const actions: vscode.CodeAction[] = [];
      for (const diagnostic of context.diagnostics) {
        if (diagnostic.source !== 'ShotVerdict') continue;
        const entry =
          diagnosticEntries.get(diagnostic) ||
          lastDiagnosticEntries.find(
            (e) => e.code === diagnostic.code && e.message === diagnostic.message
          );
        const payload: FixPayload | undefined =
          entry && entry.code !== 'incomplete'
            ? {
                check: entry.code,
                selector: entry.selector,
                route: entry.route,
                fixHint: entry.fixHint,
                suggestedFix: entry.suggestedFix,
              }
            : undefined;
        for (const descriptor of codeActionDescriptors(payload)) {
          const action = new vscode.CodeAction(
            descriptor.title,
            vscode.CodeActionKind.QuickFix
          );
          action.diagnostics = [diagnostic];
          action.isPreferred = descriptor.isPreferred;
          action.command =
            descriptor.kind === 'apply-css'
              ? { command: 'shotverdict.applySuggestedFix', title: descriptor.title, arguments: [payload] }
              : descriptor.kind === 'copy-fix'
                ? { command: 'shotverdict.copySuggestedFix', title: descriptor.title, arguments: [payload] }
                : { command: 'shotverdict.openReport', title: descriptor.title };
          actions.push(action);
        }
      }
      return actions;
    },
  };
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, codeActionProvider, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('shotverdict.runOnUrl', runOnUrl),
    vscode.commands.registerCommand('shotverdict.openReport', openReport),
    vscode.commands.registerCommand('shotverdict.openEvidence', openEvidence),
    vscode.commands.registerCommand('shotverdict.refreshFindings', loadEvidence),
    vscode.commands.registerCommand('shotverdict.showFinding', showFinding),
    vscode.commands.registerCommand('shotverdict.applySuggestedFix', applySuggestedFix),
    vscode.commands.registerCommand('shotverdict.copySuggestedFix', copySuggestedFix)
  );

  updateStatusBar();
  void loadEvidence();
}

export function deactivate(): void {
  // Subscriptions (tree, watcher, output channel) dispose themselves.
}
