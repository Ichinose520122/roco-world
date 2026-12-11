import { normalizeCategoryId } from "../../_lib/categories.js";
import {
  deletePrivateGallerySnapshotStatement,
  ensureSchema,
  invalidatePublicGalleryCache,
} from "../../_lib/db.js";
import {
  apiError,
  cleanText,
  json,
  requireSameOrigin,
  validOptionalDateTime,
} from "../../_lib/http.js";

const ACTIONS = Object.freeze({
  "feature-on": { column: "is_featured", untilColumn: "featured_until", value: 1 },
  "feature-off": { column: "is_featured", untilColumn: "featured_until", value: 0 },
  "pin-on": { column: "is_pinned", untilColumn: "pinned_until", value: 1 },
  "pin-off": { column: "is_pinned", untilColumn: "pinned_until", value: 0 },
});
const MAX_BULK_IMAGES = 1000;

function normalizeIds(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((id) => String(id ?? "").trim()))];
}

async function updateChunks(db, ids, buildStatement) {
  const statements = [];
  for (let offset = 0; offset < ids.length; offset += 50) {
    statements.push(buildStatement(ids.slice(offset, offset + 50)));
  }
  const results = await db.batch([...statements, deletePrivateGallerySnapshotStatement(db)]);
  return results.slice(0, statements.length)
    .reduce((changed, result) => changed + Number(result.meta?.changes || 0), 0);
}

export async function onRequestPost(context) {
  const originError = requireSameOrigin(context.request);
  if (originError) return originError;

  try {
    await ensureSchema(context.env.DB);
    const body = await context.request.json();
    const ids = normalizeIds(body.ids);
    if (!ids.length) return apiError("请至少选择一张图片");
    if (ids.length > MAX_BULK_IMAGES) return apiError(`单次批量操作最多支持 ${MAX_BULK_IMAGES} 张图片`);
    if (ids.some((id) => !/^[a-zA-Z0-9-]{12,64}$/.test(id))) return apiError("所选图片包含无效 ID");

    const now = new Date().toISOString();
    let changed = 0;
    if (body.action === "move") {
      const category = await normalizeCategoryId(context.env.DB, cleanText(body.category, 80));
      if (!category) return apiError("目标分组无效");
      changed = await updateChunks(context.env.DB, ids, (chunk) => {
        const placeholders = chunk.map((_, index) => `?${index + 3}`).join(", ");
        return context.env.DB.prepare(
          `UPDATE gallery_items SET category = ?1, updated_at = ?2 WHERE id IN (${placeholders})`,
        ).bind(category, now, ...chunk);
      });
    } else {
      const action = Object.hasOwn(ACTIONS, body.action) ? ACTIONS[body.action] : null;
      if (!action) return apiError("批量操作无效");
      const until = action.value ? validOptionalDateTime(body.until) : null;
      if (until === undefined) return apiError("结束时间格式无效");
      changed = await updateChunks(context.env.DB, ids, (chunk) => {
        const placeholders = chunk.map((_, index) => `?${index + 4}`).join(", ");
        return context.env.DB.prepare(
          `UPDATE gallery_items SET ${action.column} = ?1, ${action.untilColumn} = ?2, updated_at = ?3 WHERE id IN (${placeholders})`,
        ).bind(action.value, until, now, ...chunk);
      });
    }

    if (changed > 0) await invalidatePublicGalleryCache(context);
    return json({ ok: true, changed });
  } catch (error) {
    console.error(error);
    return apiError("批量编辑失败", 500);
  }
}
