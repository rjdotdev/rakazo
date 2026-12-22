import * as z from "zod";

export const PullRequestSchema = z.object({
  repository: z.string(),
  number: z.number().int(),
  title: z.string(),
  state: z.enum(["open", "draft", "merged", "closed"]),
  author: z.string(),
  headBranch: z.string(),
  baseBranch: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
});
export type PullRequest = z.infer<typeof PullRequestSchema>;
