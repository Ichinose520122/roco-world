import { createImageVariants, IMAGE_PROCESSING, variantObjectKey } from "../functions/_lib/image-variants.js";

export async function storeVariants(bucket, id, key, variants) {
  const writes = await Promise.allSettled(["thumbnail", "preview"].map(variant =>
    bucket.put(variantObjectKey(key, variant), variants[variant].buffer, {
      httpMetadata: { contentType: "image/webp" },
      customMetadata: { galleryId: id, managedBy: "gallery-admin", variant },
    })));
  const failed = writes.find(write => write.status === "rejected");
  if (failed) throw failed.reason;
}

// The single VPS process claims work from SQLite. Only active workers hold
// original bytes in memory. Interrupted work becomes runnable on restart.
export function createVariantQueue({ DB: db, GALLERY_BUCKET: bucket }, encode = createImageVariants) {
  db.raw.exec("UPDATE gallery_items SET variant_state = 'queued' WHERE variant_state = 'processing'");
  const claim = db.raw.prepare(`UPDATE gallery_items SET variant_state = 'processing'
    WHERE id = (SELECT id FROM gallery_items WHERE variant_state = 'queued' ORDER BY created_at, id LIMIT 1)
    RETURNING id, object_key, content_hash`);
  const finish = db.raw.prepare(`UPDATE gallery_items SET variant_state = ?
    WHERE id = ? AND content_hash = ? AND variant_state = 'processing'`);
  const active = new Set();
  let stopped = false;

  async function processImage({ id, object_key: key, content_hash: hash }) {
    try {
      const object = await bucket.get(key);
      if (!object) throw new Error("原图不存在");
      const original = Buffer.from(await new Response(object.body).arrayBuffer());
      const variants = await encode(original);
      await storeVariants(bucket, id, key, variants);
      const result = finish.run(null, id, hash);
      if (!result.changes && !db.raw.prepare("SELECT 1 FROM gallery_items WHERE id = ?").get(id)) {
        // The owner deleted the image during encoding.
        await Promise.all(["thumbnail", "preview"].map(type => bucket.delete(variantObjectKey(key, type))));
      }
      // The cache uses the public request's origin, including behind a proxy.
      globalThis.caches.default.clearGallery();
    } catch (error) {
      finish.run("failed", id, hash);
      console.error("生成缩略图或预览图失败", id, error);
    }
  }

  function wake() {
    while (!stopped && active.size < IMAGE_PROCESSING.maxConcurrentJobs) {
      const row = claim.get();
      if (!row) break;
      const job = processImage(row).finally(() => {
        active.delete(job);
        wake();
      });
      active.add(job);
    }
  }

  return {
    wake,
    async stop() {
      stopped = true;
      await Promise.allSettled(active);
    },
  };
}
