import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { D1Database } from "../server/db.js";
import { createRouter } from "../server/routes.js";
import { installCache } from "../server/cache.js";
import { ensureSchema, setSetting } from "../functions/_lib/db.js";

test("gallery pagination preserves filters, deep links, hero visibility and legacy responses", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "roco-pages-"));
  const db = new D1Database(resolve(root, "gallery.sqlite"));
  installCache({ maxBytes: 0, maxObjectBytes: 0 });
  try {
    await ensureSchema(db);
    const router = await createRouter();
    const read = async (path) => {
      const response = await router.dispatch(new Request(`http://localhost${path}`), { DB: db });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const ids = Array.from({ length: 125 }, (_, index) => `photo-${String(index).padStart(8, "0")}`);
    await db.batch(ids.map((id) => db.prepare(`INSERT INTO gallery_items
      (id, object_key, category, title, shot_at, created_at, updated_at)
      VALUES (?1, ?1, 'lovely-ringo', ?1, '2026-12-01 12:00:00', '2026-12-01T12:00:00Z', '')`).bind(id)));
    const first = await read("/api/admin/gallery?page=1");
    assert.equal(first.images.length, 50);
    assert.equal(first.pagination.total, 125);
    const second = await read("/api/admin/gallery?page=2");
    assert.equal(new Set([...first.images, ...second.images].map((image) => image.id)).size, 100);
    const filtered = await read(`/api/admin/gallery?page=1&q=${ids[0]}`);
    assert.equal(filtered.images[0].id, ids[0]);
    assert.equal(filtered.pagination.total, 1);
    assert.equal((await read("/api/admin/gallery")).images.length, 125);
    const recent = await read("/api/gallery?page=1");
    assert.equal(recent.images.length, 12);
    assert.equal(recent.pagination.total, 30);
    const linked = await read(`/api/gallery?page=1&photo=${ids[0]}`);
    assert.equal(linked.activeCategory, "lovely-ringo");
    assert.ok(linked.images.some((image) => image.id === ids[0]));
    const sorted = await read("/api/gallery?page=1&category=lovely-ringo&sort=asc");
    assert.equal(sorted.images[0].id, ids[0]);

    await db.batch(Array.from({ length: 305 }, (_, index) => db.prepare(`INSERT INTO photo_comments
      (id, image_id, author_name, content, created_at, updated_at)
      VALUES (?1, ?2, 'friend', 'search-marker', '2026-12-01T12:00:00Z', '')`).bind(`comment-${String(index).padStart(8, "0")}`, ids[0])));
    const search = await read("/api/gallery?page=1&category=lovely-ringo&q=search-marker");
    assert.equal(search.images.length, 1);
    assert.equal(search.images[0].friendComments.length, 2);
    assert.equal(search.images[0].friendCommentCount, 305);
    const comments = await read(`/api/comments/${ids[0]}`);
    assert.equal(comments.comments.length, 100);
    assert.equal(comments.total, 305);
    const next = await read(`/api/comments/${ids[0]}?cursor=${encodeURIComponent(comments.nextCursor)}`);
    assert.equal(new Set([...comments.comments, ...next.comments].map((comment) => comment.id)).size, 200);
    const admin = await read(`/api/admin/comments?read=0&imageId=${ids[0]}`);
    assert.equal(admin.comments.length, 300);
    const tail = await read(`/api/admin/comments?read=0&imageId=${ids[0]}&cursor=${encodeURIComponent(admin.nextCursor)}`);
    assert.equal(tail.comments.length, 5);
    assert.equal(tail.nextCursor, null);
    assert.equal((await router.dispatch(new Request("http://localhost/api/admin/comments?cursor=bad"), { DB: db })).status, 400);

    await setSetting(db, "hero_image_id", ids[0]);
    await db.prepare("UPDATE gallery_categories SET is_visible = 0 WHERE id = 'lovely-ringo'").run();
    assert.equal((await read("/api/gallery?page=1")).heroImage, null);
    assert.equal((await read("/api/gallery")).heroImage, null);
    assert.equal((await read(`/api/gallery?page=1&photo=${ids[0]}`)).images.length, 0);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
