type Point = { x: number; y: number; time: number };

const TAP_MAX_MS = 250;
const GAP_MAX_MS = 300;
const TAP_SLOP = 10;
const PAIR_SLOP = 40;

const REACTION_GESTURES_MIN_APP_VERSION = "1.29.0";

export function supportsReactionGestures(appVersion: string | null | undefined) {
  const current = appVersion
    ?.match(/^\d+(?:\.\d+)*/)?.[0]
    .split(".")
    .map(Number);
  if (!current) return true;
  const minimum = REACTION_GESTURES_MIN_APP_VERSION.split(".").map(Number);
  for (let index = 0; index < Math.max(current.length, minimum.length); index++) {
    const difference = (current[index] ?? 0) - (minimum[index] ?? 0);
    if (difference) return difference > 0;
  }
  return true;
}

const within = (a: Point, b: Point, slop: number) => Math.hypot(a.x - b.x, a.y - b.y) <= slop;

export function createDoubleTapDetector() {
  let start: Point | undefined;
  let previous: Point | undefined;
  const cancel = () => {
    start = undefined;
    previous = undefined;
  };
  return {
    cancel,
    start(point: Point) {
      start = point;
    },
    move(point: Point) {
      if (start && !within(start, point, TAP_SLOP)) {
        cancel();
        return true;
      }
      return false;
    },
    end(point: Point) {
      const first = start;
      start = undefined;
      if (!first || point.time - first.time > TAP_MAX_MS || !within(first, point, TAP_SLOP)) {
        previous = undefined;
        return false;
      }
      if (
        previous &&
        first.time - previous.time <= GAP_MAX_MS &&
        within(previous, point, PAIR_SLOP)
      ) {
        previous = undefined;
        return true;
      }
      previous = point;
      return false;
    },
  };
}

export function canDoubleTapReact(
  includeReact: boolean,
  blocks: readonly { kind: string }[],
  waitingForUser: boolean,
  cardsReactable = true,
) {
  return (
    includeReact &&
    !waitingForUser &&
    blocks.length > 0 &&
    blocks.every((block) =>
      ["text", "image", "file", "chart", "page", ...(cardsReactable ? ["card"] : [])].includes(
        block.kind,
      ),
    )
  );
}
