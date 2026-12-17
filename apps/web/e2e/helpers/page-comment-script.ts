import type { Page } from "@playwright/test";

type Edit = { find: string; replace: string };
type Recipe = Edit[] | { edits: Edit[]; say: string };

/**
 * Stands in for what a model would do with a comment. The scripted bot only runs the `save_page`
 * call its prompt names, so the test keeps notes natural in the page and, when the comments go to
 * the server, writes the call for the notes it knows into the first one. A note with no recipe
 * is sent as written, and the bot then changes nothing.
 */
export async function scriptCommentEdits(
  page: Page,
  pageId: string,
  recipes: Record<string, Recipe>,
) {
  await page.route("**/rpc/pages/sendComments", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as {
      json?: { comments?: { note: string }[] };
    };
    const comments = body.json?.comments ?? [];
    const known = comments.map((comment) => recipes[comment.note]);
    const edits = known.flatMap((recipe) =>
      Array.isArray(recipe) ? recipe : (recipe?.edits ?? []),
    );
    const say = known
      .map((recipe) => (Array.isArray(recipe) ? undefined : recipe?.say))
      .find(Boolean);
    if (comments[0] && edits.length) {
      comments[0].note = `${comments[0].note} call save_page with ${JSON.stringify({ pageId, edits })}${say ? ` then say ${say}` : ""}`;
    }
    await route.fallback({ postData: JSON.stringify(body) });
  });
}
