import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { IMAGE_PROCESSING, variantObjectKey } from "../functions/_lib/image-variants.js";

const SCAN_TTL = 60_000;

async function inventory(db, bucket) {
  const rows = db.raw.prepare("SELECT object_key, variant_state FROM gallery_items").all();
  const missing = { original: new Set(), thumbnail: new Set(), preview: new Set() };
  for (const row of rows) {
    const key = row.object_key.replaceAll("\\", "/");
    missing.original.add(key);
    if (["processing", "queued"].includes(row.variant_state)) continue;
    missing.thumbnail.add(variantObjectKey(key, "thumbnail"));
    missing.preview.add(variantObjectKey(key, "preview"));
  }
  let bytes = 0;
  for await (const { key, size } of bucket.list()) {
    bytes += size;
    if (!size) continue;
    missing.original.delete(key);
    missing.thumbnail.delete(key);
    missing.preview.delete(key);
  }
  return {
    scannedAt: new Date().toISOString(), images: rows.length, bytes,
    missing: { originals: missing.original.size, thumbnails: missing.thumbnail.size, previews: missing.preview.size },
  };
}

// Only report typed summary fields written by roco.sh. Never pass through the file.
async function readBackup(dataDir) {
  try {
    const { snapshots, latest, checkedAt } = JSON.parse(await readFile(join(dataDir, ".roco-r2-status.json"), "utf8"));
    if (!Number.isSafeInteger(snapshots) || snapshots < 0 ||
        (snapshots === 0 ? latest !== null : typeof latest !== "string") || typeof checkedAt !== "string") {
      return null;
    }
    return {
      snapshots, latest: latest === null ? null : new Date(latest).toISOString(),
      checkedAt: new Date(checkedAt).toISOString(),
    };
  } catch {
    return null;
  }
}

export function createStatusReader({ db, bucket, dataDir, activeUploads }) {
  let cached;
  let pending;
  function scan(refresh) {
    if (pending) return pending;
    if (!refresh && cached && Date.now() - Date.parse(cached.scannedAt) < SCAN_TTL) return cached;
    pending = inventory(db, bucket)
      .then(result => {
        cached = result;
        return result;
      })
      .catch(error => {
        cached = null;
        console.error("图片盘点失败", error);
        return null;
      })
      .finally(() => { pending = null; });
    return pending;
  }

  return async ({ refresh = false } = {}) => {
    const [storage, disk, backup] = await Promise.all([
      scan(refresh), bucket.capacity().catch(() => null), readBackup(dataDir),
    ]);
    const database = db.raw.prepare(`
      SELECT (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) AS bytes,
             (SELECT COUNT(*) FROM gallery_categories) AS categories,
             (SELECT COUNT(*) FROM gallery_friends) AS friends,
             (SELECT COUNT(*) FROM photo_comments) AS comments
    `).get();
    return {
      time: new Date().toISOString(), uptimeSeconds: Math.floor(process.uptime()), rssBytes: process.memoryUsage.rss(),
      uploads: { active: activeUploads(), limit: IMAGE_PROCESSING.maxUploads, processing: IMAGE_PROCESSING.maxConcurrentJobs },
      database, driver: bucket.driver, storage, disk, backup,
    };
  };
}
