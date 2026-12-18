import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/locale/i18n";
import { applyResolvedAppearance } from "../../src/lib/preferences/ui-appearance";
import { queryClient } from "../../src/lib/query/query";
import { BotAnalyticsSection } from "../../src/pages/shell/bots/bot-analytics-section";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
const completedByRange: Record<number, number> = { 7: 12, 30: 48, 90: 130 };
let minutes: number | null = null;
let failuresLeft = params.get("fail") === "1" ? 2 : 0;

window.fetch = async (input) => {
  const request = input instanceof Request ? input : new Request(String(input), { method: "POST" });
  const path = new URL(request.url, location.href).pathname;
  const body = (await request.clone().json()) as { json: Record<string, number | null> };
  if (path === "/rpc/bots/analytics") {
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      return Response.json({ json: { message: "Not available" } }, { status: 503 });
    }
    const days = body.json.days as 7 | 30 | 90;
    return Response.json({
      json: {
        days,
        activeUsers: { 7: 4, 30: 9, 90: 17 }[days],
        newUsers: { 7: 1, 30: 3, 90: 8 }[days],
        messages: { 7: 61, 30: 240, 90: 702 }[days],
        completedRequests: completedByRange[days],
        minutesPerRequest: minutes,
      },
    });
  }
  if (path === "/rpc/bots/setMinutesSaved") {
    minutes = body.json.minutes ?? null;
    return Response.json({ json: { ok: true } });
  }
  return Response.json({ json: { message: "Not available" } }, { status: 503 });
};

await bootstrapI18n("en");
applyResolvedAppearance(params.get("theme") === "dark" ? "dark" : "light");
createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}>
    <QueryClientProvider client={queryClient}>
      <main className="mx-auto max-w-md bg-background p-6 text-foreground">
        <BotAnalyticsSection botId="bot-1" />
      </main>
    </QueryClientProvider>
  </I18nProvider>,
);
