export interface ThemeTokens {
  accent: string;
  accentSoft: string;
  danger: string;
  dangerSoft: string;
  success: string;
  warning: string;
  text: string;
  text2: string;
  text3: string;
  line: string;
  panel: string;
  raised: string;
}

/** Reads the design tokens so charts and canvas code never hardcode a colour. */
export function readThemeTokens(): ThemeTokens {
  const s = getComputedStyle(document.documentElement);
  const t = (name: string) => s.getPropertyValue(name).trim();
  return {
    accent: t("--accent"),
    accentSoft: t("--accent-soft"),
    danger: t("--danger"),
    dangerSoft: t("--danger-soft"),
    success: t("--success"),
    warning: t("--warning"),
    text: t("--text"),
    text2: t("--text-2"),
    text3: t("--text-3"),
    line: t("--line"),
    panel: t("--panel"),
    raised: t("--raised"),
  };
}
