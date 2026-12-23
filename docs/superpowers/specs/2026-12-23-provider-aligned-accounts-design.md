# Provider-aligned OpenCode Go Accounts and automatic switching

Date: 2026-12-23
Status: accepted
Related: `docs/adr/0002-provider-aligned-accounts.md`, `GLOSSARY.md`

## Problem

On OpenCode 2.6.6 the `opencode-go` Provider reports
`integrationID: "opencode"`. Its account picker lists the 7 `opencode`
integration credentials (`jhonyourangel1` active, `1-workspace` ×2,
`2-workspace`, `Default`, `Personal` ×2). The plugin instead read the legacy
`opencode-go` integration API keys (`OpenCode Go 3` active, `aiu`,
`OpenCode Go 2`, `OpenCode Go`), all of which were blocked (100% or 403), so:

- the dialog's Active badge and account list did not match OpenCode Settings;
- failover logged `all accounts blocked, waiting 300s` while the Provider's
  real active Account had rolling 1% / weekly 0% / monthly 0%;
- switching an `opencode-go` key never changed the Provider's Account.

## Account source

- Resolve the Provider's integration dynamically with
  `ctx.provider.get({ providerID: "opencode-go" })` → `data.integrationID`.
  - OpenCode 2.6.6 returns `opencode`.
  - Older hosts without an `integrationID` (or without `ctx.provider.get`)
    fall back to `opencode-go`.
- List that integration's `credential` connections only; ignore `env`
  connections. Keep labels exactly as OpenCode reports them (duplicates are
  normal: two `Personal`, two `1-workspace`). Sort case-insensitively by label
  to match the Settings account list; duplicate labels keep stored order.
- The active Account is the active credential connection of that integration.
- The legacy `opencode-go` API-key connections are hidden whenever the Provider
  resolves to `opencode`.

## Usage read per Account

Resolve each connection with `ctx.integration.connection.resolve(connection)`
(the host refreshes expiring OAuth credentials on resolve). Accept:

- OAuth credential (`type: "oauth"`): `Authorization: Bearer <access>`.
- API-key credential (`type: "key"` or a bare/string-like key value):
  `Authorization: Bearer <key>`.
- `external` or missing secret: unavailable (`not connected`).

Request:

```http
GET <console origin>/zen/go/v1/usage
Authorization: Bearer <access or key>
x-opencode-org-id: <metadata.orgID>   (when present)
Accept: application/json
User-Agent: opencode-go-usage-plugin
```

`<console origin>` is the origin of `metadata.server` (default
`https://opencode.ai/console`; legacy `https://console.opencode.ai` maps to the
default), e.g. `https://opencode.ai`. For legacy API-key connections without
`metadata.server` this stays `https://opencode.ai/zen/go/v1/usage`.

Status mapping:

| Status / failure | UsageError type | Display text |
| --- | --- | --- |
| 401 on OAuth credential | `reauth` | `reconnect account` |
| 401 on API-key credential | `unauthorized` | `check API key` |
| 403 | `forbidden` | `Go plan required` |
| no resolved credential | `no_credential` | `not connected` |
| other HTTP/parse/network | `upstream` | `unreachable` |

`get` RPC's declared errors add `reauth`; existing error types stay. The token
dashboard receives the `reauth` message via the RPC error message fallback.

## Dialog and RPCs

- `getAll` returns every Account of the Provider integration with
  `credentialID`, `label`, `active`, `usage` or `error`, `fetchedAt`, `stale`.
  One Account's failure never hides the others. All Accounts are shown,
  including error cards; error Accounts are never selected for switching.
- `get` returns the active Account's usage (used by the TUI sidebar and the
  token dashboard's quota bars/forecast). RPC output shapes are unchanged.
- The desktop dialog keeps its existing cards, thresholds, and `Active` badge;
  only the account list source changes.

## Switching policy (unchanged semantics, provider-aligned accounts)

- **Next-to-expire order:** earliest monthly renewal → earliest weekly reset →
  earliest rolling reset → `credentialOrder` → most headroom.
- **Has quota / Eligible:** usage readable, all three windows `status === "ok"`
  and percent < 100, monthly renewal in the future, monthly percent below
  `proactiveThreshold` (default 100), headroom at least `minHeadroom` (default
  0). Expired, 403/unavailable, and unreadable Accounts are skipped.
- **Proactive:** at prompt admission for `opencode-go` sessions and every
  `evaluateIntervalMs` (default 10 minutes), activate the Target if it is not
  the active Account.
- **Reactive:** on an OpenCode Go quota/limit error, rotate to the next eligible
  Account in the same order and retry; the existing 429 burst guard stays.
- **Activation:** `ctx.credential.activate({ credentialID })`, which activates
  the credential within the Provider's integration — the same effect as
  choosing an Account in OpenCode Settings. Only `opencode-go` sessions trigger
  switching, though the shared `opencode` integration Account changes for any
  other Provider using it.
- **All blocked:** keep hold-and-retry up to `maxWaitMs` (default 300 s) for
  the soonest window reset, or surface the error if none is pending.
- **Opt-in:** automatic switching still runs only when `"failover": true` is
  configured.

## Verification

- Unit tests: provider resolution/fallback, credential resolution for OAuth and
  key shapes, usage URL/org header derivation, 401/403/error mapping, account
  sorting/labels/Active/error cards, failover store and usage client on
  provider Accounts, unchanged policy order/eligibility, and GUI error mapping.
- Live OpenCode 2.6.6 (plugin installed from commit `8184e8b`):
  `/api/provider/opencode-go` reports `integrationID: "opencode"`;
  `go-usage/getAll` lists the 7 provider Accounts in Settings order with
  `jhonyourangel1` active and readable usage; the other 6 Accounts read their
  100%/55% windows with no errors; `go-usage/get` returns rolling 6% / weekly 2%
  / monthly 1%, matching `/api/experimental/usage/limits`; the legacy
  `opencode-go` error lines stopped after reload.
- `chooseCandidate` over the live Accounts selects the active `jhonyourangel1`
  as Target (only Available Account; monthly renewal 2027-01-23, 95 headroom),
  so no live switch was forced. Activation through `ctx.credential.activate`
  uses the same credential service covered by the account-store tests and the
  2026-11-19 live verification for legacy credentials.
- `pnpm test` → 224 tests pass; `pnpm typecheck` and `pnpm typecheck:gui` pass;
  `pnpm smoke` reads the active provider Account (5% / 2% / 1% at verification
  time) through the running server.
