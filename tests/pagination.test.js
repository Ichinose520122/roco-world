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
    assert.equal(linked.pagination.page, 11);
    assert.equal(linked.pagination.total, 125);
    const partial = await read("/api/gallery?page=11&category=lovely-ringo&view=items");
    assert.deepEqual(partial.images, linked.images);
    assert.deepEqual(partial.pagination, linked.pagination);
    assert.equal("heroImage" in partial, false);
    assert.equal("totals" in partial, false);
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

test("category IDs take precedence and ambiguous or unknown legacy photos stay manageable", async () => {
  const db = new D1Database(":memory:");
  installCache({ maxBytes: 0, maxObjectBytes: 0 });
  try {
    await ensureSchema(db);
    db.raw.exec(`
      UPDATE gallery_categories SET name = 'lovely-ringo', aliases_json = '["legacy","shared"]' WHERE id = 'lovely-pets';
      UPDATE gallery_categories SET aliases_json = '["shared"]' WHERE id = 'lovely-friends';
      DELETE FROM gallery_categories WHERE id = 'starlight-duel';
      UPDATE gallery_settings SET value = '2026-10-friend-verification-v1' WHERE key = 'runtime_schema_version';
    `);
    const insert = db.raw.prepare(`INSERT INTO gallery_items
      (id, object_key, category, shot_at, created_at, updated_at) VALUES (?, ?, ?, '', '', '')`);
    for (const label of ["lovely-ringo", "legacy", "unknown", "shared", "可爱的主人公"]) {
      insert.run("photo-legacy-" + label, label, label);
    }
    await ensureSchema(db, { forceMigration: true });
    const router = await createRouter();
    const dispatch = (path, body, method = "POST") => router.dispatch(
      new Request("http://localhost/api/" + path, body ? { method, body: JSON.stringify(body) } : {}), { DB: db },
    );
    const read = async path => (await dispatch(path)).json();
    const admin = await read("admin/gallery?page=1");
    assert.equal(admin.pagination.total, 5);
    assert.equal(admin.uncategorizedCount, 2);
    assert.equal(admin.categories.some(item => item.id === "starlight-duel"), false);
    assert.equal(admin.categories.find(item => item.id === "lovely-ringo").imageCount, 2);
    assert.equal(admin.categories.find(item => item.id === "lovely-pets").imageCount, 1);
    const ungrouped = await read("admin/gallery?page=1&category=uncategorized");
    assert.deepEqual(ungrouped.images.map(item => item.id).sort(), ["photo-legacy-shared", "photo-legacy-unknown"]);
    assert.ok(ungrouped.images.every(item => item.categoryName === "未分组"));
    const visible = await read("gallery?page=1");
    assert.equal(visible.pagination.total, 3);
    assert.equal(new Set(visible.images.map(item => item.id)).size, 3);
    assert.equal((await dispatch("admin/category-settings", { categories: admin.categories })).status, 409);
    assert.equal((await dispatch("admin/categories", { name: "RECENT-UPDATES" })).status, 409);
    assert.equal((await dispatch("admin/categories/lovely-pets", { name: "LOVELY-RINGO" }, "PATCH")).status, 409);
    assert.equal((await dispatch("admin/categories/lovely-pets", { name: "精灵" }, "PATCH")).status, 200);
    assert.equal((await dispatch("admin/bulk", {
      action: "move", ids: ungrouped.images.map(item => item.id), category: "lovely-pets",
    })).status, 200);
    assert.equal((await read("admin/gallery?page=1&category=uncategorized")).pagination.total, 0);
    assert.equal((await read("gallery?page=1")).pagination.total, 5);
  } finally {
    db.close();
  }
});
