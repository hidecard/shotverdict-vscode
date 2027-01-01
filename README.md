# ShotVerdict for VS Code

Visual QA + passive web security QA for AI-built apps, without leaving
the editor. [ShotVerdict](https://github.com/hidecard/shotverdict)
renders your app on phone + desktop, light + dark (Chromium, Firefox
or WebKit) and reports measured findings — horizontal overflow,
clipped text, WCAG AA contrast, tap targets under 44x44, tofu glyphs
and line-clipping for complex scripts, focus-visible, reduced-motion,
console errors, and passive security checks (headers, SRI, cookies,
mixed content…). Passive only — not a pentest. No cloud, no API key.

**Problems panel + quick fixes (0.2.0), CLI pin 2.7.0 (0.3.0):** findings appear in VS Code
Problems, deduped across renders (INCOMPLETE renders as errors), and
each diagnostic offers quick fixes from the evidence `suggestedFix`:
apply the CSS to a workspace stylesheet, copy the fix, or open the
report. Nothing is ever auto-applied — see below.

## What this extension does

- **ShotVerdict: Run on URL** (Command Palette, or the play button in
  the ShotVerdict activity-bar view) — prompts for a URL (last run /
  `shotverdict.url` prefilled), runs the `shotverdict` CLI in your
  workspace, streams output to the ShotVerdict output channel, and
  reports PASS / findings / could-not-run. Exit 1 (findings) is not
  an error state; exit 2 (INCOMPLETE render, unreachable URL) is
  reported as **not checked, not clean**.
- **Findings tree** (ShotVerdict icon in the activity bar) — reads
  `evidence.json` from the report directory and groups findings by
  route, errors first, with viewport/theme/scenario labels. It
  refreshes automatically when `evidence.json` changes, so CLI and
  CI runs show up too. INCOMPLETE renders are listed at the top.
  Click a finding for its detail: measured values, fix hint, and the
  machine-applicable `suggestedFix` (css/diff) when present.
- **Quick fixes (Problems lightbulb / Findings right-click)** — from
  each finding's `suggestedFix`:
  - **Apply suggested CSS fix…** — pick a workspace stylesheet
    (`.css/.scss/.less/.sass`; active editor and conventional globals
    first, `node_modules`/report/build dirs excluded), then confirm
    in a modal showing the exact CSS. The rule is appended at the end
    of the file with a provenance comment, **unsaved** — review it,
    undo with Ctrl+Z if wrong, save, and re-run to confirm. An exact
    duplicate already in the file is not appended again, and targets
    outside the workspace (symlinks included) are refused. If no
    stylesheet exists you may create `shotverdict-fixes.css`, but
    nothing imports it until you add the import yourself.
  - **Copy suggested fix** — CSS, else diff, else the fix note, to
    the clipboard. Diff/note-only fixes (e.g. security headers) are
    copy-only, as is CSS that could load remote content or break out
    of a stylesheet (`@import`, `url()`, `javascript:`, `</style>`,
    unbalanced/oversize) — evidence can come from CI or a plugin, so
    it is treated as untrusted.
  - **Open report** — the annotated crop behind the finding.
  Quick-fix actions carry a command only, never a pre-baked edit, so
  VS Code cannot apply anything before you pick a file and confirm.
- **ShotVerdict: Open Report** — opens `report.html` (annotated
  screenshot crops) in your browser.
- **ShotVerdict: Open evidence.json** — the raw machine-readable
  evidence, for agents and scripts.
- **ShotVerdict: Refresh Findings** — re-read `evidence.json` now.
- **Status bar** — PASS / error count / INCOMPLETE / running at a
  glance (renders + timing in the tooltip); click opens Findings.
- **Local binary first, pinned npx fallback** — the workspace's
  `node_modules/.bin/shotverdict` wins when present; otherwise
  `npx shotverdict@2.7.0` (pinned, never `@latest`).
- **Secret redaction + workspace trust** — token/password URL
  parameters are `***` in the output channel, tree, finding
  detail and stored last URL. In Restricted Mode (untrusted
  workspace), Run on URL asks before executing workspace code;
  `--start` in extra args asks too.

## Requirements

- Node.js on your PATH: by default the extension prefers the
  workspace-local `node_modules/.bin/shotverdict`; without one it
  runs pinned `npx shotverdict@2.7.0 check <url>`, which downloads
  that exact [shotverdict](https://www.npmjs.com/package/shotverdict)
  version on first use. Playwright's Chromium must be installed once:
  `npx playwright install chromium` (add `--with-deps` on Linux).
  `npx shotverdict doctor` tells you exactly what is missing.
- A running app to check (dev server, preview build, or a live URL).

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `shotverdict.url` | `http://localhost:3000` | URL offered by Run on URL |
| `shotverdict.outputDir` | `shotverdict-report` | Report dir (relative to workspace root, or absolute) |
| `shotverdict.command` | *(auto)* | Executable; empty = local binary, else pinned npx. Set a binary path, or `node` + argsPrefix for a local build |
| `shotverdict.preferLocalBinary` | `true` | Prefer `node_modules/.bin/shotverdict` over npx |
| `shotverdict.cliVersion` | `2.7.0` | Pinned version for the npx fallback |
| `shotverdict.argsPrefix` | `[]` | Args before `check`, e.g. `["/path/to/shotverdict/dist/cli.js"]` |
| `shotverdict.failOn` | `error` | `error` / `warn` / `never` (CLI `--fail-on`) |
| `shotverdict.extraArgs` | `[]` | Extra CLI args, e.g. `["--expand", "40", "--reduced-motion"]` |

A `shotverdict.config.json` (or `shotverdict.config.cjs` with
custom-check plugins) in the workspace is picked up by the CLI
automatically — routes, viewports, scenarios, security profile,
ignore rules with reasons, and plugins all apply to extension runs.

## Development

```bash
npm install
npm run compile   # tsc -> out/
npm test          # compile + unit tests for the evidence logic
```

Press F5 (Run Extension) to try it in an Extension Development Host.
`npm run package` builds a `.vsix` with vsce.

The evidence/tree logic lives in `src/evidence.ts` and the quick-fix
logic (which actions a finding gets, CSS safety, duplicate detection,
stylesheet ranking, workspace boundary) in `src/fixes.ts`, both with
no `vscode` import, so they are unit-tested with plain `node --test`;
`src/extension.ts` is the thin VS Code shell (commands, tree and
CodeAction providers, CLI spawn).

## Honest limits

- The extension shells out to the CLI; it does not bundle a browser.
  First `npx` run downloads the package (and Playwright needs its
  Chromium installed once, see Requirements).
- Findings are measured on the rendered page; the extension cannot
  map a selector back to a source line, so diagnostics anchor to
  `evidence.json` and the report's annotated crops are the evidence.
  An applied CSS fix is appended to the stylesheet you pick — the
  rendered selector may not be the source rule that styles the
  element, and later or more-specific rules can still win. It is a
  starting point: re-running the check is the proof.
- Security checks are passive (headers, cookie flags, rendered DOM),
  not a penetration test.

## License

MIT. ShotVerdict itself: https://github.com/hidecard/shotverdict
