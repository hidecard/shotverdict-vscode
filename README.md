# ShotVerdict for VS Code

Visual QA + passive web security QA for AI-built apps, without leaving
the editor. [ShotVerdict](https://github.com/hidecard/shotverdict)
renders your app on phone + desktop, light + dark (Chromium, Firefox
or WebKit) and reports measured findings — horizontal overflow,
clipped text, WCAG AA contrast, tap targets under 44x44, tofu glyphs
and line-clipping for complex scripts, focus-visible, reduced-motion,
console errors, and passive security checks (headers, SRI, cookies,
mixed content…). Passive only — not a pentest. No cloud, no API key.

**Problems panel (0.1.2):** findings also appear in VS Code Problems, deduped across renders; INCOMPLETE renders show as errors.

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
- **ShotVerdict: Open Report** — opens `report.html` (annotated
  screenshot crops) in your browser.
- **ShotVerdict: Open evidence.json** — the raw machine-readable
  evidence, for agents and scripts.
- **ShotVerdict: Refresh Findings** — re-read `evidence.json` now.
- **Status bar** — PASS / error count / INCOMPLETE / running at a
  glance (renders + timing in the tooltip); click opens Findings.
- **Local binary first, pinned npx fallback** — the workspace's
  `node_modules/.bin/shotverdict` wins when present; otherwise
  `npx shotverdict@1.9.0` (pinned, never `@latest`).
- **Secret redaction + workspace trust** — token/password URL
  parameters are `***` in the output channel, tree, finding
  detail and stored last URL. In Restricted Mode (untrusted
  workspace), Run on URL asks before executing workspace code;
  `--start` in extra args asks too.

## Requirements

- Node.js on your PATH: by default the extension prefers the
  workspace-local `node_modules/.bin/shotverdict`; without one it
  runs pinned `npx shotverdict@1.9.0 check <url>`, which downloads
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
| `shotverdict.cliVersion` | `1.9.0` | Pinned version for the npx fallback |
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

The evidence/tree logic lives in `src/evidence.ts` with no `vscode`
import, so it is unit-tested with plain `node --test`; `src/extension.ts`
is the thin VS Code shell (commands, tree provider, CLI spawn).

## Honest limits

- The extension shells out to the CLI; it does not bundle a browser.
  First `npx` run downloads the package (and Playwright needs its
  Chromium installed once, see Requirements).
- Findings are measured on the rendered page; the extension cannot
  map a selector back to a source line, so there are no editor
  squiggles — the report's annotated crops are the evidence.
- Security checks are passive (headers, cookie flags, rendered DOM),
  not a penetration test.

## License

MIT. ShotVerdict itself: https://github.com/hidecard/shotverdict
