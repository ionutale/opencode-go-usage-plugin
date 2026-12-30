# opencode-go-usage-plugin

Unofficial [OpenCode](https://opencode.ai) plugin for **OpenCode Go plan usage**,
with **optional automatic account failover**.

- **Usage** — rolling, weekly, and monthly quota in the terminal sidebar and as
  three activity rings in the OpenCode Desktop session header. Click the rings to
  see every Account of the OpenCode Go provider at once.
- **Failover (opt-in)** — when enabled, keeps the Account whose quota expires
  first active; when a window blocks, it switches to the next available Account
  and retries.

![The usage rings in the session header](docs/screenshots/header-rings.png)

*Preview of the desktop control, drawn from the widget's own layout and usage
colors. Unofficial community plugin; not affiliated with OpenCode.*

The display always loads. Failover is opt-in: set `"failover": true` to enable
it. The failover code used to live in a separate repository; it is now part of
this package.

## Requirements

- OpenCode V2 (server/TUI tested with 2.3.2 and 2.6.6; desktop tested with
  2.6.0 and 2.6.6)
- An OpenCode Go subscription, connected with `/connect` → **OpenCode Go** (on
  OpenCode 2.6, the provider's Accounts are the `opencode` integration
  connections shown in Settings)
- For failover: **two or more** Accounts and `"failover": true`; with one, the
  failover half does nothing
- For the terminal sidebar: about 34 columns of width for all three rows
- For the desktop rings: OpenCode Desktop 2.6.0 or newer (the GUI half is a
  Psychoscript plugin; earlier desktop builds only load the removed legacy
  bundle), with the plugin in your global `opencode.json(c)`
- Tested on macOS; Linux should work; Windows is untested

## Install

```sh
opencode plugin add github:ionutale/opencode-go-usage-plugin
```

The command installs the **display**; failover is off by default. To enable
failover, use the object form in your global `opencode.json(c)`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:ionutale/opencode-go-usage-plugin",
      "options": { "failover": true },
    },
  ],
}
```

Omit `failover` (or set it to `false`) to keep the display-only behavior. If you
already added the plugin as a string, replace that entry with the object above.

The plugin has a server part, a TUI part, and a desktop GUI part. The terminal
sidebar and the desktop rings appear automatically; no separate install step.
On OpenCode Desktop 2.6.0+, the first run asks you to enable **OpenCode Go
usage** and lists the one capability it requests: `server-write`, which OpenCode
requires for `Server.RpcAsync` calls such as the read-only `go-usage` RPC. The
app asks again if the plugin's files change.

The plugin follows the same Accounts as the provider in OpenCode Settings. On
OpenCode 2.6, the OpenCode Go provider (`opencode-go`) reads the `opencode`
integration, so the dialog lists the Accounts from its account picker (for
example `jhonyourangel1`, `Personal`, `1-workspace`). On older OpenCode versions
it uses the legacy `opencode-go` API-key connections; those legacy keys are not
listed while the provider reads `opencode`.

## What you see

### Terminal sidebar

```text
Rolling  ████░░░░░░   40%  1h 13m
Weekly   ████████░░   77%  6h 10m
Monthly  ██████░░░░   64%  7d 16h
```

| Row     | Window                              | Resets                                                                                 |
| ------- | ----------------------------------- | -------------------------------------------------------------------------------------- |
| Rolling | Short-term burst limit (~5h)        | Counts down to the API's reset time for the short-term window                          |
| Weekly  | Weekly allotment                    | Counts down to the weekly boundary                                                     |
| Monthly | Full monthly allotment for the plan | Counts down to your subscription's monthly reset (anchored — not the 1st of the month) |

- Bar and percentage color: **green < 50%**, **yellow 50–74%**, **red ≥ 75%**.
- Data refreshes every 10 minutes; the reset countdown ticks every 30 seconds.
- Percentages are *used* amounts, same as the console dashboard.
- If the API is unreachable, the last good values stay on screen (dimmed) for up
  to 5 minutes.

### OpenCode Desktop

Desktop has no terminal sidebar, so the plugin puts a small three-ring control
at the start of the session header's action row, before the context indicator
and usage numbers:

- Three concentric rings — rolling, weekly, monthly, outside in — fill with the
  active Account's percentages. Each ring is colored by its own usage:
  green < 50%, yellow 50–74%, red ≥ 75%.
- Hovering shows the three numbers; clicking refreshes immediately and opens **OpenCode Go usage**, a list
  of every Account in the OpenCode Go provider's integration.
- Each Account in the list shows its own three windows with the countdown to
  each reset, an **Active** badge on the Account selected in OpenCode Settings,
  and its own error (`not connected`, `reconnect account`, `check API key`,
  `Go plan required`, `unreachable`) when a read fails. Every percentage is
  colored by its own usage with the same thresholds; one bad Account never hides
  the others. Accounts are grouped into two sections: **Monthly quota remaining**
  on top (monthly quota is readable and below 100%) and **No monthly quota left**
  below (monthly quota exhausted or usage unavailable). Accounts keep the
  Settings picker's label order within each section (duplicate labels are kept
  as OpenCode reports them), and Accounts with an error are never chosen for
  switching.
- The list refreshes every 10 minutes, and immediately when you click the rings;
  countdowns update when their minute changes. Cached values are marked `cached`
  for up to 5 minutes.

![The OpenCode Go usage dialog](docs/screenshots/usage-dialog.png)

*Preview: Accounts with monthly quota remaining, then those with no monthly
quota left, each with three windows, usage colors, reset countdowns, and its
own error.*

The desktop half is the `./gui-experimental` part: a Psychoscript `plugin.toml`
plugin folder (`gui/`) that OpenCode Desktop 2.6.0+ loads directly, with no build
step. It calls the server plugin's `go-usage` RPC through `Server.RpcAsync`,
which is why `gui/plugin.toml` declares the `server-write` capability. It needs
the plugin in your global `opencode.json(c)`; the desktop app does not read
`cli.json`. The GUI API is experimental upstream and may change between OpenCode
releases.

## Automatic failover

**Opt-in.** Failover runs only when the plugin options include
`"failover": true`. Without it, the plugin only displays usage and never changes
the active Account.

**Before a turn and every `evaluateIntervalMs`** (10 minutes by default):
the plugin fetches usage for every Account of the provider's integration and
orders the eligible ones by monthly renewal, then weekly reset, then rolling
reset, then `credentialOrder`, then greater headroom. An Account is eligible
while its monthly renewal is in the future, all three windows are `ok` and below
100%, and its monthly usage is below `proactiveThreshold`. A past monthly
renewal is **expired** and is skipped; a `100%` or non-`ok` window is
**exhausted** and is skipped until it resets. If the first eligible Account is
not active, the plugin activates it — the same switch as choosing the Account in
OpenCode Settings. The prompt hook skips sessions on another provider; the
background timer keeps the active Account aligned.

On OpenCode 2.6 the `opencode` integration is shared by the `opencode-go` and
`opencode` providers, so activating an Account also changes the Account used by
the `opencode` provider. Failover triggers only for `opencode-go` sessions and
limit errors.

There is no short-window floor by default (`minHeadroom: 0`): the active Account
is used until any rolling, weekly, or monthly window hits 100%. A weekly or
rolling hit can error the current turn; the reactive path rotates and retries on
the next Account. After the window resets, the earliest-renewing Account
returns. Set `minHeadroom` above 0 to bridge before the block instead.

**After a limit error** (a Go limit, 429/402, or a limit-shaped message): the
plugin re-reads usage, activates the next eligible Account in the same
timestamp order, and asks OpenCode to retry the same request immediately. Each
Account is tried at most once per turn.

A bare `429` is treated as a **rate limit**, not quota exhaustion: if the active
Account's usage still shows headroom, the plugin leaves the retry delay to
OpenCode instead of rotating. Without this check, one rate-limit rejection turns
into a rotation storm — each retry is another request, often on a fresh Account
that is limited in the same burst. A named Go/quota error rotates regardless,
and degraded mode (usage unavailable) still rotates blind.

**When every Account is blocked**: the turn waits until an Account can serve
again — until *every* blocking window on it has reset, not just the first one —
and then continues, up to `maxWaitMs` (default five minutes). If every Account
was already tried and no window reset is pending, the error surfaces instead of
a buffer-only retry.

### What it never does

- Switch on an error that is not a usage or Go limit (a 400, an aborted turn, a
  tool failure).
- Throw an error into OpenCode: every failure inside a hook is caught and logged.
- Rotate more than once per Account per turn.
- Trigger a switch for any provider other than `opencode-go` (the shared
  `opencode` integration Account still changes as the side effect of activating
  it, just as in Settings).

### Failover limits

- If a usage window resets days away (a blocked weekly or monthly window), the
  turn waits that long; OpenCode's own retry attempt cap may end it first.
- If an Account's usage cannot be read (or its OAuth sign-in is rejected), that
  Account is treated as unmeasured and the plugin rotates blind on a limit
  error, then re-checks.
- Usage percentages are coarse; the decisions are only as precise as they are.
- There is no short-window floor by default. A weekly or rolling window can hit
  100% mid-turn; the active Account then blocks, the turn errors, and the
  reactive path rotates. Set `minHeadroom` above 0 to bridge before the block.
- The queue drains in monthly-renewal order and does not keep a reserve. If your
  total demand is below total capacity, some quota must go unused; the policy
  puts the unavoidable remainder on the latest-renewing Account. Set
  `proactiveThreshold` below 100 or `minHeadroom` above 0 to stop earlier.
- The 10-minute evaluation can change the global Account while a long turn is
  running. The in-flight request keeps its Account, but the next model call in
  that turn may use the new Account. Set `evaluateIntervalMs` to `0` to evaluate
  only at prompt admission.
- The active Account is global. A proactive switch in one session changes the
  Account the next request in another session uses; the plugin cannot pin an
  Account per in-flight turn.
- The usage endpoint follows the Console origin in each Account's metadata
  (`https://opencode.ai` by default), and the failover log is fixed to
  `~/.local/share/opencode/go-failover.log`; neither is configurable.

