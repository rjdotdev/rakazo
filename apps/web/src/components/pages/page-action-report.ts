import type { PageActionStateName } from "@rakazo/core";

export type PageActionReport = (state: PageActionStateName, message?: string) => void;
