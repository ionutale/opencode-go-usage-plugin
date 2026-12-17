# OpenCode Go usage — Psychoscript desktop GUI (0.13.0)

Date: 2026-12-17
Status: implemented

## Problem

OpenCode Desktop 2.6.0 replaced the legacy Electron/SolidJS GUI plugin runtime
with Psychoscript plugins: a folder with a `plugin.toml` manifest and CommonJS
source, loaded directly by the app. The 0.12.0 package exported
`./gui-experimental` as a prebuilt `dist/gui-experimental.cjs` bundle, so on
2.6.0 the server now logs

```text
legacy Electron .cjs GUI bundle is no longer supported; migrate to Psychoscript plugin.toml
```

and the desktop app draws no rings. The server part, the TUI sidebar, and the
`go-usage` RPC are unaffected.

## Decision

Rewrite the desktop half as a Psychoscript GUI plugin folder (`gui/`) as
described in the 2.6.0 GUI plugin guide, point `./gui-experimental` at
`gui/plugin.toml`, and delete the legacy Solid/Electron source and Vite bundle
(`src/gui.tsx`, `vite.config.ts`, `dist/gui-experimental.cjs`, `build:gui`,
`vite`, `vite-plugin-solid`). Ship one version, 0.13.0, for OpenCode Desktop
2.6.0 and newer.

## Design

- **Manifest** (`gui/plugin.toml`): id `opencode-go-usage`, name `OpenCode Go usage`,
  version matching the package, `contract = "1.20"`, `entry = "init.js"`, and
  `capabilities = ["server-write"]`. `server-write` is what OpenCode requires
  for `Server.RpcAsync`, even though the plugin only calls the read-only
  `getAll` method; the first-run trust prompt lists it.
- **Window half** (`gui/init.js`):
  - Registers the `session.header` slot `rings` at order `-10` (same position as
    the legacy `session.header` contribution) and the `usage` dialog
    (`normal`, `standard`, radius `12`, `hideScrollbar`).
  - Polls `Server.RpcAsync("go-usage", "getAll", input, { timeout: 15, server, directory })`
    immediately and every 10 minutes. `server` and `directory` come from the
    routed session (`Sessions.Routed()`), matching the old location-scoped RPC
    client; with no routed session it uses the window's default server and no
    folder. A location change resets the rings to loading and starts a fresh
    poll. A generation counter plus a request sequence drops stale answers.
  - Pressing the rings sends `{ fresh: true }` and calls `Dialog.Open("usage")`.
  - While the dialog is open, a `task.delay` wake is scheduled at the next
    minute boundary where a reset countdown label changes; the redraw schedules
    the following wake. `onDismiss` and `ctx.Disposing` cancel timers.
- **View** (`gui/view.js`): native `ui.*` nodes and semantic tokens only.
  - Three concentric `ui.progressCircle` rings (sizes 16, 12, 8 pt; stroke
    1.5 pt; pinned at offsets 0, 2, 4 inside a 16 pt box; 26 pt `role: "button"`
    wrapper with `label`/`help` summary and hover/press fills). A 1.5 pt stroke
    keeps the three tracks separated; the first 2 pt prototype merged into a
    solid disc.
  - Thresholds match the TUI: `status-success` < 50%, `status-warning` 50–74%,
    `status-danger` ≥ 75%; invalid/missing numbers use `icon-weaker`. While
    loading/error the rings are dimmed to `opacity: 0.45`.
  - Dialog body uses `ui.dialogHeader` (title from the catalog, host close
    label `ui.common.close`), then one `ui.frame` card per credential: label, an
    `Active` pill (`status-success-bg` / `status-success`), three window rows
    (label, bold percentage in its usage color, `· resets in …`), the
    credential's own error or `Usage unavailable`, and `cached` when stale.
    Empty and error states keep the legacy text.
- **Pure helpers** (`gui/format.js`): RPC body unwrapping for both raw
  `{ output }` and transport `{ data: { output } }` shapes; error text for
  declared `rpc.go-usage.*` types (same wording as the TUI), message fallbacks,
  timeout text, and transport errors; usage tone/color tokens; header summary;
  countdown bucket and next-minute wait; a pure ISO-8601 parser so the GUI does
  not depend on `Date`.
- **Messages** (`gui/locales/en.json`): the old inline keys moved to the app
  catalog format, read with `I18n.T`.
- **Tests** (`src/gui.test.ts`): load the CommonJS GUI through a fake host
  (`require` map, node-producing `@opencode/ui`, fake `task` timers/signals/
  services) and cover the slot and dialog registrations, RPC arguments and
  freshness, no-session scope, location changes, 10-minute polling and
  disposal, countdown wakes, loading/ok/error rendering, ring geometry and
  colors, all dialog copy/error/stale states, pure format helpers, and package/
  manifest/locale wiring. `gui/tsconfig.json` extends
  `@opencode/plugin/gui-experimental/tsconfig.json` with `checkJs: true`;
  `pnpm typecheck:gui` checks the GUI against the Psychoscript declarations.
- **Packaging**: `@opencode/plugin` moves to `^2.6.0` (types and the
  `gui-experimental` declarations), `exports["./gui-experimental"]` is
  `./gui/plugin.toml`, `files` includes `gui` (and excludes `gui/tsconfig.json`).

## Verification

- `OpenCode --plugin-dir gui --plugin-index` on OpenCode Desktop 2.6.0 prints
  `plugin: opencode-go-usage 0.13.0 (contract 1.20, Dev, On)` and
  `slot: opencode-go-usage.rings session.header (order -10)`.
- Headless `--snap` of the `session` scene renders the three-ring control;
  `--tree` shows the button (`role: button`, label/help summary, 26×26 pt) and
  the 16/12/8 pt rings at 0/2/4. A scripted click opens the app's native dialog
  with the header and empty/error body.
- A temporary fixture window half reusing `gui/view.js` produced real
  screenshots of the colored rings (8/67/31% active credential) and the dialog
  with Work/Active, Personal, Backup `not connected`, colored percentages, and
  countdowns.
- `pnpm test` (202 tests, 12 files), `pnpm typecheck`, `pnpm typecheck:gui`.
- The headless `session` scene has no connected local server, so the screenshot
  shows the transport-error text; live `getAll` payloads are covered by the
  fake-host tests and stay wired to the unchanged server plugin's `go-usage` RPC.

## Sources

- OpenCode v2.6.0 release notes (breaking changes: GUI plugins move to
  Psychoscript; `server` and `tui` entrypoints keep working):
  https://github.com/anomalyco/opencode/releases/tag/v2.6.0
- GUI plugin guide (package export, folder layout, capabilities, run/reload):
  https://github.com/anomalyco/opencode/blob/v2.6.0/services/site/src/docs/content/build/plugins/gui/index.mdx
- Plugin API reference, contract 1.21 (WindowContext, AddSlot, AddDialog,
  Server.RpcAsync, ui.progressCircle, semantic tokens, DialogSpec):
  https://github.com/anomalyco/opencode/blob/v2.6.0/packages/desktop/crates/opencode-plugin-spec/docs/api.md
- Plugin RPC guide (GUI calls RPC by id via `Server.RpcAsync`; needs
  `server-write`):
  https://github.com/anomalyco/opencode/blob/v2.6.0/services/site/src/docs/content/build/plugins/rpc.mdx
- Writing a plugin (CommonJS only, locales, trust and capabilities):
  https://github.com/anomalyco/opencode/blob/v2.6.0/packages/desktop/crates/opencode-plugin-spec/docs/writing-a-plugin.md