## Options

```jsonc
{
  "plugins": [
    {
      "package": "github:ionutale/opencode-go-usage-plugin",
      "options": {
        "failover": true,
        "proactiveThreshold": 100,
        "minHeadroom": 0,
        "evaluateIntervalMs": 600000,
        "credentialOrder": ["Work", "Personal"],
      },
    },
  ],
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `failover` | `false` | Opt in to automatic Account switching; the display always loads |
| `credentialOrder` | `[]` | Preferred order, by Account label or credential ID; breaks ties after the three timestamps |
| `proactiveThreshold` | `100` | Monthly drain threshold; `100` uses the Account until the monthly window is exhausted; `0` disables proactive switching |
| `minHeadroom` | `0` | Optional floor across all windows; `0` uses the Account until a window hits 100% |
| `evaluateIntervalMs` | `600000` | Fetch fresh usage and re-evaluate every 10 minutes; `0` evaluates only at prompt admission |
| `usageCacheMs` | `10000` | Failover's own usage cache lifetime; the 10-minute timer bypasses it |
| `waitBufferMs` | `5000` | Added to a window reset before retrying |
| `maxWaitMs` | `300000` | Maximum wait before the error is handed back to OpenCode (five minutes) |
| `notify` | `false` | Post a short session message when the plugin switches or waits |

The usage display ignores these options; it always polls the official endpoint.

## How it works

```text
TUI sidebar      ──RPC──┐
Desktop rings    ──RPC──┼──▶ server plugin ──HTTPS──▶ <console origin>/zen/go/v1/usage
prompt / retry hooks ───┘         │
                                  └──▶ integration API: read Provider Accounts, resolve credential, activate Account
