# Follow the Provider's integration Accounts for usage and switching

**Status**: accepted

OpenCode 2.6 binds the OpenCode Go Provider (`opencode-go`) to the `opencode`
integration. Its credential connections are the Accounts shown in the
Provider's account picker (workspace-scoped OAuth sign-ins carrying
`metadata.orgID`, alongside any API-key connections of that integration). The
plugin previously read the separate `opencode-go` integration's API-key
connections, so its Active marker and failover watched keys that no longer
selected the Provider's Account: the dialog listed four blocked legacy keys
while the real Account (`jhonyourangel1`) had quota.

We resolve the Provider's integration dynamically (`ctx.provider.get` →
`integrationID`, falling back to `opencode-go` when older hosts do not report
one), then list, read usage for, and activate only that integration's credential
connections. Usage requests use the Account's OAuth access token (or API key)
with `x-opencode-org-id: metadata.orgID` and the Console origin from
`metadata.server`, matching OpenCode's own usage read. Switching activates the
credential with the same operation as the Settings dropdown; because the
`opencode` integration is shared with the `opencode` Provider, that Provider's
Account changes too, so failover triggers only for OpenCode Go.

## Considered options

- Keep reading the legacy `opencode-go` integration: rejected because those
  keys no longer control the Provider's Account.
- Show both sets: rejected as noise; legacy keys cannot select the Provider's
  Account on OpenCode 2.6.
- Hard-code `opencode`: rejected so the published plugin keeps working on
  older OpenCode 2.x where the Provider still reads `opencode-go`.

## Consequences

- The dialog, TUI sidebar, and `go-usage` RPC show and follow the Provider's
  Accounts; the RPC response shape is unchanged for the token dashboard.
- Accounts with no Go plan (403) or a rejected OAuth sign-in (401) are shown
  with an error (`Go plan required`, `reconnect account`) and never chosen.
- The existing Next-to-expire ordering, all-windows eligibility, proactive and
  reactive triggers, opt-in `failover` option, and hold-and-retry behavior stay
  unchanged; only the account source and usage request change.
