import { createHash } from "node:crypto";
import { findDuplicate, findHash } from "../../_lib/duplicates.js";
import { listCategories, normalizeCategoryId } from "../../_lib/categories.js";
import {
  adminItem,
  deletePrivateGallerySnapshotStatement,
  ensureSchema,
  invalidatePublicGalleryCache,
  writePrivateGallerySnapshot,
} from "../../_lib/db.js";
import {
  apiError,
  cleanText,
  json,
  normalizeTags,
  requireSameOrigin,
  validOptionalDateTime,
  validShotTime,
} from "../../_lib/http.js";
import {
  createImageVariants,
  inspectOriginal,
  variantObjectKey,
} from "../../_lib/image-variants.js";

import { storeVariants } from "../../../server/variant-queue.js";

const EXTENSIONS = Object.freeze({
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/avif": "avif",
  "image/gif": "gif",
});
const UPLOAD_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const activeUploadIds = new Set();

async function refreshUploadSnapshot(context, refreshSnapshot) {
  if (!refreshSnapshot) return {};
  await invalidatePublicGalleryCache(context);
  try {
    await writePrivateGallerySnapshot(context.env);
    return {};
  } catch (error) {
    console.error("图片已保存，但刷新图库快照失败", error);
    return { snapshotRefreshed: false };
  }
}

