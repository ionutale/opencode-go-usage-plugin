// Pure helpers for the Desktop GUI half: response unwrapping, error text,
// countdown math, usage colors and the header summary. No host services and no
// `Date`: the plugin's Psychoscript VM hands us wall-clock time from System.Now.

const ERROR_TEXT = Object.freeze({
  no_credential: "not connected",
  unauthorized: "check API key",
  reauth: "reconnect account",
  forbidden: "Go plan required",
  upstream: "unreachable",
});

const WINDOW_KEYS = Object.freeze(["rolling", "weekly", "monthly"]);

function isFiniteNumber(value) {
  return typeof value === "number" && isFinite(value);
}

/** `2026-12-21T00:00:00.000Z` (or an offset) as epoch milliseconds; NaN when invalid. Pure math, no `Date`. */
function parseTime(text) {
  if (typeof text !== "string") return NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/i.exec(
    text.trim(),
  );
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return NaN;
  // Days from the civil date (Howard Hinnant's algorithm), so no Date is needed.
  let y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  let ms = (era * 146097 + doe - 719468) * 86400000;
  ms += ((hour * 60 + minute) * 60 + second) * 1000;
  if (match[7]) {
    const fraction = (match[7] + "000").slice(0, 3);
    ms += Number(fraction);
  }
  const zone = match[8];
  if (zone && zone.toUpperCase() !== "Z") {
    const sign = zone.charAt(0) === "-" ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    const offset = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4));
    if (!isFinite(offset)) return NaN;
    ms -= sign * offset * 60000;
  }
  return ms;
}

