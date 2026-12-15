import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { D1Database } from "../server/db.js";
import { createRouter } from "../server/routes.js";
import { LocalGalleryBucket } from "../server/storage.js";
import { installCache } from "../server/cache.js";
import { createVariantQueue } from "../server/variant-queue.js";
import { ensureSchema } from "../functions/_lib/db.js";
import { uploadBatch } from "../public/admin/modules/upload-queue.js";

async function fixture(t) {
  const root = mkdtempSync(resolve(tmpdir(), "roco-queue-"));
  const db = new D1Database(resolve(root, "db.sqlite"));
  const bucket = new LocalGalleryBucket(root);
  const env = { DB: db, GALLERY_BUCKET: bucket, queue: { wake() {} } };
  installCache({ maxBytes: 0 });
  t.after(async () => {
    await env.queue.stop?.();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  await ensureSchema(db);
  const router = await createRouter();
  const api = (path, method = "GET", body) =>
    router.dispatch(new Request("http://localhost/api/" + path, { method, body }), env);
  const upload = (bytes, time = "11-20-30") => {
    const body = new FormData();
    body.set("uploadId", crypto.randomUUID());
    body.set("background", "true");
    body.set("refreshSnapshot", "false");
    body.set("minimalResponse", "true");
    body.set("file", new File([bytes], `2026-12-16_${time}.png`, { type: "image/png" }));
    body.set("category", "lovely-ringo");
    body.set("time", "2026-12-16 " + time.replaceAll("-", ":"));
    return api("admin/upload", "POST", body);
  };
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "red" } }).png().toBuffer();
  return { db, env, root, api, upload, png, bucket };
}

test("parallel upload deduplicates by bytes, preserves same-time photos and resumes queued work", async t => {
  const { api, db, env, root, png, upload } = await fixture(t);
  const responses = await Promise.all([upload(png), upload(png)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 202]);
  const saved = await responses.find(r => r.status === 202).json();
  const duplicate = await responses.find(r => r.status === 200).json();
  assert.equal(duplicate.id, saved.id);
  assert.equal(duplicate.duplicate, true);
  assert.equal(readdirSync(resolve(root, "gallery")).length, 2);
  assert.equal((await (await upload(png, "21-22-23")).json()).duplicate, true);
  const other = await (await upload(await sharp(png).negate().png().toBuffer())).json();
  assert.equal(other.timeConflict, true);
  assert.notEqual(other.id, saved.id);
  assert.equal((await upload(Buffer.from("bad"))).status, 400);
  assert.equal((await (await api("gallery?page=1")).json()).pagination.total, 0);
  assert.equal((await (await api("admin/processing")).json()).jobs.length, 2);
  db.raw.exec("UPDATE gallery_items SET variant_state = 'processing'");
  env.queue = createVariantQueue(env);
  env.queue.wake();
  for (let i = 0; i < 200 && db.raw.prepare("SELECT 1 FROM gallery_items WHERE variant_state IS NOT NULL").get(); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal((await (await api("gallery?page=1")).json()).pagination.total, 2);
  assert.equal(readdirSync(resolve(root, "gallery")).length, 12);
});

test("legacy hash backfill groups originals, protects the last copy and supports retry without upload", async t => {
  const { api, db, png, env, bucket, upload } = await fixture(t);
  for (const id of ["legacy-photo-1", "legacy-photo-2", "legacy-photo-3"]) {
    db.raw.prepare(`INSERT INTO gallery_items(id, object_key, category, shot_at, created_at, updated_at)
      VALUES (?, ?, 'lovely-ringo', '', '', '')`).run(id, id + ".png");
    await bucket.put(id + ".png", png);
  }
  assert.equal((await (await upload(png)).json()).duplicate, true);
  db.raw.exec(`UPDATE gallery_items SET content_hash = NULL WHERE id = 'legacy-photo-1';
    UPDATE gallery_items SET is_featured = 1 WHERE id = 'legacy-photo-2'`);
  const scan = await api("admin/duplicates", "POST", JSON.stringify({ action: "scan", after: "" }));
  assert.deepEqual(await scan.json(), { checked: 1, missing: 0, next: null });
  const path = "admin/gallery?page=1&state=duplicates";
  const list = await (await api(path)).json();
  assert.equal(list.images.length, 3);
  assert.deepEqual((await (await api(path + "&view=selection")).json()).ids, ["legacy-photo-3"]);
  for (const [n, expected] of [[3, 200], [2, 200], [1, 409]]) {
    assert.equal((await api(`admin/gallery/legacy-photo-${n}?duplicate=1`, "DELETE")).status, expected);
  }
  assert.ok(await bucket.head("legacy-photo-1.png"));
  db.raw.exec("UPDATE gallery_items SET variant_state = 'failed'");
  env.queue = createVariantQueue(env);
  assert.equal((await (await api("admin/processing", "POST")).json()).retried, 1);
  await env.queue.stop();
  assert.ok(await bucket.head("legacy-photo-1.preview.webp"));
});

test("browser queue limits concurrent transfers, retries transient failures and skips repeated data", async () => {
  const jobs = ["a", "b", "a", "c", "d"].map(data => ({ file: new File([data], data), id: crypto.randomUUID() }));
  let peak = 0, active = 0, attempts = 0;
  const limits = { concurrency: 3, processing: 1, maxBytes: 1024, smallRequestBytes: 128 * 1024 };
  await uploadBatch(jobs, limits, job => job.id, (job, stage) => { job.stage = stage; }, {
    check: async () => ({ matches: [] }), sleep: async () => {},
    async send() {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      if (!attempts++) throw Object.assign(new Error(), { status: 503 });
      return { processing: "queued" };
    },
  });
  assert.equal(peak, 3);
  assert.equal(attempts, 5);
  assert.deepEqual(jobs.map(job => job.stage), ["accepted", "accepted", "skipped", "accepted", "accepted"]);
});
