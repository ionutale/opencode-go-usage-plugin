# OpenCode Go quota and failover

This context covers the OpenCode Go plan's account quota windows and how the
plugin chooses which account is active.

## Language

**Provider**:
OpenCode's OpenCode Go provider (`opencode-go`), which sends inference requests
using one of its Accounts.
_Avoid_: provider/apikey, using "provider" for an Account

**Provider integration**:
The OpenCode integration a Provider reads its Accounts from. On OpenCode 2.6
the OpenCode Go provider reads the `opencode` integration; earlier versions
read the `opencode-go` integration.
_Avoid_: provider store, hard-coded integration name

**Account**:
One entry in the OpenCode Go provider's account picker: a workspace-scoped
OpenCode integration credential with its own Go allowance. An Account's label
may repeat; its credential ID identifies it.
_Avoid_: subscription, provider, apikey, key

**Active account**:
The single Account currently active in the Provider integration; OpenCode uses
it for the next request. Selecting an Account in Settings activates it.
_Avoid_: active key, active provider

**Legacy API-key connection**:
A credential connection of the old `opencode-go` integration, which the
Provider does not read on OpenCode 2.6. The plugin does not list or switch
these while the Provider reads `opencode`.
_Avoid_: legacy account, old subscription

**Allowance**:
An Account's OpenCode Go plan: rolling, weekly, and monthly quota windows,
each with its own reset time.
_Avoid_: subscription (as the unit of switching), provider, key

**Monthly renewal**:
The next monthly reset of an Account's Allowance; the point at which that
Account's monthly quota is replaced and the deadline for using it.
_Avoid_: expiration, monthly reset (when you mean the deadline)

**Weekly reset**:
The next weekly reset of an Account's Allowance; the weekly quota is replaced.
It is not a Monthly renewal.
_Avoid_: weekly renewal, weekly expiration

**Rolling reset**:
The next rolling reset of an Account's Allowance; the short-term quota is
replaced.
_Avoid_: rolling renewal

**Available**:
An Account whose usage can be read and whose rolling, weekly, and monthly
windows are all `ok` and below 100%; it can serve until it is exhausted.
_Avoid_: eligible, healthy

**Exhausted**:
An Account with a quota window at 100% or not `ok`; it cannot serve until that
window resets.
_Avoid_: expired, used up

**Expired**:
An Account whose Monthly renewal is in the past. It is skipped for the cycle.
_Avoid_: exhausted, blocked

**Unavailable**:
An Account whose usage cannot be read, including a 403 "Go plan required" or
an OAuth rejection (401). It is shown with its error and skipped for switching.
_Avoid_: expired, exhausted

**Eligible**:
An Available Account whose Monthly renewal is in the future, whose monthly
usage is below the drain threshold, and whose headroom is at least the optional
floor.
_Avoid_: available

**Next-to-expire order**:
The order that picks the Account whose current quota would expire first:
earliest Monthly renewal, then Weekly reset, then Rolling reset, then the
configured account order, then most headroom.

**Target**:
The first Eligible Account in the Next-to-expire order.

**Drain**:
Use the Target until a quota window reaches 100%, then move to the next
Eligible Account.
_Avoid_: burn, spend down

**Bridge**:
Temporarily using a later-renewing Eligible Account while the Target is
Exhausted or below a configured floor.

**Proactive switch**:
Activating the Target at prompt admission and on the periodic check whenever it
is not the Active account.

**Reactive switch**:
After a quota or limit error, activating the next Eligible Account in the
Next-to-expire order and retrying the turn.

**Hold**:
When every Account is Exhausted or Unavailable during a turn, waiting up to
the configured maximum for the soonest window reset before retrying; if no
reset is pending in that window, the error surfaces.
