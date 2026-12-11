export function readCommentCursor(params) {
  const value = params.get("cursor");
  if (!value) return null;
  try {
    const cursor = JSON.parse(value);
    if (typeof cursor.time !== "string" || cursor.time.length > 40
      || typeof cursor.id !== "string" || cursor.id.length > 80
      || ![0, 1].includes(cursor.read)) throw new Error();
    return cursor;
  } catch {
    throw new Error("分页参数无效");
  }
}

export function commentPage(rows, limit) {
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: hasMore ? JSON.stringify({ time: last.created_at, id: last.id, read: last.is_read || 0 }) : null };
}
