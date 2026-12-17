import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { activeBotId, completeOnboarding, rpc, signup } from "../helpers/helpers";

/** The page document, two sandboxed frames down. */
function pageFrame(page: Page, title: string) {
  return page
    .locator(`iframe[title="${title}"]`)
    .last()
    .contentFrame()
    .locator("iframe#preview")
    .contentFrame();
}

async function start(page: Page, label: string) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await signup(page, `phase2-${label}-${Date.now()}@rakazo.test`, "password12", "Page Owner");
  await completeOnboarding(page);
}

/** A scripted bot saves the page; the owner opens it from its card. */
async function savePage(page: Page, call: Record<string, unknown>, title: string) {
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill(`call save_page with ${JSON.stringify({ title, ...call })}\nthen say Done.`);
  await composer.press("Enter");
  const card = page.getByTestId("page-card").filter({ hasText: title });
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await card.getByRole("button", { name: `Open ${title}` }).click();
  return new URL(page.url()).searchParams.get("page")!;
}

const ACTIONS_TITLE = "Team check-in";
const ACTIONS_SOURCE = `/* page-actions
${JSON.stringify({
  checkin: {
    label: "Email the team",
    tool: "GMAIL_SEND_EMAIL",
    args: { recipient_email: "team@example.test", subject: "Weekly check-in" },
    inputs: { body: { type: "text", max: 120 } },
  },
})}
*/
export default function CheckIn() {
  return <Page title="Team check-in" summary="A made-up weekly note to a small team.">
    <Section heading="This week">
      <Text>Three projects are on track and one is waiting on a review.</Text>
      <RunActionButton label="Email the team" action="checkin" values={{ body: "Three on track, one in review." }} />
    </Section>
  </Page>;
}`;

test("a page's write action: allowed once, confirmed on every run", async ({ page }, testInfo) => {
  await start(page, "actions");
  const begun = await rpc<{ connectionId: string }>(page, "connections/begin", {
    connectorId: "composio",
    provider: "GMAIL",
    displayName: "Gmail",
  });
  await rpc(page, "connections/complete", begun);
  await savePage(page, { source: ACTIONS_SOURCE }, ACTIONS_TITLE);
  const frame = pageFrame(page, ACTIONS_TITLE);
  const button = frame.getByRole("button", { name: "Email the team" });
  await expect(button).toBeVisible();
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  await shot("01-idle");

  // The first click asks once to allow what the page declares.
  await button.click();
  const allow = page.getByRole("alertdialog");
  await expect(allow.getByText("Let this page offer these actions?")).toBeVisible();
  await expect(allow.getByText("Gmail send email")).toBeVisible();
  await shot("02-allow-once");
  await allow.getByRole("button", { name: "Allow" }).click();

  // Then each run says exactly what it will do, and waits for a click.
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText("team@example.test")).toBeVisible();
  await expect(confirm.getByText("Three on track, one in review.")).toBeVisible();
  await shot("03-confirm-run");
  await page.route("**/rpc/pages/runAction", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.continue();
  });
  await confirm.getByRole("button", { name: "Run" }).click();
  await expect(frame.getByRole("button", { name: /Working/ })).toBeVisible();
  await shot("04-running");
  await expect(frame.getByRole("button", { name: /Done/ })).toBeVisible({ timeout: 30_000 });
  await shot("05-done");
  await expect(page.getByText("Done: Email the team")).toBeVisible();
  await page.unroute("**/rpc/pages/runAction");

  // The allowance is kept: the next run goes straight to its confirmation.
  await expect(frame.getByRole("button", { name: "Email the team" })).toBeVisible({
    timeout: 15_000,
  });
  await frame.getByRole("button", { name: "Email the team" }).click();
  await expect(page.getByRole("alertdialog").getByText("Let this page offer")).toHaveCount(0);
  await expect(page.getByRole("alertdialog").getByRole("button", { name: "Run" })).toBeVisible();
  await shot("06-second-run-confirms-only");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await expect(frame.getByRole("button", { name: "Email the team" })).toBeVisible();
});

const REFRESH_TITLE = "Shop numbers";
const refreshSource = (routineId: string) => `/* page-sources
{"shop":{"snapshot":{"orders":128,"revenue":"$9,420","returns":6},"asOf":"2026-12-16"}}
*/
export default function Shop() {
  const shop = useSource("shop");
  const { orders, revenue, returns } = shop.value;
  return <Page title="Shop numbers" summary="Made-up figures for a small online shop.">
    <Section heading="Today">
      <Metrics metrics={[{ value: String(orders), label: "Orders" }, { value: revenue, label: "Revenue" }, { value: String(returns), label: "Returns" }]} />
      <RunRoutineButton label="Refresh the numbers" routineId="${routineId}" />
    </Section>
  </Page>;
}`;

