import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import sharp from "sharp";
import { D1Database } from "../server/db.js";
import { createRouter } from "../server/routes.js";
import { installCache } from "../server/cache.js";
import { serveStatic } from "../server/static.js";
import { ensureSchema, getSetting } from "../functions/_lib/db.js";
import { iconSettings } from "../functions/_lib/site-icon.js";

test("icon crop uses the selected pixels after EXIF orientation and rejects invalid rectangles", async () => {
  const bytes = await sharp({ create: { width: 400, height: 200, channels: 3, background: "red" } })
    .composite([{ input: { create: { width: 200, height: 200, channels: 3, background: "blue" } }, left: 200, top: 0 }])
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const image = new File([bytes], "test.jpg");
  const result = await iconSettings(image, { left: 30, top: 250, size: 100 });
  const stats = await sharp(Buffer.from(result.site_icon_touch, "base64")).stats();
  assert.ok(stats.channels[2].mean > 245);
  for (const size of [-1, 0, 1.5, 201]) {
    await assert.rejects(iconSettings(image, { left: 0, top: 0, size }), /Invalid crop/);
  }
});

test("site icons persist, invalidate cached pages and reset without changing other settings", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "roco-icon-"));
  const path = resolve(root, "gallery.sqlite");
  let db = new D1Database(path);
  installCache({ maxBytes: 0, maxObjectBytes: 0 });
  try {
    await ensureSchema(db);
    const router = await createRouter();
    const base = "http://localhost";
    const get = (url, headers) => serveStatic(new Request(base + url, { headers }),
      fileURLToPath(new URL("../public", import.meta.url)), db);
    const save = body => router.dispatch(new Request(base + "/api/admin/site-settings",
      { method: "POST", body }), { DB: db });
    const original = await get("/favicon.png");
    const originalBytes = await original.bytes();
    const etag = original.headers.get("etag");
    const oldPage = await get("/");
    const form = new FormData();
    const input = await sharp({ create: { width: 480, height: 250, channels: 3, background: "#aff" } })
      .jpeg().toBuffer();
    form.set("icon", new File([input], "avatar.jpg", { type: "image/jpeg" }));
    form.set("recentLimit", "50");
    const response = await save(form);
    assert.equal(response.status, 200);
    const { settings } = await response.json();
    assert.match(settings.iconVersion, /^[0-9a-f]{16}$/);
    db.close();
    db = new D1Database(path);
    for (const url of ["/", "/admin/"]) {
      const page = await get(url, { "If-None-Match": oldPage.headers.get("etag") });
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.ok(html.includes("/favicon.png?v=" + settings.iconVersion));
      assert.ok(html.includes("/apple-touch-icon.png?v=" + settings.iconVersion));
      assert.equal(+page.headers.get("content-length"), Buffer.byteLength(html));
    }
    const png = await get("/favicon.png", { "If-None-Match": etag });
    assert.equal(png.status, 200);
    assert.equal((await sharp(await png.bytes()).metadata()).width, 96);
    assert.equal((await sharp(await (await get("/apple-touch-icon.png")).bytes()).metadata()).width, 180);
    const ico = Buffer.from(await (await get("/favicon.ico")).bytes());
    assert.equal(ico.readUInt16LE(4), 3);
    for (const [index, size] of [16, 32, 48].entries()) {
      const offset = ico.readUInt32LE(18 + 16 * index);
      assert.equal((await sharp(ico.subarray(offset)).metadata()).width, size);
    }
    assert.equal((await get("/favicon.png", { "If-None-Match": png.headers.get("etag") })).status, 304);
    assert.deepEqual(await (await get("/favicon.png?default=1")).bytes(), originalBytes);

    form.set("icon", new File(["invalid"], "broken.png", { type: "image/png" }));
    form.set("recentLimit", "100");
    assert.equal((await save(form)).status, 400);
    assert.equal(await getSetting(db, "recent_limit"), "50");
    assert.equal(await getSetting(db, "site_icon_version"), settings.iconVersion);
    assert.equal((await save(JSON.stringify({ heroMode: "all" }))).status, 200);
    assert.equal(await getSetting(db, "site_icon_version"), settings.iconVersion);

    const reset = new FormData();
    reset.set("resetIcon", "true");
    assert.equal((await save(reset)).status, 200);
    assert.deepEqual(await (await get("/favicon.png")).bytes(), originalBytes);
    assert.equal(await getSetting(db, "site_icon_version"), "");
    assert.equal(await getSetting(db, "hero_mode"), "all");
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
