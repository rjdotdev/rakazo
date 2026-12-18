import { PAGE_ICON_GROUPS } from "./icon-names.js";

const ICON_LIST = Object.entries(PAGE_ICON_GROUPS)
  .map(([topic, names]) => `${topic}: ${names.join(", ")}`)
  .join("; ");

/** Returned by save_page {"help": true}, so ordinary turns do not pay for it. */
export const PAGE_KIT_GUIDE = `# Pages

A page is JSX source whose default export is a React component. It renders in an isolated viewer in the user's light or dark theme and prints cleanly.

## Rules
- Everything below is already in scope: React, Fragment, useState, useMemo, useEffect, useRef, useCallback, useReducer, the kit components and its helpers. Imports are optional; only "react", "rakazo/page" (the kit), "d3" and "three" are allowed. No require, network or CSS files.
- Exactly one \`export default\` (your top component). Helper components and data objects in the same file are fine.
- Do not name your own component after a kit component (Page, Status, Table, Rows...): it replaces the kit's in the whole file, so using that kit component inside it renders itself forever, and the check refuses it. Call it StatusPage, BotTable and so on.
- Gather data first and keep it in one object at the top. Write figures already formatted ("$12,400", "4.8%") and write plain characters, not HTML escapes ("<800ms", not "&lt;800ms").
- Plain HTML and SVG elements (div, span, svg, path, rect, circle, text, linearGradient, animate...) with style={{...}} are allowed for custom visuals; take colours from useTheme() so they match both themes. script, style, iframe, object, embed and foreignObject are not allowed, and handlers are functions, never strings. Pictures go through kit components as "image:<name>" or data: URIs (see Media).
- Save with save_page {title, source}. To change it later, pass the pageId you got back with edits [{find, replace}] (all apply or none do) or the whole new source; pass only pageId to read the current source.

## Design
Decide the one headline, the accent and what the reader does next before writing code. Pages for different requests should not share a skeleton.
1. **Open with one statement**: a Statement (a verdict sentence or one large figure), a Countdown or Clock when time is the point, or a drawn SVG scene. Evidence follows; do not open with a Callout and a Metrics row that say the same thing.
2. **Pick the form the request calls for** (board, timetable, ledger, memo, plan): it sets the order, density and blocks. Do not default to a dashboard.
3. **One accent on a calm base**: set Page accent, and font for a page with character. Tones keep their meaning. No gradients, glows or emoji.
4. **Fit the chart to the data**: LineChart or Timeline for time, Bars (sorted) for categories, Pie only for up to six parts of one whole, Scatter for two measures, Gauge for a figure against its limit. A lone number is a Metrics figure. Use d3 or three only when no kit block draws it.
5. **Every control works or is left out**: it changes something visible, copies, or reaches the bot. State lives in useState, or usePageState to keep it.
6. **Be honest**: label invented figures ("Example data"); real ones carry their source and date (SourceStamp). Never write live figures into text or invent sources.
7. **Keep it updatable**: fixed Section ids; put the figures a routine refreshes in page-sources and save them with dataOnly.
8. **Frame charts**: each in a Section with a heading and a caption naming unit, period and source. A LineChart axis starts at 0 unless floor is set; series take palette colours, never tones. Pages of five or more sections start with a TableOfContents.

## Components
Text props and list items accept **bold**, *italic* or _italic_, \`code\` and bare https:// or www. links. Tones: "success" | "warning" | "danger" | "accent" | "info".

### Structure
- Page {title, summary?, width?: "column" | "wide" | "full", lang?, palette?: [colour], accent?: "#rrggbb", font?: "serif" | "grotesk" | "mono", logo?: "image:<name>", look?: "dark", sources?: [url]}: the page. "column" (default) for reading and memos, "wide" (about 1200px) for dashboards, boards, trackers and anything with a grid; look "dark" keeps a page dark in a light app (for consoles and status boards); palette replaces the first chart colours; accent, font and logo brand the page (see Branding); sources become a footer of links. lang is the content's language tag ("fr", "he"); the kit's own buttons, empty states, dates and numbers follow it, and Hebrew or Arabic read right to left. A PageHero given first sits above the title.
- PageHero {eyebrow?, eyebrowMark?}: a small label and any art above the title. PageMeta: a byline or date line. Footnote: a small trailing note.
- Section {heading?, id?, caption?, actions?, collapsible?, defaultOpen?}: a block with a heading; nesting steps the heading down a level; inside a Grid it becomes a card. id (else the heading) is the anchor a TableOfContents links to. caption sits under the first table or chart, else under the first block. actions sits on the heading line (put a Segmented there). collapsible folds it behind its heading, closed unless defaultOpen.
- TableOfContents {items: [{label, id, depth?}], title?}: "On this page" links that follow the reader's position; long lists fold, phones get a compact menu.
- Grid {columns}: side by side (1 to 4 columns); stacks on phones.
- Divider: a hairline between parts. Floating {edge?: "bottom" | "top", align?: "start" | "center" | "end", bar?}: a row of controls pinned while scrolling. BackToTop {label?}: a button back to the top.

### Signature blocks
- Statement {figure?, tone?, band?: "tint" | "solid"}: the opening statement; children are the sentence, set large, and figure (a number, a date, a verdict word) sits above it in the tone. band sets it full width on a tinted or solid band (use it when the page has one headline figure). Put it first inside Page, once.
- Gauge {value, max?, label?, display?, tone?}: a ring showing value out of max (100 by default), the share or your display text in the middle and label under it. Put several in a Grid.
- Timeline {items: [{label, start, end?, tone?, detail?}], today?}: dates are "YYYY-MM-DD". An item with an end is a bar, one without is a milestone; today draws a line. For a plan, a schedule or a Gantt.
- Countdown {to, label?, done?}: days, hours, minutes and seconds left to a date or date-time ("2026-12-25" or "2026-12-25T18:00:00Z"), ticking; done replaces it once the moment has passed. Clock {zone?, label?, seconds?}: the time now in a zone such as "Asia/Tokyo", else the reader's own.

### Text and lists
- Text: a paragraph. Callout {lead?, tone?, icon?}: a tinted note; children are the body.
- Quote {cite?}: a quotation with its source.
- BulletList {items, marker?: "pro" | "con"} and NumberedList {items}: an item is a string or {text, items?} for a nested list.
- ProsCons {pros, cons, prosHeading?, consHeading?}: two cards of plus and minus points.
- LinkCards {links: [{title, href, site?, date?, icon?}], numbered?}: a list of sources or related pages; the site defaults to the link's address.
- Legend {names: [string], comparison?: [index], dots?}: series names in chart colours, for a custom visual; comparison lists indexes of names drawn as grey dashed lines.

### Icons
- Icon {name, label?, size?}: a monochrome outline icon in the text colour, 1em tall unless size (px) is set. Give label only when it stands alone and means something; beside words it stays silent. An unknown name draws nothing.
icon on Metrics, Steps, Rows, Properties and LinkCards items, and on Callout (instead of the tone mark), is a name drawn before the label. Use icons where they help the eye find things (itinerary steps, booking rows, key facts), one icon per kind of thing, not on every line.
Names: ${ICON_LIST}.

### Math
- Equation {label?}: a centred formula; children are terms. Frac {num, den}, Pow {base, exp}, Sqrt, Sum {from?, to?, sign?}, Paren {open?, close?}. Example: <Equation label="Break-even">Sales = <Frac num="fixed costs" den="margin" /></Equation>.

### Data
- Metrics {metrics: [{value, label, detail?, tone?, delta?, better?, trend?, icon?}]}: headline numbers, up to four a row; tone colours the detail. delta ("+12%" or -3) adds an up or down mark, green when it moves the good way (better: "up" default, or "down" for churn and cost); trend (numbers) adds a small line under the figure.
- Properties {items: [{label, value, icon?}]}: label and value pairs; value may be a Status.
- Status {tone?}: a short status word in a tinted pill, e.g. <Status tone="success">Shipped</Status>; tone "neutral" or none is grey.
- Rows {rows: [{title, lead?, detail?, meta?, status?: {label, tone}, icon?}]}: a list; lead sits in a narrow column before the title, the status follows the title in its tone, meta sits at the right.
- Steps {steps: [{title, detail?, icon?}]}: a numbered sequence. Checklist {items: [{text, done, meta?, id?}], saveAs?}: progress. With saveAs (a usePageState key) the reader ticks items and the ticks are saved; done is where each starts.
- Table {columns: string[], rows: cell[][], align?: ("auto" | "start" | "end" | "center")[], emphasis?: column, sortable?: boolean}: a cell is text, a number, {text, tone?} or a Status. Figures and single short words align to the end. Wide tables scroll sideways; long ones get a filter box and a sticky header; sortable makes headers sort.

### Charts
- LineChart {points: [{label, value}], floor?, ceiling?, unit?, format?: (n) => string, labels?: [seriesName], lines?: [{label, values}], secondary?: {label, values}, annotations?: [{at: index | "zero", label}], legend?}: a trend; one series gets an area fill, lines add series, secondary adds a grey dashed comparison. A missing value leaves a gap.
- Bars {bars: [{label, value, display?}], emphasis?: index | "none"}: horizontal bars; the longest is highlighted unless you choose. Negative values draw red.
- Columns {points: [{label, value, display?}], emphasis?}: vertical columns with their value on top, for a few periods or categories; values are 0 or more, so chart losses or other negatives with Bars.
- ColumnSeries {labels: string[], series: [{name, values, comparison?}], stacked?, unit?, format?, ceiling?, reference?: {value, label}, legend?}: several series per label, side by side or stacked. comparison: true draws that series in quiet grey, for last year or a budget.
- StackedBars {series: string[], bars: [{label, values, display?}]}: one horizontal bar per row split into named parts.
- Pie {parts: [{label, value, display?}], total?: true | text, label?}: a donut of the parts of one whole, listed with their share; total puts the sum (or your text) in the middle over label.
- Scatter {points: [{x, y, size?, label?, series?}], x?: {name, unit, format, floor, ceiling}, y?: {...}, size?: {name}, trend?, legend?}: two measures against each other; trend draws a fitted line and labels points far off it.
- Heatmap {rows: string[], columns: string[], values: number[][], max?}: a grid shaded by value, such as weekday by hour.
- CalendarHeatmap {days: [{date: "YYYY-MM-DD", value}], from?, to?, max?, note?}: daily activity in week columns.
- Venn {sets: [{label, count?, items?}], overlap?}: two or three overlapping groups.
- Matrix2x2 {axes: {x: [low, high], y: [low, high]}, quadrants: [topLeft, topRight, bottomLeft, bottomRight], points: [{label, x, y}]}: items placed from 0 to 1 on two axes.
- SourceStamp {source}: pass the useSource record. When data was read: "As of Oct 30, 2026" for a snapshot, "Updated 3 min ago" when live, with loading and failure states and a refresh button.
- Diagram {nodes: [{id, label, detail?, kind?: "box" | "terminal", series?: 0..4}], edges: [{from, to, label?, dashed?}], direction?: "vertical" | "horizontal"}: a flow laid out automatically.
LineChart, Columns, ColumnSeries, Scatter, Heatmap and CalendarHeatmap show exact values on hover and with the arrow keys once focused; Bars, Pie, StackedBars, Venn, Matrix2x2 and Diagram print theirs, so put every figure a reader needs in their labels or display text. Give each a Section heading and say the unit in the heading, caption or unit prop.

### Branding
- Brand a page only when it stands for something (a team, a product, a client). Page accent takes one hex colour, adjusted so text, links and buttons read in light and dark. font sets the face of the title, headings and figures: "serif", "grotesk" or "mono". logo is a saved page image ("image:logo"), shown above the title. Tones keep their meaning. useTheme() follows the accent and gives font.display.

### Custom visuals
- When no kit chart fits (a force layout, a map, a 3D object), import "d3" or "three"; each adds a heavy script only to pages that import it. There is no network, so no tiles, textures or fonts from URLs.
- With d3, compute scales, layouts and paths and let React draw the SVG. With three, create the renderer on a canvas ref in useEffect, and in the cleanup cancel the animation frame and call renderer.dispose(). Put the figures a reader needs in text beside a visual that cannot print them.

### Controls
- Segmented {options: (string | {value, label, count?})[], value, onChange}: tabs for switching views. Wraps onto more lines; the chosen tab always shows.
Keep each control's value in useState, or in usePageState when the reader should find it again next time. A control placed straight in a Section or Grid is compact; inside your own element it is full size.
- Button {label, onClick, variant?: "quiet" | "primary", disabled?}: one primary per group.
- Select {label?, options: [{value, label}], value, onChange, placeholder?, disabled?}. Input {label?, value, onChange, placeholder?, type?: "text" | "number" | "search", min?: number}. Set min={0} on a number that can't go negative.
- Toggle {label, value, onChange, disabled?}. Checkbox {label, value}: shows a recorded yes or no; the reader cannot change it, so a list the reader ticks off is a Checklist with saveAs. A number the reader steps (servings, quantity) is a row of Button "−", the value and Button "+". Input has no Enter or submit event: act on onChange, or put a Button beside it.
- LinkButton {label, href, variant?: "button" | "text"} and TextLink {href, children}: web or mail links, opened by the app.
- CopyButton {label, text?, copiedLabel?}: copies text (else the label) and shows "Copied"; where copying is blocked it shows the text to select. For your own copy buttons call copyText(text), which resolves true once copied; navigator.clipboard is blocked in pages.
- RunRoutineButton {label, routineId}: asks the owner to confirm running an existing routine in the same bot chat. Routines that use the owner’s paired computer must be run from Routines instead. It does not take prompt text or arguments.
- RunActionButton {label, action, values?, variant?}: runs a write action the page declares in a second comment, each marker on its own line: "/* page-actions" then {"remind": {"label": "Remind the team", "tool": "<connector tool name>", "args": {...fixed...}, "inputs": {"note": {"type": "text", "max": 200}}}}, then "*/". At most 6 actions. args is fixed at save and holds no secrets; inputs (text with max, or number with min and max) are all the reader fills in, passed as values={{note: noteText}}. The reader allows the page's actions once and confirms every run; the tool runs as the reader with their own connected apps.
- ReplyButton {label, reply?}: puts reply (or the label), up to 300 characters, in the chat's message box for the reader to send. It is inactive where there is no chat, such as a shared page.

### Media
Give each picture (a web image, a generated image, a chat or computer file) a name in save_page images and write "image:<name>" in full wherever a picture goes: src, image, photos, poster. Sound and video must be data: URIs (or a blob: the page makes itself). Web addresses never load and the component is left out.
- Image {src, alt, caption?, fit?: "cover" | "contain", width?, height?, ratio?: number | "16/9"}: click to enlarge.
- Gallery {photos: [{src, alt}], height?}: up to 8 photos the reader swipes or steps through.
- PhotoStrip {items: [{image, alt?, title?, price?, note?, href?}], tileWidth?, imageHeight?}: a sideways row of small cards.
- Video {src, alt, poster?, caption?, autoplay?, loop?, controls?, ratio?} and Audio {src, alt, caption?, loop?}.

### Calendar
Dates are "YYYY-MM-DD"; times are hours as numbers (13.5 is 1:30 PM). Mark an event selected for the one that matters, free for open time.
- MonthView {month: "YYYY-MM", events: [{date, title, free?, selected?}], today?}: busy days fold into "+N more".
- WeekView {week: first day, start?, end?, events: [{date, start, end, title, free?, selected?}], today?, now?: hour}.
- DayView {start?, end?, events: [{start, end, title, free?, selected?}], mark?: {at: hour}}: events before the mark are crossed out.

### Cards and people
- ProductCard {title, href?, image?, price?, note?, badge?, store?, rating?, reviews?, compact?}: put several in a CardGrid {label?} (a grid) or CardCarousel {label?} (a row that scrolls on phones).
- ProductRows {items: [same fields]}: products as one list card. RatingSummary {rating: 0 to 5, reviews?}.
- WatchCard {title, detail?, label?, reply}: offers to have the bot keep watch, through the chat like ReplyButton.
- Avatar {name, size?, neutral?} and AvatarStack {people: [name or {name}], max?, label?}: initials in a circle; extra people fold into "+N".

### Helpers
- useTheme(): the current theme as values for custom elements: {kind, bg {base, subtle, elevated}, text {primary, secondary, tertiary, accent, success, warning, danger, ...Deep}, fill, border, font {family, mono, display}, weight, radius, motion, dataviz {categorical, sequential, diverging, other, negative}}. It follows the reader's light or dark mode.
- computeDAGLayout(nodes, edges, {direction?}): the Diagram's layout, for drawing your own flow.
- usePageState(key, initial): useState the app keeps for each reader across reloads and devices, for notes, answers and choices. Give each a fixed key unique on the page (letters, digits, - _ . :; up to 64). Edits keep saved values: one replaces initial only while its type matches, so rename the key to start over. Up to 64 KB per reader; on a shared link it lasts until reload.
- askBot(text): asks the page's bot in its chat, as the reader, and resolves with its reply's text (up to 2,000 characters in, 20,000 back). Call it from a click or key handler, once per click, and show a waiting state. It rejects where there is no chat, such as a shared page, so catch it.
- notify(title, body?): a system notification where the page runs as an installed app; elsewhere it does nothing.
- WidgetPreview {source}: For a Home Screen widget, declare one page-sources entry like {"sales":{"snapshot":{"count":43},"widget":{"layout":"metrics","fields":[{"label":"Demos","path":["count"]}]}}}. Render <WidgetPreview source="sales" /> inside Page. Use metrics for numbers or list for rows. Order 1–6 fields by importance; smaller sizes show the first few. Labels up to 32 characters, path is up to 8 JSON keys or array indices as strings leading to short text or a number. For background updates add live on that same source, with paths matching its actual response. Keep the Page private. Tell the user to open it on iPhone and tap the widget button. Edit the same Page to change the widget.
- useSource(id, {refreshSeconds?}): reads a source declared in a comment that opens the file: "/* page-sources" on the first line, then a JSON object such as {"sales": {"snapshot": {...}, "asOf": "2026-10-30"}}, then "*/". It returns {value, asOf, fresh, updating, error?, status: "snapshot" | "loading" | "live" | "error", refresh()}. The snapshot is the first paint and what shows wherever live data is not offered (shared links, previews, PDF).
  To make a source live add {"live": {"tool": "<a read-only tool name>", "args": {...}, "refreshSeconds": 300}}. The app runs that tool for whoever is viewing, with their own connected apps, so each reader sees their own data; a reader without the app sees the snapshot and a connect hint. Only read-only tools are accepted, args is fixed when you save and must hold no secrets, at most 8 live sources, refreshSeconds is 15 to 86400 and optional. A failed refresh keeps the last value (status "error"). Render value defensively and never write live figures into the page text. SourceStamp {source: the useSource record} shows "Updating…", "Updated 3 min ago", or the failure, with a refresh button.
  To refresh only the figures, save with {"pageId", "dataOnly": true, "edits": [...]} touching just the values and asOf in that comment; anything else is refused.
  Table: const sales = useSource("sales"); <Table columns={["Day", "Total"]} rows={sales.value?.rows ?? []} /> then <SourceStamp source={sales} />.
  Chart: <LineChart points={(sales.value?.points ?? [])} /> then <SourceStamp source={sales} />.
  Card: <Metrics metrics={[{label: "Open", value: String(tickets.value?.open ?? "-")}]} />.

## Example
const data = {
  all: [["Rent", "$1,450", 1450], ["Groceries", "$410", 410], ["Transport", "$132", 132], ["Eating out", "$268", 268]],
  budget: 2400,
};

function Spending() {
  const [view, setView] = useState("all");
  const rows = data.all.filter((r) => view === "all" || r[2] > 300);
  const spent = data.all.reduce((sum, r) => sum + r[2], 0);
  return (
    <Page title="March spending" summary="Four categories against a $2,400 budget.">
      <Statement figure="$140 under" tone="success">The budget held, and groceries were the only category that fell.</Statement>
      <Status>Example data</Status>
      <Section heading="Spent against the budget" id="spent">
        <Gauge value={spent} max={data.budget} display={"$" + spent.toLocaleString("en-US")} label="of $2,400" />
      </Section>
      <Section heading="By category" id="categories" caption="March, US dollars" actions={<Segmented options={[{ value: "all", label: "All", count: 4 }, { value: "big", label: "Over $300", count: 2 }]} value={view} onChange={setView} />}>
        <Bars bars={rows.map((r) => ({ label: r[0], value: r[2], display: r[1] }))} />
      </Section>
    </Page>
  );
}

export default Spending;
`;
