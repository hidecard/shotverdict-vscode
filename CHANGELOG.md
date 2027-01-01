# Changelog

## 0.4.0

- Pinned CLI fallback bumped to `shotverdict@3.0.0` (was 2.7.0):
  the npx fallback now includes the Arabic/Devanagari and
  Ethiopic/Bengali clean fixtures with Bengali tofu/line-clipping
  coverage, Django/Rails and Laravel/Next.js form-state recipes,
  monorepo changed-only route mapping, Tamil/Sinhala
  tofu/line-clipping coverage (10 complex scripts), SvelteKit/Nuxt
  form recipes, and the multi-page EN/MM docs. 28 checks unchanged.
  Workspace-local binary preference unchanged; still never
  `@latest`.

## 0.3.0

- Pinned CLI fallback bumped to `shotverdict@2.7.0` (was 2.0.0):
  the npx fallback now includes the font-scale sweep
  (130/150/200 + 100%-vs-200% compare), the long-unbroken-string
  check (28 checks total), live dogfood, and the SvelteKit, Nuxt,
  Astro, Remix, SolidStart, Qwik, Angular, Ember and Phoenix
  framework adapters. Workspace-local binary preference unchanged;
  still never `@latest`.

## 0.2.0

- **CodeActions / quick fixes from `suggestedFix`:** every ShotVerdict
  Problems diagnostic (and Findings tree item, right-click) now
  offers: **Apply suggested CSS fix…** (pick a workspace stylesheet —
  active editor/globals first, `node_modules`/report/build dirs
  excluded — then a modal confirmation showing the exact CSS; the
  rule is appended with a provenance comment, unsaved and undoable,
  duplicates refused, targets outside the workspace refused),
  **Copy suggested fix** (css, else diff, else note), and **Open
  report**. Actions carry a command only, never a pre-baked edit, so
  nothing applies without you invoking the action and confirming.
  Diff/note-only fixes and unsafe CSS (`@import`, `url()`,
  `javascript:`, `</style>`, unbalanced/oversize) are copy-only —
  evidence is treated as untrusted. INCOMPLETE diagnostics offer
  Open report only.
- Pinned CLI fallback bumped to `shotverdict@2.0.0`.

## 0.1.2

- **Problems panel diagnostics:** findings appear in VS Code
  Problems (anchored to evidence.json), deduped across renders
  with occurrence count + render labels, worst severity kept,
  baselined findings skipped, INCOMPLETE renders as errors.
  Cleared when evidence is clean or gone.
- Pinned CLI fallback bumped to `shotverdict@1.9.0`
  (Django + Rails adapters).

## 0.1.1

- **Local binary preference + pinned npx:** Run on URL now prefers
  the workspace-local `node_modules/.bin/shotverdict`
  (`shotverdict.preferLocalBinary`, default on), else runs
  **pinned** `npx shotverdict@1.7.0` (`shotverdict.cliVersion`) —
  never an unpinned `@latest` download. `shotverdict.command`
  default is now empty (= auto); an explicit command still wins.
  The output channel names the resolved source.
- **Secret redaction:** URL userinfo and sensitive query
  parameters (token/api_key/secret/password/…) are `***` in the
  output channel, progress title, Findings tree, finding detail,
  and the stored last URL (the real URL is used for the run only).
  Older evidence files are redacted on read too.
- **Workspace-trust confirm:** in Restricted Mode, Run on URL asks
  for explicit confirmation before executing workspace code (local
  binary, `shotverdict.config.cjs` plugins, start command);
  `command`/`argsPrefix`/`extraArgs` are restricted
  configurations. `--start` in `extraArgs` also confirms.
- **Status bar:** PASS / error count / INCOMPLETE / running at a
  glance with renders + timing tooltip; click opens Findings.
  Tree header shows the timing summary; evidence
  `schemaVersion`/`timing` (CLI v1.7.0) are read when present.

## 0.1.0

- First release: "ShotVerdict: Run on URL" (runs the shotverdict CLI
  via npx, cancellable, output channel), Findings tree grouped by
  route from evidence.json (auto-refresh on file change, INCOMPLETE
  renders listed first), finding detail documents (measured values,
  fix hint, suggestedFix), "Open Report" (report.html in the
  browser) and "Open evidence.json" commands, settings for URL,
  output directory, command/args, fail-on level and extra CLI args.
