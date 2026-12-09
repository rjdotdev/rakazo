import { pageSourceErrorOf } from "@rakazo/contracts";
import { errorCode } from "@rakazo/core/user-error";
import { rpc } from "../api/api";

/**
 * One live reading of a page's source, as the person using this app. The page names only the
 * source; the server finds the tool in the saved page and runs it with this person's own apps.
 * Failures are reduced to a code, and nothing is kept: the next read asks again.
 */
export async function readPageSource(
  page: { id: string; version: number },
  sourceId: string,
  signal: AbortSignal,
): Promise<{ value: unknown; asOf: string } | { error: string }> {
  try {
    return await rpc(
      "pages/readSource",
      { pageId: page.id, version: page.version, sourceId },
      { signal },
    );
  } catch (error) {
    return { error: pageSourceErrorOf(errorCode(error)) };
  }
}
