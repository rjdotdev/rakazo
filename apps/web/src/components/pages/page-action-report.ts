/** How a run button in the page follows a run: asking, running and how it ended. */
export type PageActionReport = (
  state: "idle" | "confirming" | "running" | "done" | "failed",
  message?: string,
) => void;
