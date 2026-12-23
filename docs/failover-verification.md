# Verification notes

Date: 2026-11-19 (updated 2026-12-23)
Host: macOS, OpenCode 2.3.0/2.3.2 (TUI/server) and 2.6.6 (server/CLI), Desktop
2.6.6 runtime, multiple OpenCode Go Accounts saved.

## Verified live

- **Credential enumeration and key resolution.** With a local stub standing in for
  `https://opencode.ai/zen/go/v1/usage`, the plugin polled every saved account and
  the stub saw one distinct bearer key per account, so `integration.get` lists
  inactive credentials and `connection.resolve` returns their keys.
- **`credential.activate` reaches the next request.** After activating one
  account, the next `opencode-go` model request carried that account's key while
  another account was active before. Activation is not limited to the credential
  list.
- **Proactive switch, end to end.** With the stub reporting the active account
  exhausted and the others available, prompt admission logged
  `switched to drain the soonest renewal (monthly X%)` followed by the chosen
  account's label, and the following request carried that account's key.
- **Logging.** Decision lines land in `~/.local/share/opencode/go-failover.log`.
- **Plugin install.** The failover half was verified as a separate package and now
  ships inside `github:ionutale/opencode-go-usage-plugin`.

## Not verified live

- **Reactive failover on a real 429.** No account was exhausted for a real error;
  the path is covered by unit tests with a synthetic provider failure.
- **A wait against OpenCode's retry attempt cap.** Would need a genuine multi-hour
  exhaustion. The delay is now clamped to `TIMER_MAX_MS` (2³¹−1) so it can never
  overflow into an immediate retry; how many waits the cap permits is unmeasured.
- **Mid-turn non-disturbance.** Structural: the plugin has no timer and evaluates
  only at prompt admission, so it cannot switch during a streaming turn.

## 2026-12-23: Provider-aligned Accounts on OpenCode 2.6.6

- **Provider integration.** `/api/provider/opencode-go` reported
  `integrationID: "opencode"`. With the plugin installed from commit `8184e8b`
  in the running server, `POST /api/rpc/go-usage/getAll` returned the 7 Accounts
  from `/api/integration/opencode` in the Settings picker order, including
  duplicates: `1-workspace`, `1-workspace`, `2-workspace`, `Default`,
  `jhonyourangel1` (Active), `Personal`, `Personal`.
- **OAuth usage reads.** The live server plugin resolved each OAuth Account and
  called `https://opencode.ai/zen/go/v1/usage` with `Authorization: Bearer
  <access>` and `x-opencode-org-id: <metadata.orgID>`. Active
  `jhonyourangel1` read rolling 6% / weekly 2% / monthly 1%; `POST
  /api/rpc/go-usage/get` returned the same numbers as `/api/experimental/usage/limits`
  (`rolling 6 / weekly 2 / monthly 1`). The other Accounts read 100% monthly
  (`1-workspace` ×2, `Default`, `Personal` ×2) or weekly 100% / monthly 55%
  (`2-workspace`); no Account errored or showed a legacy `opencode-go` name.
- **Switch target.** Evaluating the live Accounts with the real failover policy
  chose the active `jhonyourangel1` as Target (the only Available Account;
  monthly renewal 2027-01-23, 95 headroom), so no switch was needed. The
  previous legacy-key errors (`OpenCode Go 2: usage unavailable (HTTP 403)`)
  stopped after reload; no failover errors appeared.
- **Activation not forced live.** Switching away from the active Account would
  have disrupted the running turn, and the policy already selected it as Target.
  `ctx.credential.activate({ credentialID })` takes any integration credential
  ID; it is covered by the account-store unit tests and was verified live for
  legacy credentials in the 2026-11-19 run.

## Unit coverage

`pnpm test` → 224 tests across 14 files, `pnpm typecheck` and `pnpm
typecheck:gui` clean. Covered: provider integration resolution and legacy
fallback, OAuth/key credential resolution, usage URL/org header derivation,
OAuth `reauth` vs API-key `unauthorized` 401 mapping, Account listing/order/
errors/Active badge, failover account store and usage client, policy order and
eligibility, proactive/reactive switching, opt-in cleanup, config parsing, log
filtering, cache/stale behavior, TUI RPC mapping, and the Psychoscript GUI
loaded through a fake host.
