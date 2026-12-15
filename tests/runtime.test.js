import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { installCache } from "../server/cache.js";
import { D1Database } from "../server/db.js";
import { createRouter } from "../server/routes.js";
import { LocalGalleryBucket } from "../server/storage.js";
import { ensureSchema } from "../functions/_lib/db.js";

test("VPS runtime supports schema, upload, gallery and image delivery", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "roco-vps-"));
  const db = new D1Database(resolve(root, "gallery.sqlite"));
  const bucket = new LocalGalleryBucket(resolve(root, "images"));
  installCache({ maxBytes: 4 * 1024 * 1024, maxObjectBytes: 1024 * 1024 });

  try {
    await ensureSchema(db);
    const route = await createRouter();
    const env = {
      DB: db,
      GALLERY_BUCKET: bucket,
      MAX_UPLOAD_BYTES: String(1024 * 1024),
      FRIEND_ID_SECRET: "test-secret-that-is-long-enough",
      FRIEND_SESSION_DAYS: "30",
    };

    const initial = await route.dispatch(
      new Request("http://localhost/api/gallery"),
      env,
    );
    assert.equal(initial.status, 200);
    const initialData = await initial.json();
    assert.ok(initialData.categories.length >= 7);

    const pngBuffer = await sharp({
      create: {
        width: 1600,
        height: 1000,
        channels: 3,
        background: { r: 244, g: 181, b: 194 },
      },
    }).png().toBuffer();
    const png = new File(
      [pngBuffer],
      "sample.png",
      { type: "image/png" },
    );
    const form = new FormData();
    form.set("file", png);
    form.set("category", "lovely-ringo");
    form.set("time", "2026-07-23 12:34:56");
    form.set("title", "VPS runtime test");
    form.set("refreshSnapshot", "false");

    const uploaded = await route.dispatch(new Request(
      "http://localhost/api/admin/upload",
      {
        method: "POST",
        headers: { Origin: "http://localhost" },
        body: form,
      },
    ), env);
    assert.equal(uploaded.status, 201);
    const uploadData = await uploaded.json();
    assert.match(uploadData.image.id, /^[a-f0-9-]{36}$/);

    const image = await route.dispatch(
      new Request(`http://localhost/gallery/${uploadData.image.id}`),
      env,
    );
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("Content-Type"), "image/png");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), pngBuffer);

    const thumbnail = await route.dispatch(
      new Request(`http://localhost/gallery/${uploadData.image.id}?variant=thumbnail`),
      env,
    );
    assert.equal(thumbnail.status, 200);
    assert.equal(thumbnail.headers.get("Content-Type"), "image/webp");
    assert.match(thumbnail.headers.get("Cache-Control") || "", /immutable/);
    const thumbnailMetadata = await sharp(Buffer.from(await thumbnail.arrayBuffer())).metadata();
    assert.equal(thumbnailMetadata.width, 1024);
    assert.equal(thumbnailMetadata.height, 640);

    const preview = await route.dispatch(
      new Request(`http://localhost/gallery/${uploadData.image.id}?variant=preview`),
      env,
    );
    assert.equal(preview.status, 200);
    const previewMetadata = await sharp(Buffer.from(await preview.arrayBuffer())).metadata();
    assert.equal(previewMetadata.width, 1600);
    assert.equal(previewMetadata.height, 1000);

    const dbResult = await db.prepare("UPDATE gallery_items SET title = ?1 WHERE id = ?2")
      .bind("updated", uploadData.image.id)
      .run();
    assert.equal(dbResult.meta.changes, 1);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("uploads preserve committed files and reuse the same image after a refresh failure", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "roco-upload-"));
  const db = new D1Database(resolve(root, "gallery.sqlite"));
  const storageRoot = resolve(root, "images");
  const bucket = new LocalGalleryBucket(storageRoot);
  installCache({ maxBytes: 0, maxObjectBytes: 0 });

  try {
    const route = await createRouter();
    const env = { DB: db, GALLERY_BUCKET: bucket };
    let png = await sharp({ create: { width: 24, height: 24, channels: 3, background: "white" } })
      .png().toBuffer();
    const upload = (id, { refreshSnapshot = true, minimalResponse = false } = {}) => {
      const body = new FormData();
      body.set("file", new File([png], "sample.png", { type: "image/png" }));
      body.set("category", "lovely-ringo");
      body.set("time", "2026-07-23 12:34:56");
      body.set("uploadId", id);
      body.set("refreshSnapshot", String(refreshSnapshot));
      body.set("minimalResponse", String(minimalResponse));
      return route.dispatch(new Request("http://localhost/api/admin/upload", {
        method: "POST", headers: { Origin: "http://localhost" }, body,
      }), env);
    };

    await ensureSchema(db);
    await db.prepare("INSERT INTO gallery_snapshots VALUES ('gallery.json', '{}', '')").run();
    db.raw.exec(`CREATE TRIGGER reject_snapshot_delete BEFORE DELETE ON gallery_snapshots
      BEGIN SELECT RAISE(ABORT, 'snapshot invalidation failed'); END`);
    const id = crypto.randomUUID();
    const rolledBack = await upload(id);
    assert.equal(rolledBack.status, 500);
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM gallery_items").first()).count, 0);
    assert.deepEqual(readdirSync(resolve(storageRoot, "gallery")), []);

    db.raw.exec(`DROP TRIGGER reject_snapshot_delete;
      CREATE TRIGGER reject_snapshot_write BEFORE INSERT ON gallery_snapshots
      BEGIN SELECT RAISE(ABORT, 'snapshot refresh failed'); END`);
    const committed = await upload(id);
    assert.equal(committed.status, 201);
    const data = await committed.json();
    assert.equal(data.image.id, id);
    assert.equal(data.snapshotRefreshed, false);
    assert.equal(await db.prepare("SELECT * FROM gallery_snapshots").first(), null);

    db.raw.exec("DROP TRIGGER reject_snapshot_write");
    const retried = await upload(id, { minimalResponse: true });
    assert.equal(retried.status, 200);
    assert.deepEqual(await retried.json(), { ok: true, id });
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM gallery_items").first()).count, 1);
    for (const url of [data.image.url, data.image.thumbnailUrl, data.image.previewUrl]) {
      const image = await route.dispatch(new Request(new URL(url, "http://localhost")), env);
      assert.equal(image.status, 200);
      const bytes = Buffer.from(await image.arrayBuffer());
      if (url === data.image.url) assert.deepEqual(bytes, png);
    }
    assert.equal(JSON.parse((await db.prepare("SELECT payload FROM gallery_snapshots").first()).payload).images[0].id, id);

    const batchId = crypto.randomUUID();
    png = await sharp(png).negate().png().toBuffer();
    const concurrent = await Promise.all([
      upload(batchId, { refreshSnapshot: false, minimalResponse: true }),
      upload(batchId, { refreshSnapshot: false, minimalResponse: true }),
    ]);
    assert.equal(concurrent.filter((response) => response.status === 201).length, 1);
    assert.ok(concurrent.some((response) => [200, 409].includes(response.status)));
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM gallery_items").first()).count, 2);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("bulk edits reject oversized selections and roll back all chunks if a later update fails", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "roco-bulk-"));
  const db = new D1Database(resolve(root, "gallery.sqlite"));
  installCache({ maxBytes: 0, maxObjectBytes: 0 });

  try {
    await ensureSchema(db);
    const route = await createRouter();
    const ids = Array.from({ length: 1001 }, (_, index) => `bulk-${String(index).padStart(7, "0")}`);
    const update = (selected) => route.dispatch(new Request("http://localhost/api/admin/bulk", {
      method: "POST",
      headers: { Origin: "http://localhost", "Content-Type": "application/json" },
      body: JSON.stringify({ ids: selected, action: "pin-on" }),
    }), { DB: db });
    const countPinned = async () => (await db.prepare("SELECT COUNT(*) AS count FROM gallery_items WHERE is_pinned = 1").first()).count;
    await db.batch(ids.map((id) => db.prepare(`INSERT INTO gallery_items
      (id, object_key, category, shot_at, created_at, updated_at)
      VALUES (?1, ?1, 'lovely-ringo', '2026-07-23 12:34:56', '', '')`).bind(id)));
    await db.prepare("INSERT INTO gallery_snapshots VALUES ('gallery.json', '{}', '')").run();

    const oversized = await update(ids);
    assert.equal(oversized.status, 400);
    assert.equal(await countPinned(), 0);

    db.raw.exec(`CREATE TRIGGER reject_later_chunk BEFORE UPDATE OF is_pinned ON gallery_items
      WHEN NEW.id = 'bulk-0000050' BEGIN SELECT RAISE(ABORT, 'second chunk failed'); END`);
    const rolledBack = await update(ids.slice(0, 51));
    assert.equal(rolledBack.status, 500);
    assert.equal(await countPinned(), 0);
    assert.ok(await db.prepare("SELECT * FROM gallery_snapshots").first());

    db.raw.exec("DROP TRIGGER reject_later_chunk");
    const saved = await update(ids.slice(0, 1000));
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { ok: true, changed: 1000 });
    assert.equal(await countPinned(), 1000);
    assert.equal(await db.prepare("SELECT * FROM gallery_snapshots").first(), null);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
