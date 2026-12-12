import { request } from "../shared/api.js";
import { normalizeHeroImage, normalizeImages } from "./model.js";
import { createCardRenderer } from "./cards.js";
import { createSocial } from "./social.js";
import { createLightbox } from "./lightbox.js";

export function createGallery({ document, window, requestJson = request }) {
  let galleryRequest = null;
  let failedRequest = null;
  let pendingCategory = "";
  let replacingGallery = false;
  let searchTimer = null;

  const state = {
    pagination: null,
    firstPage: 1,
    loading: false,
    categories: [],
    activeCategoryId: "",
    sortDirection: "desc",
    query: "",
    visibleImages: [],
    lightboxIndex: 0,
    heroImage: null,
    friend: null,
    friendSessionExpiresAt: null,
    friendServiceAvailable: true,
    commentsByImage: new Map(),
    imageIds: new Set(),
  };

  const elements = {
    header: document.querySelector(".app-header"),
    headerMedia: document.querySelector("#header-media"),
    headerCover: document.querySelector("#header-cover"),
    friendEntry: document.querySelector("#friend-entry"),
    friendEntryLabel: document.querySelector("#friend-entry-label"),
    tabs: document.querySelector("#category-tabs"),
    grid: document.querySelector("#gallery-grid"),
    empty: document.querySelector("#empty-state"),
    summary: document.querySelector("#result-summary"),
    sortBadge: document.querySelector("#sort-badge"),
    sortSelect: document.querySelector("#sort-select"),
    searchInput: document.querySelector("#search-input"),
    retry: document.querySelector("#retry-gallery"),
    retryButton: document.querySelector("#retry-gallery button"),
    galleryPrevious: document.querySelector("#gallery-previous"),
    loadPrevious: document.querySelector("#load-previous"),
    galleryMore: document.querySelector("#gallery-more"),
    loadMore: document.querySelector("#load-more"),
    lightbox: document.querySelector("#lightbox"),
    lightboxImage: document.querySelector("#lightbox-image"),
    lightboxPosition: document.querySelector("#lightbox-position"),
    lightboxTitle: document.querySelector("#lightbox-title"),
    lightboxTime: document.querySelector("#lightbox-time"),
    lightboxCategory: document.querySelector("#lightbox-category"),
    lightboxComment: document.querySelector("#lightbox-comment"),
    lightboxClose: document.querySelector("#lightbox-close"),
    lightboxPrev: document.querySelector("#lightbox-prev"),
    lightboxNext: document.querySelector("#lightbox-next"),
    lightboxStage: document.querySelector("#lightbox-stage"),
    openOriginal: document.querySelector("#open-original"),
    downloadOriginal: document.querySelector("#download-original"),
    imageLoader: document.querySelector("#image-loader"),
    commentsCount: document.querySelector("#comments-count"),
    commentsStatus: document.querySelector("#comments-status"),
    commentsList: document.querySelector("#comments-list"),
    commentsMore: document.querySelector("#comments-more"),
    commentsLogin: document.querySelector("#comments-login"),
    commentsGuest: document.querySelector("#comments-guest"),
    commentsGuestLogin: document.querySelector("#comments-guest-login"),
    commentForm: document.querySelector("#comment-form"),
    commentAs: document.querySelector("#comment-as"),
    friendDialog: document.querySelector("#friend-dialog"),
    friendDialogClose: document.querySelector("#friend-dialog-close"),
    friendLoginForm: document.querySelector("#friend-login-form"),
    friendSession: document.querySelector("#friend-session"),
    friendSessionName: document.querySelector("#friend-session-name"),
    friendLogout: document.querySelector("#friend-logout"),
    friendAuthMessage: document.querySelector("#friend-auth-message"),
  };

  const createImageCard = createCardRenderer(document, openImageById);
  const social = createSocial({ document, elements, state, requestJson, createImageCard });
  const { bind: bindLightbox, openLightbox, moveLightbox } = createLightbox({
    document, elements, state, loadGalleryPage, loadComments: social.loadComments,
  });

  async function init() {
    bindControls();
    social.bind();
    bindLightbox();
    void social.loadFriendSession();

    const photo = new URL(window.location.href).searchParams.get("photo") || "";
    await loadGalleryPage({ photo });
  }

  function renderHeroImage() {
    const image = state.heroImage;
    if (!image) {
      elements.headerMedia.hidden = true;
      elements.header.classList.remove("has-cover", "is-cover-ready");
      return;
    }

    let preload = document.querySelector("#hero-image-preload");
    if (!preload) {
      preload = document.createElement("link");
      preload.id = "hero-image-preload";
      preload.rel = "preload";
      preload.as = "image";
      document.head.append(preload);
    }
    preload.fetchPriority = "high";
    preload.href = image.previewUrl;

    elements.headerMedia.hidden = false;
    elements.header.classList.add("has-cover");
    elements.header.classList.remove("is-cover-ready");
    elements.headerCover.alt = image.title || `${image.categoryName || "冒险"}标题照片`;
    elements.headerCover.loading = "eager";
    elements.headerCover.fetchPriority = "high";
    elements.headerCover.onload = () => {
      elements.header.classList.add("is-cover-ready");
    };
    elements.headerCover.onerror = () => {
      elements.headerMedia.hidden = true;
      elements.header.classList.remove("has-cover", "is-cover-ready");
    };
    elements.headerCover.src = image.previewUrl;
  }

  function renderTabs() {
    elements.tabs.replaceChildren();
    state.categories.forEach((category) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "category-button";
      button.id = `tab-${category.id}`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", "gallery-grid");
      button.setAttribute("aria-selected", String(category.id === state.activeCategoryId));
      button.tabIndex = category.id === state.activeCategoryId ? 0 : -1;

      const label = document.createElement("span");
      label.className = "category-label";
      const name = document.createElement("strong");
      name.textContent = category.name;
      const count = document.createElement("span");
      count.textContent = `${category.imageCount} 个瞬间`;
      label.append(name, count);
      button.append(label);
      button.addEventListener("click", () => selectCategory(category.id));
      button.addEventListener("keydown", handleTabKeys);
      elements.tabs.append(button);
    });
  }

  function selectCategory(categoryId) {
    if (state.activeCategoryId === categoryId && !state.loading && !failedRequest) return;
    void applyFilters(categoryId);
  }

  function applyFilters(categoryId = pendingCategory || state.activeCategoryId) {
    clearTimeout(searchTimer);
    searchTimer = null;
    return loadGalleryPage({
      categoryId,
      query: elements.searchInput.value,
      sort: elements.sortSelect.value === "asc" ? "asc" : "desc",
    });
  }

  function handleTabKeys(event) {
    const vertical = matchMedia("(min-width: 561px)").matches;
    const previousKey = vertical ? "ArrowUp" : "ArrowLeft";
    const nextKey = vertical ? "ArrowDown" : "ArrowRight";
    if (![previousKey, nextKey, "Home", "End"].includes(event.key)) return;
    event.preventDefault();

    const ids = state.categories.map((category) => category.id);
    const currentIndex = ids.indexOf(pendingCategory || state.activeCategoryId);
    let nextIndex = currentIndex;
    if (event.key === previousKey) nextIndex = (currentIndex - 1 + ids.length) % ids.length;
    if (event.key === nextKey) nextIndex = (currentIndex + 1) % ids.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = ids.length - 1;
    selectCategory(ids[nextIndex]);
    document.querySelector(`#tab-${CSS.escape(ids[nextIndex])}`)?.focus();
  }

  async function loadGalleryPage(options = {}) {
    const { mode = "replace", categoryId = state.activeCategoryId, photo = "",
      query = state.query, sort = state.sortDirection } = options;
    const initial = !state.pagination;
    const page = mode === "append" ? state.pagination.page + 1
      : mode === "prepend" ? state.firstPage - 1 : 1;
    const params = new URLSearchParams({ page, category: categoryId, q: query, sort });
    if (photo) params.set("photo", photo);
    if (!initial) params.set("view", "items");

    galleryRequest?.abort();
    const controller = new AbortController();
    galleryRequest = controller;
    pendingCategory = categoryId;
    replacingGallery = mode === "replace";
    failedRequest = null;
    state.loading = true;
    updateLoadMoreState();
    try {
      const data = await requestJson(`/api/gallery?${params}`, { signal: controller.signal });
      if (controller.signal.aborted) return false;
      const categories = initial ? data.categories : state.categories;
      const category = categories.find(item => item.id === data.activeCategory);
      if (!category || !data.pagination || !Array.isArray(data.images)) throw new Error("图库数据不完整");
      const images = normalizeImages(data.images, category);
      state.activeCategoryId = category.id;
      if (initial) {
        state.categories = categories;
        state.heroImage = normalizeHeroImage(data.heroImage);
        renderHeroImage();
        renderTabs();
      }
      state.query = query;
      state.sortDirection = sort;
      elements.searchInput.value = query;
      elements.sortSelect.value = sort;
      if (mode !== "prepend") state.pagination = data.pagination;
      if (mode !== "append") state.firstPage = data.pagination.page;
      renderGallery(category, images, mode);
      if (photo) {
        const index = state.visibleImages.findIndex(image => image.id === photo);
        if (index >= 0) openLightbox(index);
      }
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      failedRequest = options;
      elements.searchInput.value = state.query;
      elements.sortSelect.value = state.sortDirection;
      elements.summary.textContent = `加载失败，${error.message}`;
      if (initial) elements.grid.hidden = true;
      if (elements.lightbox.open) elements.lightboxPosition.textContent = "加载失败，请再次翻页";
      return false;
    } finally {
      if (galleryRequest === controller) {
        galleryRequest = null;
        pendingCategory = "";
        replacingGallery = false;
        state.loading = false;
        updateLoadMoreState();
      }
    }
  }

  function renderGallery(category, images, mode) {
    const grid = elements.grid;
    const anchor = mode === "prepend" ? grid.firstElementChild : null;
    const top = anchor?.getBoundingClientRect().top;
    const fragment = document.createDocumentFragment();
    if (mode === "replace") {
      state.visibleImages = [];
      state.imageIds.clear();
      for (const button of elements.tabs.children) {
        const selected = button.id === `tab-${category.id}`;
        button.setAttribute("aria-selected", String(selected));
        button.tabIndex = selected ? 0 : -1;
      }
    }
    const added = [];
    for (const image of images) {
      if (state.imageIds.has(image.id)) continue;
      state.imageIds.add(image.id);
      const index = mode === "prepend" ? added.length : state.visibleImages.length + added.length;
      fragment.append(createImageCard(image, index));
      added.push(image);
    }
    if (mode === "prepend") {
      state.visibleImages.unshift(...added);
      if (elements.lightbox.open) state.lightboxIndex += added.length;
      grid.prepend(fragment);
    } else {
      state.visibleImages.push(...added);
      if (mode === "replace") grid.replaceChildren(fragment);
      else grid.append(fragment);
    }
    const count = state.pagination.total;
    const queryNote = state.query.trim() ? ` · 搜索“${state.query.trim()}”` : "";
    elements.summary.textContent = `${category.name} · ${count} 张影像${queryNote}`;
    elements.sortBadge.textContent = state.sortDirection === "desc" ? "时间倒序" : "时间正序";
    elements.empty.hidden = count !== 0;
    grid.hidden = count === 0;
    elements.galleryPrevious.hidden = state.firstPage <= 1;
    if (anchor) window.scrollBy(0, anchor.getBoundingClientRect().top - top);
  }

  function updateLoadMoreState() {
    elements.grid.setAttribute("aria-busy", String(state.loading));
    elements.retry.hidden = !failedRequest;
    elements.loadPrevious.disabled = state.loading;
    elements.loadMore.disabled = state.loading;
    elements.galleryMore.hidden = !state.pagination?.hasMore;
    elements.loadMore.textContent = state.loading ? "正在加载…" : "继续加载";
  }

  function loadMoreImages() {
    if (!state.loading && !searchTimer && state.pagination?.hasMore) void loadGalleryPage({ mode: "append" });
  }

  function openImageById(id) {
    if (replacingGallery || searchTimer) return;
    const index = state.visibleImages.findIndex(image => image.id === id);
    if (index >= 0) openLightbox(index);
  }

  function retry() {
    if (failedRequest) return loadGalleryPage(failedRequest);
  }

  function bindControls() {
    elements.sortSelect.addEventListener("change", () => void applyFilters());
    elements.searchInput.addEventListener("input", () => {
      clearTimeout(searchTimer);
      const categoryId = pendingCategory || state.activeCategoryId;
      galleryRequest?.abort();
      searchTimer = setTimeout(() => void applyFilters(categoryId), 180);
    });
    elements.retryButton.addEventListener("click", retry);
    elements.loadPrevious.addEventListener("click", () => {
      if (!state.loading && !searchTimer && state.firstPage > 1) void loadGalleryPage({ mode: "prepend" });
    });
    elements.loadMore.addEventListener("click", loadMoreImages);
    if ("IntersectionObserver" in window) {
      const loadMoreObserver = new IntersectionObserver((entries) => {
        if (!failedRequest && entries.some((entry) => entry.isIntersecting)) loadMoreImages();
      }, { rootMargin: "600px 0px" });
      loadMoreObserver.observe(elements.galleryMore);
    }
  }

  return { init, state, elements, loadGalleryPage, moveLightbox, openImageById, retry };
}
