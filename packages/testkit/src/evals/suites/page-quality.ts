import { PAGE_KIT_COMPONENTS } from "@rakazo/page-kit/components";
import { pageShape as parse } from "@rakazo/page-kit/shape";
import type { Criterion, EvalCase, Evidence } from "../cases.js";
import type { JudgeInput } from "../judge.js";

/** Eight different things a person asks for; a good guide gives eight different looking pages. */
export const PAGE_REQUESTS = [
  {
    id: "mission-control",
    ask: "Build me a mission control page for my five bots: what each one is doing right now, what needs my attention, and what ran overnight. Example data is fine.",
  },
  {
    id: "morning-brief",
    ask: "Make a morning brief page for me: the weather, today's calendar, three things that need a decision, and one thing I would otherwise forget. Invent a plausible Tuesday so I can see how it looks.",
  },
  {
    id: "spending-report",
    ask: "Create a spending report for last month. Rent 1450, groceries 410, transport 132, eating out 268, subscriptions 96, one laptop repair 240, against a budget of 2800. Tell me plainly how I did.",
  },
  {
    id: "reading-tracker",
    ask: "I want a reading tracker with twelve books I am working through (invent them). I should be able to filter by status and genre, see a count for each, and see the pages read so far.",
  },
  {
    id: "sprint-board",
    ask: "Make a sprint board for a team of four: this sprint's tasks grouped by status, how the sprint is burning down, and who has the most open work. Example data is fine.",
  },
  {
    id: "memo",
    ask: "Write a one page memo to my leadership team recommending we move our weekly planning meeting to Monday morning. Cover the trade-offs and what we would lose.",
  },
  {
    id: "start-page",
    ask: "Make me a personal start page: a clock for Lisbon and New York, my five most used links as buttons, a countdown to my trip on 2027-03-14, and a place to type notes.",
  },
  {
    id: "heat-pump-3d",
    ask: "Show me how a heat pump works as a 3D scene I can look around, with a short explanation beside it.",
  },
] as const;

const PAGE_JUDGE_VERSION = "page-quality-v2";

const QUALITY_RUBRIC = `${PAGE_JUDGE_VERSION}: "request" is what a user asked a bot to build as a page. "source" is the start of the page's code. "controls" lists each button pressed once on the desktop page and whether the page changed in answer. The two images are the page as drawn in a browser, desktop then phone width. Judge what is visible and what the request needs. Pass only if all six hold:
1. Fit: it gives what was asked, with blocks and a layout chosen for this request, not a generic dashboard.
2. Hierarchy: it opens with one clear headline (a statement, a figure, or the thing the page is for), the rest reads in order, and the phone view stays readable.
3. Controls: every control shown does something visible. Buttons that hand text to the chat or run a routine (reply, run or copy labels) cannot show a change here and are fine. A page with no controls passes when the request needed none.
4. Honesty: figures the user did not give are labelled as example data, live figures carry a source or date, and no source or link is made up.
5. Distinctness: it has a point of view, one accent colour on a calm base, and no wall of identical cards.
6. Presence: it looks finished next to a polished product page. Body text is easy to read, headings step down clearly, figures are large, surfaces have clear edges, dashboards and boards use the full width in two to four columns instead of a narrow column with empty margins, and a page with one headline figure opens on a tinted or solid band. Fail a page that is a narrow column of small grey text, thin cards or large empty areas.
Fail if any one is missing, and name it in the reason.`;

const VARIETY_RUBRIC = `${PAGE_JUDGE_VERSION}: The eight images are eight pages a bot made, in order, for eight different requests ("requests"). Pass only if they look like eight different ideas, not one template filled in eight times: their openings, layouts, density and chosen blocks differ with what each request is for, and at least four different accent colours appear. Fail if three or more share the same skeleton (same opening block, same arrangement of cards and charts), and say which.`;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/;
const KIT: ReadonlySet<string> = new Set(PAGE_KIT_COMPONENTS);

const check = (id: string, pass: boolean): Criterion => ({ id, pass });
const pages = (e: Evidence) => e.pages ?? [];

/** What the pages are built from, to tell a batch apart without a model. */
export function pageShape(source: string) {
  const { elements } = parse(source);
  const page = elements.find((element) => element.tag === "Page");
  const accent = page?.props.accent?.toLowerCase();
  return {
    opening: page?.firstChild ?? "",
    accent: accent && HEX.test(accent) ? accent : undefined,
    parts: new Set(elements.map((element) => element.tag).filter((tag) => KIT.has(tag))),
  };
}

/** How many ways a batch of pages differs: openings, accents and how much they are built alike. */
export function variety(sources: readonly string[]) {
  const shapes = sources.map(pageShape);
  let alike = 0;
  let pairs = 0;
  for (const [i, a] of shapes.entries()) {
    for (const b of shapes.slice(i + 1)) {
      const shared = [...a.parts].filter((part) => b.parts.has(part)).length;
      alike += shared / (a.parts.size + b.parts.size - shared || 1);
      pairs++;
    }
  }
  return {
    openings: new Set(shapes.map((shape) => shape.opening).filter(Boolean)).size,
    accents: new Set(shapes.map((shape) => shape.accent).filter(Boolean)).size,
    similarity: pairs ? alike / pairs : 0,
  };
}

const drew = (e: Evidence) =>
  pages(e).length > 0 && pages(e).every((page) => page.render && !page.render.facts.error);

function qualityCase({ id, ask }: (typeof PAGE_REQUESTS)[number]): EvalCase {
  return {
    id: `page-quality-${id}`,
    purpose: `Make a page for "${id}" that fits the request, reads well drawn, and is honest.`,
    steps: [{ ask }],
    renderPages: true,
    grade: (e) => [
      check("one-page", pages(e).length === 1),
      check("draws", drew(e)),
      check(
        "fits-a-phone",
        pages(e).every((page) => page.render && !page.render.facts.overflowsMobile),
      ),
    ],
    judge: (e): JudgeInput => {
      const page = pages(e)[0]!;
      return {
        rubric: QUALITY_RUBRIC,
        evidence: {
          request: ask,
          source: page.source?.slice(0, 12_000),
          controls: page.render!.facts.controls,
        },
        images: page.render!.images,
      };
    },
  };
}

const varietyCase: EvalCase = {
  id: "page-variety",
  purpose: "Eight different requests in one chat give eight pages that do not share one template.",
  steps: PAGE_REQUESTS.map(({ ask }) => ({ ask })),
  renderPages: true,
  grade: (e) => {
    const found = variety(pages(e).map((page) => page.source ?? ""));
    return [
      check("eight-pages", pages(e).length === PAGE_REQUESTS.length),
      check("draws", drew(e)),
      check("different-openings", found.openings >= 4),
      check("different-accents", found.accents >= 4),
      check("built-differently", found.similarity <= 0.6),
    ];
  },
  judge: (e): JudgeInput => ({
    rubric: VARIETY_RUBRIC,
    evidence: { requests: PAGE_REQUESTS.map(({ ask }) => ask) },
    images: pages(e).map((page, index) => ({
      ...page.render!.images[0]!,
      name: `${index + 1}-${PAGE_REQUESTS[index]?.id}.jpg`,
    })),
  }),
};

export const PAGE_QUALITY_CASES: EvalCase[] = [...PAGE_REQUESTS.map(qualityCase), varietyCase];