export async function onRequestPost(context) {
  const originError = requireSameOrigin(context.request);
  if (originError) return originError;

  const storedKeys = [];
  let reservedUploadId;
  let committed = false;
  try {
    await ensureSchema(context.env.DB);
    const { DB: db, GALLERY_BUCKET: bucket } = context.env;
    const form = await context.request.formData();
    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function") return apiError("请选择图片");
    const refreshSnapshot = form.get("refreshSnapshot") !== "false";
    const minimalResponse = form.get("minimalResponse") === "true";
    const background = form.get("background") === "true" && Boolean(context.env.queue);
    const requestedId = form.get("uploadId");
    if (requestedId !== null && (typeof requestedId !== "string" || !UPLOAD_ID_PATTERN.test(requestedId))) {
      return apiError("上传请求 ID 格式无效");
    }

    const contentType = String(file.type || "").toLowerCase();
    const extension = EXTENSIONS[contentType];
    if (!extension) return apiError("仅支持 WebP、JPEG、PNG、AVIF 或 GIF 图片");
    const maxBytes = Number(context.env.MAX_UPLOAD_BYTES || 25 * 1024 * 1024);
    if (!file.size || file.size > maxBytes) return apiError("图片为空或超过上传大小限制");

    const id = requestedId === null ? crypto.randomUUID() : requestedId.toLowerCase();
    if (requestedId !== null) {
      if (activeUploadIds.has(id)) return apiError("该图片正在上传，请稍后重试", 409);
      activeUploadIds.add(id);
      reservedUploadId = id;

      const existing = await db.prepare("SELECT * FROM gallery_items WHERE id = ?1").bind(id).first();
      if (existing) {
        const result = minimalResponse ? { id } : { image: adminItem(existing, await listCategories(db)) };
        if (existing.variant_state) result.processing = existing.variant_state;
        const snapshotStatus = await refreshUploadSnapshot(context, refreshSnapshot);
        return json({ ok: true, ...result, ...snapshotStatus });
      }
    }

    const category = await normalizeCategoryId(db, cleanText(form.get("category"), 80));
    const shotAt = validShotTime(form.get("time"));
    if (!category) return apiError("分类无效");
    if (!shotAt) return apiError("截图时间格式无效");

    const pinnedEnabled = form.get("pinnedEnabled") === "true";
    const featuredEnabled = form.get("featuredEnabled") === "true";
    const pinnedUntil = validOptionalDateTime(form.get("pinnedUntil"));
    const featuredUntil = validOptionalDateTime(form.get("featuredUntil"));
    if (pinnedUntil === undefined || featuredUntil === undefined) {
      return apiError("置顶或加精时间格式无效");
    }

    const objectKey = `gallery/${id}.${extension}`;
    const original = Buffer.from(await file.arrayBuffer());
    const hash = createHash("sha256").update(original).digest("hex");
    const duplicateResponse = async (existing) => {
      const result = minimalResponse ? { id: existing.id } : { image: adminItem(existing, await listCategories(db)) };
      return json({ ok: true, duplicate: true, ...result });
    };
    const existing = await findDuplicate(context.env, hash, file.size);
    if (existing) return await duplicateResponse(existing);

    try {
      await inspectOriginal(original);
    } catch {
      return apiError("无法读取图片，请检查格式和像素上限");
    }
    storedKeys.push(objectKey);
    await bucket.put(objectKey, original, {
      sha256: hash, httpMetadata: { contentType }, customMetadata: { galleryId: id, managedBy: "gallery-admin" },
    });
    if (!background) {
      storedKeys.push(variantObjectKey(objectKey, "thumbnail"), variantObjectKey(objectKey, "preview"));
      await storeVariants(bucket, id, objectKey, await createImageVariants(original));
    }
    const now = new Date().toISOString();
    const row = {
      id,
      category,
      title: cleanText(form.get("title"), 160),
      comment: cleanText(form.get("comment"), 2000),
      shot_at: shotAt,
      tags_json: JSON.stringify(normalizeTags(form.get("tags"))),
      content_type: contentType,
      size: file.size,
      is_pinned: pinnedEnabled ? 1 : 0,
      pinned_until: pinnedEnabled ? pinnedUntil : null,
      is_featured: featuredEnabled ? 1 : 0,
      featured_until: featuredEnabled ? featuredUntil : null,
      created_at: now,
      updated_at: now,
    };
    const result = minimalResponse ? { id } : { image: adminItem(row, await listCategories(db)) };
    const insertImage = db.prepare(
      `INSERT INTO gallery_items (
        id, object_key, category, title, comment, shot_at, tags_json,
        content_type, size, is_pinned, pinned_until, is_featured, featured_until,
        created_at, updated_at, content_hash, variant_state
      ) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17
        WHERE NOT EXISTS (SELECT 1 FROM gallery_items WHERE content_hash = ?16)`,
    )
      .bind(
        row.id,
        objectKey,
        row.category,
        row.title,
        row.comment,
        row.shot_at,
        row.tags_json,
        row.content_type,
        row.size,
        row.is_pinned,
        row.pinned_until,
        row.is_featured,
        row.featured_until,
        row.created_at,
        row.updated_at,
        hash,
        background ? "queued" : null,
      );
    // The write transaction closes the race between simultaneous uploads.
    // A unique index would prevent recording pre-existing duplicate groups.
    const [inserted, timeMatch] = await db.batch([
      insertImage,
      db.prepare("SELECT id FROM gallery_items WHERE shot_at = ?1 AND id <> ?2 LIMIT 1").bind(shotAt, id),
      deletePrivateGallerySnapshotStatement(db),
    ]);
    if (!inserted.meta.changes) return await duplicateResponse(await findHash(db, hash));
    committed = true;
    if (background) {
      result.processing = "queued";
      context.env.queue.wake();
    }
    const filenameTime = shotAt.replace(" ", "_").replaceAll(":", "-");
    if (timeMatch.results.length && file.name.startsWith(filenameTime)) {
      result.timeConflict = true;
    }
    const snapshotStatus = await refreshUploadSnapshot(context, refreshSnapshot);
    return json({ ok: true, ...result, ...snapshotStatus }, { status: background ? 202 : 201 });
  } catch (error) {
    console.error(error);
    return apiError("上传失败", 500);
  } finally {
    if (!committed) {
      await Promise.all(storedKeys.map((key) => context.env.GALLERY_BUCKET.delete(key).catch((cleanupError) => {
        console.error("上传失败后无法清理图片文件", key, cleanupError);
      })));
    }
    if (reservedUploadId) activeUploadIds.delete(reservedUploadId);
  }
}
