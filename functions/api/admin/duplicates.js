import { ensureSchema } from "../../_lib/db.js";
import { indexOriginals } from "../../_lib/duplicates.js";
import { apiError, json, requireSameOrigin } from "../../_lib/http.js";

const BATCH_SIZE = 40;

export async function onRequestPost({ request, env }) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const input = await request.json().catch(() => null);
  const db = env.DB;
  await ensureSchema(db);

  // This check is a bandwidth optimization. The upload route independently
  // hashes the actual bytes, even if no check was performed.
  if (input?.action === "check") {
    const hashes = input.hashes;
    if (!Array.isArray(hashes) || !hashes.length || hashes.length > 100
      || hashes.some(hash => typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))) {
      return apiError("图片摘要无效");
    }
    const { results } = await db.prepare(`SELECT content_hash AS hash, id FROM gallery_items
      WHERE content_hash IN (${hashes.map(() => "?").join(",")}) GROUP BY content_hash`)
      .bind(...hashes).all();
    return json({ matches: results });
  }

  if (input?.action !== "scan" || typeof input.after !== "string") return apiError("扫描参数无效");
  const { results } = await db.prepare(`SELECT id, object_key FROM gallery_items
    WHERE content_hash IS NULL AND id > ?1 ORDER BY id LIMIT ?2`)
    .bind(input.after, BATCH_SIZE + 1).all();
  const rows = results.slice(0, BATCH_SIZE);
  const missing = await indexOriginals(env, rows);
  return json({
    checked: rows.length, missing,
    next: results.length > BATCH_SIZE ? rows.at(-1).id : null,
  });
}
