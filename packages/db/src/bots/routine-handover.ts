import { Prisma } from "../database/client.js";

/**
 * A routine handed to someone else stops: their accounts must not start running another person's
 * prompt unasked. A watch restarts from their accounts, not the last owner's results, and backoff
 * earned on the last owner's accounts does not hold them back either.
 */
export function handedOverRoutine(userId: string) {
  return {
    userId,
    active: false,
    nextRunAt: null,
    watchState: Prisma.DbNull,
    accountFailures: 0,
    resumeOnRestore: false,
  } satisfies Prisma.RoutineUncheckedUpdateManyInput;
}
