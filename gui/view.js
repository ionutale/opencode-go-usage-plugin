// Declarative Psychoscript UI for the Desktop GUI half: the three-ring session
// header control and the all-Accounts dialog body. Nodes are built from
// `@opencode/ui`; colors are semantic tokens so the control follows the theme.

const ui = require("@opencode/ui");
const format = require("./format");

const WINDOWS = [
  ["rolling", "row.rolling"],
  ["weekly", "row.weekly"],
  ["monthly", "row.monthly"],
];

// Three concentric rings, outside in: rolling, weekly, monthly. Each ring is
// drawn by the host's own progress ring at its own size, pinned inside a 16 pt
// box so all three share the same center. A 1.5 pt stroke leaves 0.5 pt
// between the 16, 12 and 8 pt rings, so the three tracks do not merge.
const RING_BOX = 16;
const RING_STROKE = 1.5;
const RINGS = [
  { key: "rolling", size: 16, offset: 0 },
  { key: "weekly", size: 12, offset: 2 },
  { key: "monthly", size: 8, offset: 4 },
];

const LABEL = Object.freeze({ size: 13, weight: "regular", lineHeight: 16, tracking: -0.04 });
const LABEL_STRONG = Object.freeze({ size: 13, weight: "semibold", lineHeight: 16, tracking: -0.04 });
const ROW_TEXT = Object.freeze({ size: 12, weight: "regular", lineHeight: 16 });
const ROW_VALUE = Object.freeze({ size: 12, weight: "semibold", lineHeight: 16, tabular: true });
const SMALL_TEXT = Object.freeze({ size: 11, weight: "regular", lineHeight: 14 });
const BADGE_TEXT = Object.freeze({ size: 10, weight: "medium", lineHeight: 12, tracking: 0.05 });
const SECTION_TEXT = Object.freeze({ size: 11, weight: "semibold", lineHeight: 14, tracking: 0.02 });
const RING_BUTTON = Object.freeze({
  w: 26,
  h: 26,
  center: true,
  radius: 6,
  hover: "surface-hover",
  press: "surface-press",
  hoverTransition: "instant",
});
const ACCOUNT_CARD = Object.freeze({
  w: "full",
  gap: 8,
  px: 16,
  py: 12,
  radius: 8,
  fill: "bg-base",
  border: "border-base",
  borderWidth: 0.5,
});

function rings(usage) {
  const nodes = [];
  for (const spec of RINGS) {
    const window = usage && usage[spec.key] ? usage[spec.key] : undefined;
    const percent = window ? window.percent : undefined;
    nodes.push(
      ui.progressCircle({
        key: spec.key,
        percentage: format.clampPercent(percent),
        size: spec.size,
        strokeWidth: RING_STROKE,
        progress: format.usageProgressColor(percent),
        pin: { left: spec.offset, top: spec.offset },
      }),
    );
  }
  return ui.box({ w: RING_BOX, h: RING_BOX, opacity: usage ? 1 : 0.45 }, nodes);
}

/** The session.header slot: a 26 pt ring button with a tooltip, click refreshes and opens the dialog. */
function renderButton(view, env) {
  const summary = format.summary(env.state, env.i18n);
  const usage = format.activeUsage(env.state);
  return ui.box(
    RING_BUTTON,
    {
      key: "usage-rings",
      role: "button",
      label: summary,
      help: summary,
      helpSide: "bottom",
      onPress: view.Handler(() => env.onOpen()),
    },
    [rings(usage)],
  );
}

function activeBadge(i18n, dir) {
  return ui.row(
    { key: "active", h: 16, px: 5, radius: 8, align: "center", fill: "status-success-bg" },
    [ui.text(i18n.T("dialog.active"), BADGE_TEXT, { color: "status-success", dir, noWrap: true })],
  );
}

function windowRow(key, label, window, i18n, now, dir) {
  const percent = format.roundPercent(window.percent);
  const resets = format.formatResetsIn(window.resetsAt, now);
  return ui.row({ key, w: "full", gap: 8, align: "center" }, [
    ui.text(label, ROW_TEXT, { color: "text-muted", dir, grow: 1, truncate: true, shrink: true, minW: 0 }),
    ui.text(`${percent}%`, ROW_VALUE, { color: format.usageTextColor(window.percent), dir, noWrap: true }),
    ui.text(`· ${i18n.T("dialog.reset", { time: resets })}`, ROW_TEXT, {
      key: `${key}-resets`,
      color: "text-muted",
      dir,
      noWrap: true,
    }),
  ]);
}

function accountCard(account, i18n, now, dir) {
  const head = [
    ui.text(account.label, LABEL_STRONG, {
      key: "label",
      color: "text-chrome",
      dir,
      grow: 1,
      truncate: true,
      shrink: true,
      minW: 0,
    }),
  ];
  if (account.active) head.push(activeBadge(i18n, dir));
  const children = [ui.row({ key: "head", w: "full", gap: 8, align: "center" }, head)];
  if (account.usage) {
    for (const [key, labelKey] of WINDOWS) {
      const window = account.usage[key];
      if (!window) continue;
      children.push(windowRow(key, i18n.T(labelKey), window, i18n, now, dir));
    }
  } else {
    children.push(
      ui.text(account.error || i18n.T("dialog.noUsage"), ROW_TEXT, {
        key: "error",
        color: "text-weaker",
        dir,
        wrap: true,
        w: "full",
      }),
    );
  }
  if (account.stale) {
    children.push(ui.text(i18n.T("dialog.stale"), SMALL_TEXT, { key: "stale", color: "text-weaker", dir }));
  }
  return ui.frame({ ...ACCOUNT_CARD, key: `account:${account.credentialID}` }, children);
}

/** The body of this plugin's `usage` dialog, below the host-provided header. */
function renderDialog(env) {
  const state = env.state;
  const i18n = env.i18n;
  const now = env.now;
  const dir = i18n.Direction();
  const error = state && state.phase === "error" ? state.text : undefined;
  const accounts = format.accountsOf(state);

  const children = [];
  if (error) {
    children.push(
      ui.text(i18n.T("rings.unavailable", { text: error }), ROW_TEXT, {
        key: "error",
        color: "text-weaker",
        dir,
        wrap: true,
        w: "full",
      }),
    );
  }
  if (accounts.length === 0) {
    children.push(
      ui.text(i18n.T("dialog.empty"), ROW_TEXT, {
        key: "empty",
        color: "text-weaker",
        dir,
        wrap: true,
        w: "full",
      }),
    );
  } else {
    const groups = format.splitByMonthlyQuota(accounts);
    const sections = [
      { key: "remaining", labelKey: "dialog.section.remaining", accounts: groups.remaining },
      { key: "exhausted", labelKey: "dialog.section.exhausted", accounts: groups.exhausted },
    ];
    for (const section of sections) {
      if (section.accounts.length === 0) continue;
      children.push(
        ui.col({ key: `section:${section.key}`, w: "full", gap: 8 }, [
          ui.text(i18n.T(section.labelKey), SECTION_TEXT, {
            key: "section-label",
            color: "text-muted",
            dir,
          }),
          ...section.accounts.map((account) => accountCard(account, i18n, now, dir)),
        ]),
      );
    }
  }

  return ui.col({ key: "usage-dialog", w: "full" }, [
    ui.dialogHeader({
      key: "header",
      title: i18n.T("dialog.title"),
      closeLabel: i18n.T("ui.common.close"),
      wrapTitle: false,
    }),
    ui.col({ key: "usage-body", w: "full", gap: 12, px: 16, pb: 16 }, children),
  ]);
}

module.exports = { renderButton, renderDialog };