/** Remaining time as `Xd Yh`, `Xh Ym`, or `Xm`. Past or invalid values clamp to `0m`. */
function formatDuration(ms) {
  if (!isFiniteNumber(ms) || ms <= 0) return "0m";
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function formatResetsIn(resetsAt, nowMs) {
  const target = parseTime(resetsAt);
  if (!isFiniteNumber(target)) return "0m";
  return formatDuration(target - nowMs);
}

function roundPercent(percent) {
  return isFiniteNumber(percent) ? Math.round(percent) : 0;
}

function clampPercent(percent) {
  if (!isFiniteNumber(percent)) return 0;
  return Math.min(100, Math.max(0, percent));
}

/** Thresholds shared with the TUI: green < 50, yellow 50-74, red >= 75. */
function usageTone(percent) {
  if (!isFiniteNumber(percent)) return "neutral";
  if (percent >= 75) return "danger";
  if (percent >= 50) return "warning";
  return "success";
}

/**
 * Semantic text token for a percentage.
 * @returns {Color}
 */
function usageTextColor(percent) {
  const tone = usageTone(percent);
  if (tone === "danger") return "status-danger";
  if (tone === "warning") return "status-warning";
  if (tone === "success") return "status-success";
  return "text-weaker";
}

/**
 * Semantic arc token for a ring; neutral when there is no number yet.
 * @returns {Color}
 */
function usageProgressColor(percent) {
  const tone = usageTone(percent);
  if (tone === "danger") return "status-danger";
  if (tone === "warning") return "status-warning";
  if (tone === "success") return "status-success";
  return "icon-weaker";
}

function accountsOf(state) {
  return state && state.phase === "ok" && Array.isArray(state.accounts) ? state.accounts : [];
}

function hasUsage(account) {
  return !!(account && account.usage);
}

/** True when the Account's monthly window still has quota: status ok and under 100% as displayed. */
function hasMonthlyQuota(account) {
  const window = account && account.usage ? account.usage.monthly : undefined;
  if (!window) return false;
  if (window.status !== "ok") return false;
  if (!isFiniteNumber(window.percent)) return false;
  return roundPercent(window.percent) < 100;
}

/** Splits Accounts into those with monthly quota remaining and those without, keeping each group's order. */
function splitByMonthlyQuota(accounts) {
  const remaining = [];
  const exhausted = [];
  for (const account of accounts || []) {
    if (hasMonthlyQuota(account)) remaining.push(account);
    else exhausted.push(account);
  }
  return { remaining, exhausted };
}

/** The active Account when it has usage, else the first Account that does. */
function activeAccount(state) {
  const list = accountsOf(state);
  let fallback;
  for (const account of list) {
    if (!hasUsage(account)) continue;
    if (account.active) return account;
    if (!fallback) fallback = account;
  }
  return fallback;
}

function activeUsage(state) {
  const account = activeAccount(state);
  return account ? account.usage : undefined;
}

/** Header tooltip: loading, unavailable, no usage, or the active Account's three percentages. */
function summary(state, i18n) {
  if (!state || state.phase === "loading") return i18n.T("rings.loading");
  if (state.phase === "error") return i18n.T("rings.unavailable", { text: state.text });
  const account = activeAccount(state);
  if (!account || !account.usage) return i18n.T("rings.noUsage");
  const usage = account.usage;
  return i18n.T("rings.tooltip", {
    label: account.label,
    rolling: roundPercent(usage.rolling ? usage.rolling.percent : undefined),
    weekly: roundPercent(usage.weekly ? usage.weekly.percent : undefined),
    monthly: roundPercent(usage.monthly ? usage.monthly.percent : undefined),
  });
}

// RPC bodies may be raw (`{ output }`) or wrapped by the v2 transport (`{ data: { output } }`).
function unwrapRpc(body) {
  let current = body;
  for (let i = 0; i < 4; i++) {
    if (!current || typeof current !== "object" || Array.isArray(current)) break;
    if (
      current.data &&
      typeof current.data === "object" &&
      !Array.isArray(current.data) &&
      !("output" in current) &&
      !("accounts" in current)
    ) {
      current = current.data;
      continue;
    }
    if ("output" in current) {
      current = current.output;
      continue;
    }
    break;
  }
  return current;
}

/** The accounts array of a 2xx `getAll` response, or null when the body is not the contract shape. */
function extractAccounts(res) {
  if (!res || typeof res !== "object" || res.ok !== true) return null;
  const output = unwrapRpc(res.json);
  if (!output || typeof output !== "object" || !Array.isArray(output.accounts)) return null;
  return output.accounts;
}

// RPC errors are `{ type, message, data }`, possibly nested under `.data` by the transport.
function errorText(value) {
  if (value == null) return undefined;
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  if (typeof value !== "object") return undefined;
  const chain = [value];
  let current = value;
  for (let i = 0; i < 3; i++) {
    const next = current && typeof current === "object" ? current.data : undefined;
    if (!next || typeof next !== "object" || Array.isArray(next)) break;
    chain.push(next);
    current = next;
  }
  for (const item of chain) {
    if (typeof item.type === "string" && item.type.length > 0) {
      const normalized = item.type.replace(/^rpc\.[^.]+\./, "");
      if (ERROR_TEXT[normalized]) return ERROR_TEXT[normalized];
    }
  }
  for (const item of chain) {
    if (typeof item.message === "string" && item.message.length > 0) return item.message;
  }
  return undefined;
}

/** Maps a thrown RPC error to short UI text; same wording as the TUI. */
function describeRpcError(error) {
  return errorText(error) || ERROR_TEXT.upstream;
}

/** Maps a failed `Server.RpcAsync` answer to short UI text. */
function describeResponseError(res, i18n, timedOut) {
  if (timedOut) return i18n.T("rings.timedOut");
  if (!res || typeof res !== "object") return ERROR_TEXT.upstream;
  if (res.json != null) {
    const fromBody = errorText(res.json);
    if (fromBody) return fromBody;
  }
  if (typeof res.error === "string" && res.error.length > 0) return res.error;
  return ERROR_TEXT.upstream;
}

/** What the dialog renders for each window, as minutes remaining at `nowMs`. */
function countdownBucket(accounts, nowMs) {
  const parts = [];
  for (const account of accounts || []) {
    const usage = account && account.usage;
    if (!usage) continue;
    for (const key of WINDOW_KEYS) {
      const window = usage[key];
      if (!window) continue;
      const target = parseTime(window.resetsAt);
      const minutes = target > nowMs ? Math.max(0, Math.floor((target - nowMs) / 60000)) : 0;
      parts.push(minutes);
    }
  }
  return parts.join(".");
}

/**
 * Milliseconds until the next countdown label changes, or null when no window
 * is far enough out. Labels are whole minutes (`floor`), so they change as a
 * window crosses a minute boundary; a window already under a minute stays `0m`.
 */
function nextCountdownWait(accounts, nowMs) {
  let earliest = null;
  for (const account of accounts || []) {
    const usage = account && account.usage;
    if (!usage) continue;
    for (const key of WINDOW_KEYS) {
      const window = usage[key];
      if (!window) continue;
      const target = parseTime(window.resetsAt);
      if (!isFiniteNumber(target)) continue;
      const diff = target - nowMs;
      if (diff < 60000) continue;
      const waitMs = (diff % 60000) + 1;
      if (earliest == null || waitMs < earliest) earliest = waitMs;
    }
  }
  return earliest;
}

module.exports = {
  ERROR_TEXT,
  WINDOW_KEYS,
  parseTime,
  formatDuration,
  formatResetsIn,
  roundPercent,
  clampPercent,
  usageTone,
  usageTextColor,
  usageProgressColor,
  accountsOf,
  hasUsage,
  hasMonthlyQuota,
  splitByMonthlyQuota,
  activeAccount,
  activeUsage,
  summary,
  unwrapRpc,
  extractAccounts,
  describeRpcError,
  describeResponseError,
  countdownBucket,
  nextCountdownWait,
};
