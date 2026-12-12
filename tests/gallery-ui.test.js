import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

// Exercise the actual page state and navigation with an in-memory card list.
function galleryClient(fetch) {
  const cards = [];
  const grid = {
    children: cards,
    get firstElementChild() { return cards[0]; },
    replaceChildren(fragment) { cards.splice(0, cards.length, ...fragment); },
    append(fragment) { cards.push(...fragment); },
    prepend(fragment) { cards.unshift(...fragment); },
    setAttribute() {},
  };
  const document = {
    body: { style: {} },
    addEventListener() {},
    createDocumentFragment() {
      const items = [];
      return { append: item => items.push(item), [Symbol.iterator]: () => items.values() };
    },
    querySelector(selector) {
      if (selector === "#gallery-grid") return grid;
      return {
        children: [], reset() {}, showModal() { this.open = true; },
        classList: { add() {}, remove() {} },
      };
    },
  };
  return runInNewContext(source + `
    let created = 0;
    renderTabs = renderHeroImage = loadComments = () => {};
    createImageCard = image => {
      created++;
      return { id: image.id, getBoundingClientRect: () => ({ top: 0 }) };
    };
    ({ state, elements, loadGalleryPage, moveLightbox, openImageById, cardsCreated: () => created,
       retry: () => loadGalleryPage(failedRequest) });
  `, { document, window: { scrollBy() {} }, fetch, AbortController, URLSearchParams });
}

function pageResponse(url) {
  const params = new URL(url, "http://localhost").searchParams;
  const page = params.has("photo") ? 11 : Number(params.get("page"));
  const start = (page - 1) * 12;
  const images = Array.from({ length: Math.min(12, 125 - start) }, (_, i) => ({ id: String(start + i + 1) }));
  return Response.json({
    categories: [{ id: "album", name: "Album" }, { id: "other", name: "Other" }],
    activeCategory: params.get("category") || "album", images,
    pagination: { page, pageSize: 12, total: 125, hasMore: page < 11 },
  });
}

test("a direct link loads once, preserves card identity and shows absolute positions in both directions", async () => {
  const urls = [];
  const client = galleryClient(async url => { urls.push(url); return pageResponse(url); });
  await client.loadGalleryPage({ photo: "125" });
  assert.equal(urls.length, 1);
  const { grid, lightboxPosition } = client.elements;
  assert.equal(lightboxPosition.textContent, "125 / 125");
  const last = grid.children.at(-1);
  for (let i = 0; i < 5; i++) await client.moveLightbox(-1);
  assert.equal(lightboxPosition.textContent, "120 / 125");
  assert.equal(grid.children.at(-1), last);
  client.openImageById("125");
  assert.equal(lightboxPosition.textContent, "125 / 125");
  assert.equal(client.cardsCreated(), 17);

  await client.loadGalleryPage();
  const first = grid.children[0];
  for (let i = 1; i < 10; i++) await client.loadGalleryPage({ mode: "append" });
  assert.equal(grid.children.length, 120);
  assert.equal(client.cardsCreated() - 17, 120);
  assert.equal(grid.children[0], first);
  client.openImageById("120");
  await client.moveLightbox(1);
  assert.equal(lightboxPosition.textContent, "121 / 125");
});

test("failed filters leave the last page intact and stale responses cannot overwrite a retry", async () => {
  let delay;
  let offline = true;
  const client = galleryClient(async url => {
    if (url.includes("q=delayed")) await new Promise(resolve => { delay = resolve; });
    if (url.includes("q=retry") && offline) throw new Error("offline");
    return pageResponse(url);
  });
  await client.loadGalleryPage();
  const first = client.elements.grid.children[0];
  const options = { categoryId: "other", sort: "asc", query: "retry" };
  assert.equal(await client.loadGalleryPage(options), false);
  assert.equal(client.state.activeCategoryId, "album");
  assert.equal(client.elements.grid.children[0], first);
  assert.equal(client.elements.sortSelect.value, "desc");
  assert.equal(client.elements.retry.hidden, false);
  offline = false;
  assert.ok(await client.retry());
  assert.equal(client.elements.sortSelect.value, "asc");
  const pending = client.loadGalleryPage({ query: "delayed" });
  await client.loadGalleryPage({ query: "newer" });
  delay();
  await pending;
  assert.equal(client.state.activeCategoryId, "other");
  assert.equal(client.state.query, "newer");
  assert.equal(client.elements.retry.hidden, true);
  assert.equal(client.state.loading, false);
});
