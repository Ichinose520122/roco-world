import { findCategoryInList, listCategories } from "./categories.js";
import { adminItem, getSettings, listPublicCommentSummaries, publicItem } from "./db.js";

export async function galleryPage(db, params, { admin = false } = {}) {
  const itemsOnly = !admin && params.get("view") === "items";
  const categories = await listCategories(db, { visibleOnly: !admin, withCounts: !itemsOnly });
  const settings = await getSettings(db, ["hero_image_id", "hero_mode", "recent_limit"]);
  const recentLimit = [30, 50, 100].includes(Number(settings.recent_limit)) ? Number(settings.recent_limit) : 30;
  const now = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });
  const duplicates = admin && params.get("state") === "duplicates";
  const ranking = duplicates ? `
    COUNT(*) OVER (PARTITION BY i.content_hash) AS copies,
    ROW_NUMBER() OVER (PARTITION BY i.content_hash ORDER BY
      CASE WHEN i.id = (SELECT value FROM gallery_settings WHERE key = 'hero_image_id') THEN 0 ELSE 1 END,
      (SELECT COUNT(*) FROM photo_comments WHERE image_id = i.id) DESC,
      i.created_at, i.id) AS copy_number,
    (SELECT COUNT(*) FROM photo_comments WHERE image_id = i.id) AS comment_count,` : "";
  const source = `SELECT i.*, ${ranking} COALESCE(c.name, '未分组') AS category_name, c.id AS category_id,
    (i.is_pinned = 1 AND (i.pinned_until IS NULL OR i.pinned_until > ?1)) AS pinned_active,
    (i.is_featured = 1 AND (i.featured_until IS NULL OR i.featured_until > ?1)) AS featured_active
    FROM gallery_items i ${admin ? "LEFT JOIN" : "JOIN"} gallery_categories c ON i.category = c.id
    ${admin ? "" : "WHERE c.is_visible = 1 AND i.variant_state IS NULL"}`;
  let categoryId = params.get("category") || (admin ? "" : "recent-updates");
  const photoId = admin ? "" : params.get("photo");
  if (photoId) {
    const photo = await db.prepare(`WITH visible AS (${source}) SELECT category_id FROM visible WHERE id = ?2`).bind(now, photoId).first();
    if (photo) categoryId = photo.category_id;
  }
  const recent = !admin && categoryId === "recent-updates";
  const cte = `WITH visible AS (${source}), items AS (SELECT * FROM visible
    ${recent ? `ORDER BY created_at DESC, id DESC LIMIT ${recentLimit}` : ""})`;
  const values = [now];
  const where = [];
  if (admin && categoryId === "uncategorized") {
    where.push("category_id IS NULL");
  } else if (categoryId && !recent) {
    categoryId = findCategoryInList(categories, categoryId)?.id || categoryId;
    values.push(categoryId);
    where.push(`category_id = ?${values.length}`);
  }
  const filter = params.get("state");
  if (duplicates) where.push("content_hash IS NOT NULL AND copies > 1");
  if (admin && filter === "failed") where.push("variant_state = 'failed'");
  if (filter === "pinned") where.push("pinned_active = 1");
  if (filter === "featured") where.push("featured_active = 1");
  const query = (params.get("q") || "").trim().toLowerCase().slice(0, 500);
  if (query) {
    values.push(query);
    const parameter = `?${values.length}`;
    where.push(`(instr(lower(title || ' ' || comment || ' ' || shot_at || ' ' || tags_json || ' ' || category_name), ${parameter}) > 0
      ${admin ? "" : `OR EXISTS (SELECT 1 FROM (SELECT author_name, content FROM photo_comments
        WHERE image_id = items.id ORDER BY created_at DESC, id DESC LIMIT 2)
        WHERE instr(lower(author_name || ' ' || content), ${parameter}) > 0)`})`);
  }
  if (admin && params.get("view") === "selection") {
    if (duplicates) where.push("copy_number > 1 AND comment_count = 0 AND is_pinned = 0 AND is_featured = 0");
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = await db.prepare(`${cte} SELECT id FROM items ${clause} LIMIT 1001`).bind(...values).all();
    return { ids: rows.results.map(row => row.id) };
  }
  const predicate = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const count = await db.prepare(`${cte} SELECT COUNT(*) AS total FROM items ${predicate}`).bind(...values).first();
  const pageSize = Math.max(1, Math.min(admin ? 100 : 48, Math.floor(Number(params.get("limit")) || (admin ? 50 : 12))));
  const pageCount = Math.max(1, Math.ceil(count.total / pageSize));
  let page = Math.min(pageCount, Math.max(1, Math.floor(Number(params.get("page")) || 1)));
  const direction = params.get("sort") === "asc" ? "ASC" : "DESC";
  const order = duplicates ? "content_hash, copy_number"
    : admin ? "shot_at DESC, id DESC" : `pinned_active DESC, featured_active DESC, shot_at ${direction}, id ${direction}`;
  if (photoId) {
    const position = await db.prepare(`${cte}, ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY ${order}) AS position FROM items ${predicate})
      SELECT position FROM ranked WHERE id = ?${values.length + 1}`).bind(...values, photoId).first();
    if (position) page = Math.ceil(position.position / pageSize);
  }
  const rows = (await db.prepare(`${cte} SELECT * FROM items ${predicate} ORDER BY ${order}
    LIMIT ?${values.length + 1} OFFSET ?${values.length + 2}`).bind(...values, pageSize, (page - 1) * pageSize).all()).results;
  const summaries = admin ? new Map() : await listPublicCommentSummaries(db, 2, rows.map((row) => row.id));
  const images = rows.map((row) => admin ? adminItem(row, categories) : publicItem(row, new Date(), {
    category: findCategoryInList(categories, row.category_id),
    commentInfo: summaries.get(row.id) || { count: 0, items: [] },
  }));
  const pagination = { page, pageSize, pageCount, total: count.total, hasMore: page < pageCount };
  if (duplicates) rows.forEach((row, index) => {
    images[index].duplicate = {
      group: row.content_hash.slice(0, 10), number: row.copy_number,
      copies: row.copies, comments: row.comment_count,
    };
  });
  if (itemsOnly) return { images, pagination, activeCategory: categoryId };
  const totals = await db.prepare(`${cte} SELECT COUNT(*) AS total, SUM(pinned_active) AS pinned, SUM(featured_active) AS featured FROM visible`).bind(now).first();
  const result = {
    images,
    categories,
    settings,
    recentLimit,
    totals,
    pagination,
  };
  if (admin) {
    result.uncategorizedCount = totals.total - categories.reduce((sum, category) => sum + category.imageCount, 0);
  } else {
    const heroMode = ["manual", "featured", "all"].includes(settings.hero_mode) ? settings.hero_mode : "manual";
    const heroPredicate = heroMode === "manual" ? "id = ?2" : heroMode === "featured" ? "featured_active = 1" : "1 = 1";
    const heroValues = heroMode === "manual" ? [now, settings.hero_image_id || ""] : [now];
    let hero = await db.prepare(`WITH visible AS (${source}) SELECT * FROM visible WHERE ${heroPredicate} ORDER BY random() LIMIT 1`).bind(...heroValues).first();
    if (!hero && heroMode === "featured") hero = await db.prepare(`WITH visible AS (${source}) SELECT * FROM visible ORDER BY random() LIMIT 1`).bind(now).first();
    result.heroImage = hero ? publicItem(hero, new Date(), { category: findCategoryInList(categories, hero.category_id) }) : null;
    result.settings = { heroMode, recentLimit };
    result.categories = [{ id: "recent-updates", name: "最近更新", virtual: true, imageCount: Math.min(recentLimit, totals.total) }, ...categories];
    result.activeCategory = categoryId;
  }
  return result;
}
