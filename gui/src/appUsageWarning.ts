// One notice and one toast when a plan limit passes `USAGE_WARN_PCT`.

import { invokeSafe, showInfoNotice } from "./appApi";
import { usageWarnings, type UsageState, type UsageWarned } from "./usage";

const KEY = "usageWarned"; // in localStorage, so a restart does not warn again for the same window

function readWarned(): UsageWarned {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? "{}") as UsageWarned | null) ?? {};
  } catch {
    return {};
  }
}

export function warnAboutUsage(state: UsageState): void {
  const { texts, warned } = usageWarnings(state, readWarned(), Date.now() / 1000);
  if (texts.length === 0) return;
  localStorage.setItem(KEY, JSON.stringify(warned));
  for (const text of texts) showInfoNotice(text);
  void invokeSafe("notify_usage_warning", { text: texts.join(". ") });
}
