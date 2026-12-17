// OpenCode Desktop GUI plugin (Psychoscript, contract 1.20): three quota rings
// in the session header and an all-credentials dialog. Data comes from the
// server plugin's `go-usage` RPC (`getAll`); copy lives in locales/en.json.
//
// OpenCode Desktop 2.6.0 replaced the legacy Electron GUI plugin runtime with
// Psychoscript `plugin.toml` plugins: https://opencode.ai/docs/build/plugins/gui

const plugin = require("@opencode/plugin");
const format = require("./format");
const view = require("./view");

const RPC_ID = "go-usage";
const RPC_METHOD = "getAll";
const REFRESH_S = 600; // 10 minutes
const REQUEST_TIMEOUT_S = 15;

module.exports = plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions");
  const Server = ctx.GetService("Server");
  const Dialog = ctx.GetService("Dialog");
  const I18n = ctx.GetService("I18n");
  const System = ctx.GetService("System");

  const changed = ctx.CreateSignal();
  let state = { phase: "loading" };
  let disposed = false;
  let generation = 0;
  let requestSeq = 0;
  let pollTimer = null;
  let tickTimer = null;
  let tickDue = null;
  let refreshNow = null;

  function nowMs() {
    return System.Now();
  }

  function cancelHandle(handle) {
    if (handle == null) return;
    try {
      task.cancel(handle);
    } catch (error) {
      // The task already settled.
    }
  }

  function clearPollTimer() {
    cancelHandle(pollTimer);
    pollTimer = null;
  }

  function clearTickTimer() {
    cancelHandle(tickTimer);
    tickTimer = null;
    tickDue = null;
  }

  function setState(next) {
    if (disposed) return;
    state = next;
    changed.Fire();
  }

  function locationKey() {
    const session = Sessions.Routed();
    if (session == null) return "";
    return `${session.serverId}\n${session.directory}`;
  }

  let currentLocation = locationKey();

  // Scope the RPC to the routed session's server and folder, as the app's
  // per-location RPC client did. No routed session means the window's default
  // server with no folder scope.
  function scopeOptions() {
    const session = Sessions.Routed();
    const options = { timeout: REQUEST_TIMEOUT_S };
    if (session != null) {
      if (typeof session.serverId === "string" && session.serverId.length > 0) options.server = session.serverId;
      if (typeof session.directory === "string" && session.directory.length > 0) options.directory = session.directory;
    }
    return options;
  }

  async function refresh(fresh, gen) {
    const seq = ++requestSeq;
    const started = nowMs();
    try {
      const input = fresh === true ? { fresh: true } : {};
      const res = await Server.RpcAsync(RPC_ID, RPC_METHOD, input, scopeOptions());
      if (disposed || gen !== generation || seq !== requestSeq) return;
      if (res && res.ok) {
        const accounts = format.extractAccounts(res);
        if (accounts != null) {
          setState({ phase: "ok", accounts });
          return;
        }
        setState({ phase: "error", text: format.describeRpcError(res) });
        return;
      }
      const elapsed = nowMs() - started;
      // A host request timeout settles as status 0 after REQUEST_TIMEOUT_S.
      const timedOut = res != null && res.status === 0 && elapsed >= REQUEST_TIMEOUT_S * 1000 - 500;
      setState({ phase: "error", text: format.describeResponseError(res, I18n, timedOut) });
    } catch (error) {
      if (disposed || gen !== generation || seq !== requestSeq) return;
      setState({ phase: "error", text: format.describeRpcError(error) });
    }
  }

  function schedulePoll(gen) {
    clearPollTimer();
    pollTimer = task.delay(REFRESH_S, () => {
      pollTimer = null;
      if (disposed || gen !== generation) return;
      task.spawn(() => refresh(false, gen));
      schedulePoll(gen);
    });
  }

  function startPolling() {
    const gen = ++generation;
    clearPollTimer();
    clearTickTimer();
    refreshNow = (fresh) => refresh(fresh === true, gen);
    task.spawn(() => refresh(false, gen));
    schedulePoll(gen);
  }

  function syncLocation() {
    const key = locationKey();
    if (key === currentLocation) return;
    currentLocation = key;
    state = { phase: "loading" };
    changed.Fire();
    startPolling();
  }

  // While the dialog is open, wake once at the next minute boundary where a
  // reset countdown label changes; the redraw schedules the following wake.
  function scheduleCountdown(now) {
    const waitMs = format.nextCountdownWait(format.accountsOf(state), now);
    if (waitMs == null) {
      clearTickTimer();
      return;
    }
    const due = now + waitMs;
    if (tickTimer != null && tickDue != null && Math.abs(tickDue - due) < 250) return;
    clearTickTimer();
    tickDue = due;
    tickTimer = task.delay(Math.max(0.01, waitMs / 1000), () => {
      tickTimer = null;
      tickDue = null;
      if (!disposed && Dialog.IsOpen("usage")) changed.Fire();
    });
  }

  function openUsage() {
    const run = refreshNow;
    if (run != null) task.spawn(() => run(true));
    Dialog.Open("usage");
  }

  ctx.AddSlot({
    id: "rings",
    at: "session.header",
    order: -10,
    render: (v) => {
      const version = `${changed.Version()}:${I18n.Locale().id}`;
      return v.Memo("usage-rings", version, () =>
        view.renderButton(v, { state, i18n: I18n, onOpen: openUsage }),
      );
    },
  });

  ctx.AddDialog({
    id: "usage",
    title: I18n.T("dialog.title"),
    size: "normal",
    layer: "standard",
    radius: 12,
    hideScrollbar: true,
    render: (v) => {
      const now = nowMs();
      scheduleCountdown(now);
      const bucket = format.countdownBucket(format.accountsOf(state), now);
      const version = `${changed.Version()}:${bucket}:${I18n.Locale().id}`;
      return v.Memo("usage-dialog-body", version, () =>
        view.renderDialog({ state, i18n: I18n, now: nowMs() }),
      );
    },
    onDismiss: () => clearTickTimer(),
  });

  Sessions.RoutedChanged.Connect(() => syncLocation());
  Server.Connected.Connect((connected) => {
    if (disposed || connected === false) return;
    startPolling();
  });
  ctx.Disposing.Connect(() => {
    disposed = true;
    generation++;
    clearPollTimer();
    clearTickTimer();
  });

  startPolling();
});
