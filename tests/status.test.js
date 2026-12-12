import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ensureSchema } from "../functions/_lib/db.js";
import { variantObjectKey } from "../functions/_lib/image-variants.js";
import { D1Database } from "../server/db.js";
import { createStatusReader } from "../server/status.js";
import { createGalleryStorage } from "../server/storage.js";

test("storage inventory measures actual files and coalesces concurrent refreshes", async t => {
  const dataDir = mkdtempSync(join(tmpdir(), "roco-status-"));
  const storageRoot = join(dataDir, "images");
  const db = new D1Database(join(dataDir, "gallery.sqlite"));
  t.after(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  assert.throws(() => createGalleryStorage({ storageDriver: "unknown", storageRoot }), /STORAGE_DRIVER/);
  const bucket = createGalleryStorage({ storageRoot });
  const read = createStatusReader({ db, bucket, dataDir, activeUploads: () => 1 });
  await ensureSchema(db);
  const key = "gallery/测试.png";
  db.raw.prepare(`INSERT INTO gallery_items(id, object_key, category, shot_at, created_at, updated_at, size)
    VALUES ('old-photo', ?, 'lovely-ringo', '', '', '', 0)`).run(key);
  assert.equal(await bucket.head(key), null);
  await bucket.put(key, Buffer.from("image"));
  const info = await bucket.head(key);
  assert.equal(info.size, 5);
  assert.ok(!("body" in info));
  const list = t.mock.method(bucket, "list");
  const [first, second] = await Promise.all([read(), read({ refresh: true })]);
  assert.equal(list.mock.callCount(), 1);
  assert.deepEqual(first.storage, second.storage);
  assert.equal(first.storage.bytes, 5 + statSync(join(storageRoot, key + ".roco-meta.json")).size);
  assert.deepEqual(first.storage.missing, { originals: 0, thumbnails: 1, previews: 1 });
  assert.equal(first.uploads.active, 1);
  assert.equal(first.backup, null);

  await bucket.put(variantObjectKey(key, "thumbnail"), Buffer.from("thumb"));
  await bucket.put(variantObjectKey(key, "preview"), Buffer.alloc(0));
  await bucket.delete(key);
  const file = join(dataDir, ".roco-r2-status.json");
  writeFileSync(file, "{");
  const cached = await read();
  assert.equal(cached.backup, null);
  assert.deepEqual(cached.storage, first.storage);
  const summary = { snapshots: 2, latest: "2026-10-24T10:00:00.000Z", checkedAt: "2026-10-24T12:00:00.000Z" };
  writeFileSync(file, JSON.stringify({ ...summary, private: "ignored" }));
  const fresh = await read({ refresh: true });
  assert.equal(list.mock.callCount(), 2);
  assert.deepEqual(fresh.storage.missing, { originals: 1, thumbnails: 0, previews: 1 });
  assert.deepEqual(fresh.backup, summary);
});
