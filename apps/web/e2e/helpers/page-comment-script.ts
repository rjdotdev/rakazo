import type { Page } from "@playwright/test";

type Edit = { find: string; replace: string };

export async function scriptCommentEdits(
  page: Page,
  pageId: string,
  recipes: Record<string, Edit[]>,
) {
  await page.route("**/rpc/pages/sendComments", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as {
      json?: { comments?: { note: string }[] };
    };
    const comments = body.json?.comments ?? [];
    const edits = comments.flatMap((comment) => recipes[comment.note] ?? []);
    if (comments[0] && edits.length) {
      comments[0].note = `${comments[0].note} call save_page with ${JSON.stringify({ pageId, edits })}`;
    }
    await route.fallback({ postData: JSON.stringify(body) });
  });
}
