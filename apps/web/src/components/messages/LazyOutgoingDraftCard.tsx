import { Spinner } from "@rakazo/ui-web";
import type { ComponentProps, ReactNode } from "react";
import { Suspense } from "react";
import { lazyComponent } from "../../lib/platform/preload-recovery";
import { ErrorBoundary, SectionLoadFailed } from "../ErrorBoundary";
import type { EmailContextDetails, OutgoingDraftCard } from "./OutgoingDraftCard";

const load = () => import("./OutgoingDraftCard");
const DraftCard = lazyComponent(() => load().then((module) => module.OutgoingDraftCard));
const Details = lazyComponent(() => load().then((module) => module.EmailContextDetails));

function Loading({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary fallback={<SectionLoadFailed />}>
      <Suspense fallback={<Spinner />}>{children}</Suspense>
    </ErrorBoundary>
  );
}

/** What the mailbox adds to a full approval card. */
export function LazyEmailContextDetails(props: ComponentProps<typeof EmailContextDetails>) {
  return (
    <Loading>
      <Details {...props} />
    </Loading>
  );
}

export function LazyOutgoingDraftCard(props: ComponentProps<typeof OutgoingDraftCard>) {
  return (
    <Loading>
      <DraftCard {...props} />
    </Loading>
  );
}
