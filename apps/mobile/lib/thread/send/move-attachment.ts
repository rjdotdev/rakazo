/** Puts one attachment in another's place; nothing moves once either is gone. */
export function moveAttachment<T extends { id: string }>(
  attachments: readonly T[],
  id: string,
  targetId: string,
): T[] {
  const from = attachments.findIndex((item) => item.id === id);
  const to = attachments.findIndex((item) => item.id === targetId);
  const next = [...attachments];
  if (from >= 0 && to >= 0) next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
