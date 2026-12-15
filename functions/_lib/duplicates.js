import { createHash } from "node:crypto";

// Old imports can have size = 0. Learn their size without decoding or
// downloading every original on the first upload.
async function indexOriginal({ DB: db, GALLERY_BUCKET: bucket }, row, targetSize) {
  const object = await bucket.get(row.object_key);
  if (!object) return false;
  let hash = null;
  if (!targetSize || object.size === targetSize) {
    const digest = createHash("sha256");
    for await (const chunk of object.body) digest.update(chunk);
    hash = digest.digest("hex");
  }
  await db.prepare(`UPDATE gallery_items SET content_hash = ?1, size = ?2
    WHERE id = ?3 AND object_key = ?4 AND content_hash IS NULL`)
    .bind(hash, object.size, row.id, row.object_key).run();
  return true;
}

export async function indexOriginals(env, rows, targetSize) {
  let missing = 0;
  for (const row of rows) {
    try {
      if (!await indexOriginal(env, row, targetSize)) missing++;
    } catch (error) {
      console.warn("无法核对图库原图", row.id, error);
      missing++;
    }
  }
  return missing;
}

export function findHash(db, hash) {
  return db.prepare("SELECT * FROM gallery_items WHERE content_hash = ?1 LIMIT 1").bind(hash).first();
}

export async function findDuplicate(env, hash, size) {
  const existing = await findHash(env.DB, hash);
  if (existing) return existing;
  const { results } = await env.DB.prepare(`SELECT id, object_key FROM gallery_items
    WHERE content_hash IS NULL AND size IN (0, ?1)`).bind(size).all();
  if (!results.length) return null;
  await indexOriginals(env, results, size);
  return findHash(env.DB, hash);
}
