export const message =
  "Do not use ad-hoc opacity modifiers on text foreground tokens (text-foreground/NN, text-muted-foreground/NN). Use one of the three semantic text ink tokens: text-foreground, text-muted-foreground, or text-faint-foreground.";

export const include = [
  "apps/web/src/**/*.{ts,tsx}",
  "packages/{ui-web,chat-ui,page-kit}/src/**/*.{ts,tsx}",
];

export const exclude = ["**/*.{test,spec}.*"];

export const pattern = /\btext-(?:muted-|faint-)?foreground\/\d+\b/g;
