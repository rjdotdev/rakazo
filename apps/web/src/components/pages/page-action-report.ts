import type { PageActionStateName } from "@rakazo/core";

/** How a run button in the page follows a run: asking, running and how it ended. */
export type PageActionReport = (state: PageActionStateName, message?: string) => void;