```

- The **server plugin** asks `ctx.provider.get` which integration the
  `opencode-go` provider reads (`opencode` on OpenCode 2.6, `opencode-go` on
  older versions), lists that integration's credential connections as Accounts,
  and resolves each Account's OAuth access token or API key (OpenCode refreshes
  expiring OAuth credentials during resolve). It fetches usage with
  `Authorization: Bearer <token>` and `x-opencode-org-id: <metadata.orgID>` and
  caches per Account for 15 seconds. Credentials are used only in that header
  and are never exposed to the TUI or the desktop app.
- The **TUI plugin** calls the typed RPC `get` (id `go-usage`) every 10 minutes
  and renders `sidebar.footer`.
- The **desktop GUI plugin** is a Psychoscript plugin folder (`gui/`); its header
  control calls `getAll` for every Account through `Server.RpcAsync` and renders
  the rings and the all-Accounts dialog.
- When `failover` is enabled, the **failover hooks** run server-side, at prompt
  admission and on a limit retry, and activate a different Account through the
  credential API (the same switch as the Settings account picker).
- Because the fetches happen server-side, both widgets also work when your CLI is
  connected to a remote server.

### Dependency note

The plugin runs inside OpenCode's plugin SDK. A dependency audit may report
transitive advisories in that SDK's packaging/build tooling. This repo pins
patched `seroval`, `seroval-plugins`, `undici`, `ip-address`, and `@babel/core`;
the remaining `glob`/`minimatch` advisories are build/package tooling, not the
usage path. Usage keys go only to the fixed official endpoint.

Endpoint shipped in [anomalyco/opencode#16513](https://github.com/anomalyco/opencode/pull/16513).

## Log

Failover decisions append one line to `~/.local/share/opencode/go-failover.log`:

```text
2026-11-19T18:58:06.098Z [go-failover] switched to drain the soonest renewal (monthly 18%): Personal (95 points of headroom, renews in 12d 6h)
2026-11-19T18:58:06.498Z [go-failover] rotated after a limit error: Work (76 points of headroom, renews in 5d 3h)
2026-11-19T18:58:06.498Z [go-failover] all accounts blocked, waiting 7200s for the next window
2026-11-21T18:32:51.000Z [go-failover] 429 at 33% looks like a rate limit, not quota; leaving the retry delay to OpenCode
```

Credentials (API keys and OAuth tokens) are never logged, stored, or written by
the plugin.

## Troubleshooting

| Shows | Meaning | Fix |
| --- | --- | --- |
| `Go usage: not connected` | No active Account connection found on the provider's integration | Run `/connect` and pick OpenCode Go, or select an Account in Settings |
| `Go usage: reconnect account` | The OAuth sign-in for the active Account was rejected (HTTP 401) | Reconnect that Account in Settings → OpenCode Go |
| `Go usage: check API key` | An API-key connection was rejected (HTTP 401) | Re-run `/connect` with a fresh key from the console |
| `Go usage: Go plan required` | The Account's workspace has no Go subscription (HTTP 403) | Subscribe to Go or choose an Account that has Go |
| `Go usage: unreachable` | Network/API problem with no usable cached data | Retry shortly; check opencode.ai status |
| Dimmed numbers / `cached` | Showing the last successful fetch (up to 5 minutes) | Usually resolves on the next refresh |
| Failover does nothing | Failover is not enabled, fewer than two Accounts, the active Account is already the Target, or you are on another provider | Set `"failover": true`, add another Account; failover only manages `opencode-go` sessions |

On desktop, if the rings never appear, open **Settings > Extensions > Plugins**.
The plugin is listed there with a switch and **Reload**. Approve its
`server-write` capability when the app asks; OpenCode asks again when the
plugin's files change. A plugin whose id collides with one of the app's is
listed as not loaded.

## Token usage view moved in 0.3.0

The filterable token usage dashboard and quick view now live in the separate
[opencode-token-usage-dashboard](https://github.com/ionutale/opencode-token-usage-dashboard)
plugin. Install it alongside this plugin:

```sh
opencode plugin add github:ionutale/opencode-token-usage-dashboard
```

This plugin keeps the sidebar, the header rings, and the read-only `go-usage`
RPC. The dashboard uses that RPC for official quota bars and the burn forecast
when both plugins are installed.

## Development

```sh
pnpm install
pnpm build:tui     # rebuild dist/tui.js after editing src/tui.tsx
pnpm test          # 224 unit tests, including provider Accounts, failover and GUI logic
pnpm typecheck     # tsc --noEmit
pnpm typecheck:gui # tsc --noEmit -p gui/tsconfig.json (Psychoscript declarations)
pnpm screenshots   # regenerate the README previews in docs/screenshots
pnpm smoke         # live call via the active provider Account (needs OpenCode running) or OPENCODE_API_KEY
```

The published `./tui` entry is the prebuilt `dist/tui.js`, committed to the
repo. OpenTUI's Solid plugin does not compile JSX inside `node_modules`, so
packaged installs need this prebuilt file; run `pnpm build:tui` after editing
`src/tui.tsx`. (The script is deliberately not named `build`: OpenCode runs a
plugin's `build` script during package preparation, before its dependencies
are available.)

The published `./gui-experimental` entry is the uncompiled Psychoscript folder
`gui/`: `plugin.toml`, `init.js` (the window half), `view.js` (declarative UI
nodes), `format.js` (pure response, countdown and color helpers), and
`locales/en.json`. Desktop loads the CommonJS source directly, so there is no
GUI build step. OpenCode Desktop 2.6.0 removed the earlier Electron/Solid GUI
runtime (`@opencode/plugin/gui`, `src/gui.tsx`, and the prebuilt
`dist/gui-experimental.cjs` bundle), so the plugin ships only the Psychoscript
GUI. `gui/tsconfig.json` extends `@opencode/plugin/gui-experimental/tsconfig.json`
and `pnpm typecheck:gui` checks the files against the Psychoscript declarations.

Provider resolution and usage plumbing live in `src/provider.ts` (`opencode` on
OpenCode 2.6, `opencode-go` fallback for older hosts), `src/credential.ts`
(OAuth/API-key resolution and `x-opencode-org-id` headers), `src/accounts.ts`
(provider Accounts) and `src/service.ts` (usage read, cache, stale fallback,
OAuth `reauth` vs API-key `unauthorized`). Failover code lives in
`src/failover/`: `policy.ts` is the pure decision logic, `accounts.ts` reads and
activates provider Accounts, `usage.ts` is its own cached client, and `log.ts`
writes the decision log. Design notes are in
`docs/superpowers/specs/2026-12-23-provider-aligned-accounts-design.md` and
`docs/adr/0002-provider-aligned-accounts.md`.

To test a local checkout in OpenCode, add its path to the `plugins` list of your
global `opencode.json(c)` and open a session. The RPCs are also callable
directly:

```sh
opencode api post /api/rpc/go-usage/get --data '{"input":{}}'
opencode api post /api/rpc/go-usage/getAll --data '{"input":{}}'
```

## License

MIT © 2026 Ion Utale