test("a routine refreshes the page's numbers in place", async ({ page }, testInfo) => {
  await start(page, "refresh");
  const botId = activeBotId(page);
  const routine = await rpc<{ id: string }>(page, "routines/create", {
    botId,
    name: "Refresh shop numbers",
    prompt: "Refresh the shop numbers.",
    crons: ["0 8 * * *"],
    timezone: "UTC",
    active: false,
    inChat: true,
  });
  const pageId = await savePage(page, { source: refreshSource(routine.id) }, REFRESH_TITLE);
  const refresh = {
    pageId,
    dataOnly: true,
    edits: [
      { find: '"orders":128', replace: '"orders":142' },
      { find: '"revenue":"$9,420"', replace: '"revenue":"$10,185"' },
      { find: '"returns":6', replace: '"returns":4' },
    ],
  };
  await rpc(page, "routines/update", {
    routineId: routine.id,
    prompt: `call save_page with ${JSON.stringify(refresh)}\nthen say Refreshed.`,
  });
  const frame = pageFrame(page, REFRESH_TITLE);
  await expect(frame.getByText("$9,420")).toBeVisible();
  await frame.locator("body").evaluate((body) => {
    (body.ownerDocument.defaultView as unknown as { rkMarker: string }).rkMarker = "same document";
  });
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  await shot("01-before");

  await frame.getByRole("button", { name: "Refresh the numbers" }).click();
  await shot("02-confirm-routine");
  await page.getByRole("alertdialog").getByRole("button", { name: /Run/ }).click();
  await expect(frame.getByText("$10,185")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Page data updated")).toBeVisible({ timeout: 45_000 });
  await expect(frame.getByText("$10,185")).toBeVisible();
  await expect(frame.getByText("142")).toBeVisible();
  await shot("03-numbers-changed-in-place");
  expect(
    await frame.locator("body").evaluate((body) => {
      return (body.ownerDocument.defaultView as unknown as { rkMarker?: string }).rkMarker;
    }),
  ).toBe("same document");
  const detail = await rpc<{ currentVersion: number }>(page, "pages/get", { pageId });
  expect(detail.currentVersion).toBe(2);
  await expect(frame.getByRole("button", { name: /Done/ })).toBeVisible({ timeout: 30_000 });
  await shot("04-done");
});

const D3_TITLE = "Orders by week";
const D3_SOURCE = `import * as d3 from "d3";

const weeks = [
  { week: "W1", orders: 64, returns: 4 }, { week: "W2", orders: 82, returns: 6 },
  { week: "W3", orders: 71, returns: 3 }, { week: "W4", orders: 96, returns: 5 },
  { week: "W5", orders: 118, returns: 9 }, { week: "W6", orders: 109, returns: 4 },
  { week: "W7", orders: 131, returns: 7 }, { week: "W8", orders: 148, returns: 6 },
];

export default function Orders() {
  const theme = useTheme();
  const x = d3.scaleBand().domain(weeks.map((d) => d.week)).range([48, 612]).padding(0.28);
  const y = d3.scaleLinear().domain([0, d3.max(weeks, (d) => d.orders) ?? 0]).nice().range([236, 16]);
  const line = d3.line().curve(d3.curveMonotoneX);
  const trend = line(weeks.map((d) => [(x(d.week) ?? 0) + x.bandwidth() / 2, y(d.orders)]));
  return <Page title="Orders by week" summary="Made-up orders for a small shop, drawn with d3.">
    <Section heading="Weekly orders">
      <svg viewBox="0 0 640 270" role="img" aria-label="Bars of orders per week with a smooth trend line" style={{ width: "100%", height: "auto" }}>
        {y.ticks(4).map((tick) => <g key={tick}>
          <line x1="48" x2="620" y1={y(tick)} y2={y(tick)} stroke={theme.border.subtle} />
          <text x="40" y={y(tick) + 4} textAnchor="end" fontSize="11" fill={theme.text.tertiary}>{tick}</text>
        </g>)}
        {weeks.map((d) => <g key={d.week}>
          <rect x={x(d.week)} y={y(d.orders)} width={x.bandwidth()} height={236 - y(d.orders)} rx="4" fill={theme.fill.accent} opacity="0.55" />
          <text x={(x(d.week) ?? 0) + x.bandwidth() / 2} y="256" textAnchor="middle" fontSize="11" fill={theme.text.secondary}>{d.week}</text>
        </g>)}
        <path d={trend ?? ""} fill="none" stroke={theme.text.accent} strokeWidth="3" strokeLinecap="round" />
      </svg>
      <Text>Orders grew from 64 in the first week to 148 in the eighth.</Text>
    </Section>
  </Page>;
}`;

test("a page draws a d3 chart", async ({ page }, testInfo) => {
  await start(page, "d3");
  await savePage(page, { source: D3_SOURCE }, D3_TITLE);
  const frame = pageFrame(page, D3_TITLE);
  await expect(frame.getByRole("img", { name: /Bars of orders per week/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect(frame.locator("svg rect")).toHaveCount(8);
  await expect(frame.locator("svg path")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("d3-chart.png") });
});

const THREE_TITLE = "Studio model";
const THREE_SOURCE = `import * as THREE from "three";
import { useEffect, useRef } from "react";

export default function Model() {
  const theme = useTheme();
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, canvas.clientWidth / canvas.clientHeight, 0.1, 100);
    camera.position.set(0, 1.2, 5);
    camera.lookAt(0, 0, 0);
    const knot = new THREE.Mesh(
      new THREE.TorusKnotGeometry(1, 0.34, 160, 24),
      new THREE.MeshStandardMaterial({ color: theme.fill.accent, roughness: 0.35, metalness: 0.1 }),
    );
    scene.add(knot);
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const light = new THREE.DirectionalLight(0xffffff, 2.2);
    light.position.set(3, 4, 5);
    scene.add(light);
    knot.rotation.set(0.5, 0.6, 0);
    renderer.render(scene, camera);
    canvas.dataset.drawn = "yes";
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frameId = 0;
    const spin = () => {
      knot.rotation.y += 0.01;
      renderer.render(scene, camera);
      frameId = requestAnimationFrame(spin);
    };
    if (!still) frameId = requestAnimationFrame(spin);
    return () => {
      cancelAnimationFrame(frameId);
      knot.geometry.dispose();
      knot.material.dispose();
      renderer.dispose();
    };
  }, [theme.fill.accent]);
  return <Page title="Studio model" summary="A made-up shape, drawn with three.js.">
    <Section heading="Trefoil knot">
      <canvas ref={ref} aria-label="A turning knot" style={{ width: "100%", height: 360, display: "block" }} />
      <Text>A torus knot with p=2 and q=3, lit from the upper right.</Text>
    </Section>
  </Page>;
}`;

test("a page shows a three.js scene", async ({ page }, testInfo) => {
  await start(page, "three");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await savePage(page, { source: THREE_SOURCE }, THREE_TITLE);
  const frame = pageFrame(page, THREE_TITLE);
  await expect(frame.locator('canvas[data-drawn="yes"]')).toBeVisible({ timeout: 45_000 });
  await page.screenshot({ path: testInfo.outputPath("three-scene.png") });
});

const BRAND_TITLE = "Fernhill Garden Centre";
const BRAND_SOURCE = `export default function Fernhill() {
  return <Page title="Fernhill Garden Centre" summary="Opening hours and this month's picks, with made-up details." accent="#2f7d4f" font="serif" logo="image:logo">
    <Section heading="This month">
      <Metrics metrics={[{ value: "36", label: "Plants in bloom" }, { value: "9", label: "New arrivals", tone: "success" }, { value: "2", label: "Workshops" }]} />
      <Callout tone="info">Saturday workshop: potting herbs for the kitchen window, ten places left.</Callout>
      <Button variant="primary" label="Book a place" onClick={() => {}} /> <Button label="See opening hours" onClick={() => {}} />
    </Section>
    <Section heading="Seasonal picks">
      <Table columns={["Plant", "Light", "Price"]} rows={[["Lavender", "Full sun", "$9"], ["Fern", "Shade", "$12"], ["Basil", "Sun", "$4"]]} />
      <LineChart points={[{ label: "Mar", value: 12 }, { label: "Apr", value: 18 }, { label: "May", value: 31 }, { label: "Jun", value: 36 }]} floor={0} labels={["Plants in bloom"]} />
    </Section>
  </Page>;
}`;

test("a branded page reads well in light and dark", async ({ page }, testInfo) => {
  await start(page, "brand");
  await page.setViewportSize({ width: 1280, height: 1250 });
  // An invented badge logo, drawn here and kept with the page.
  const logo = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 440;
    canvas.height = 120;
    const draw = canvas.getContext("2d")!;
    draw.fillStyle = "#2f7d4f";
    draw.beginPath();
    draw.roundRect(0, 0, 440, 120, 28);
    draw.fill();
    draw.fillStyle = "#ffffff";
    draw.beginPath();
    draw.ellipse(60, 52, 22, 36, Math.PI / 5, 0, Math.PI * 2);
    draw.fill();
    draw.fillRect(57, 60, 6, 40);
    draw.font = "700 54px Georgia, serif";
    draw.textBaseline = "middle";
    draw.fillText("Fernhill", 118, 62);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const file = await rpc<{ id: string }>(page, "artifacts/create", {
    botId: activeBotId(page),
    name: "logo.png",
    mimeType: "image/png",
    contentBase64: logo,
  });
  await savePage(page, { source: BRAND_SOURCE, images: { logo: file.id } }, BRAND_TITLE);
  const frame = pageFrame(page, BRAND_TITLE);
  await expect(frame.locator("img.rk-logo")).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator("main.rk-page")).toHaveAttribute("data-font", "serif");
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
    await expect(frame.locator("html")).toHaveAttribute("data-theme", scheme, { timeout: 15_000 });
    await page.screenshot({ path: testInfo.outputPath(`branded-${scheme}.png`) });
  }
});
