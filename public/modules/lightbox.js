import { formatTime } from "./model.js";

export function createLightbox({ document, elements, state, loadGalleryPage, loadComments }) {
  function bind() {
    elements.lightboxClose.addEventListener("click", closeLightbox);
    elements.lightboxPrev.addEventListener("click", () => moveLightbox(-1));
    elements.lightboxNext.addEventListener("click", () => moveLightbox(1));
    elements.lightbox.addEventListener("click", (event) => {
      if (event.target === elements.lightbox) closeLightbox();
    });
    elements.lightbox.addEventListener("keydown", handleLightboxKeys);
    elements.lightbox.addEventListener("close", () => {
      elements.lightboxImage.src = "";
      document.body.style.overflow = "";
      elements.grid.children[state.lightboxIndex]?.scrollIntoView({ block: "nearest" });
    });

    let touchStartX = null;
    elements.lightboxStage.addEventListener("touchstart", (event) => {
      touchStartX = event.target.closest(".comments-panel")
        ? null
        : event.changedTouches[0].clientX;
    }, { passive: true });
    elements.lightboxStage.addEventListener("touchend", (event) => {
      if (touchStartX === null) return;
      const distance = event.changedTouches[0].clientX - touchStartX;
      if (Math.abs(distance) > 55) moveLightbox(distance > 0 ? -1 : 1);
      touchStartX = null;
    }, { passive: true });
  }

  function openLightbox(index) {
    state.lightboxIndex = index;
    updateLightbox();
    if (!elements.lightbox.open) elements.lightbox.showModal();
    document.body.style.overflow = "hidden";
  }

  function closeLightbox() {
    if (elements.lightbox.open) elements.lightbox.close();
  }

  async function moveLightbox(direction) {
    if (state.loading) return;
    let nextIndex = state.lightboxIndex + direction;
    if (nextIndex < 0 && state.firstPage > 1) {
      if (!await loadGalleryPage({ mode: "prepend" })) return;
      nextIndex = state.lightboxIndex - 1;
    }
    if (nextIndex >= state.visibleImages.length && state.pagination?.hasMore && !state.loading) {
      if (!await loadGalleryPage({ mode: "append" })) return;
    }
    if (nextIndex < 0 || nextIndex >= state.visibleImages.length) return;
    state.lightboxIndex = nextIndex;
    updateLightbox();
  }

  function updateLightbox() {
    const image = state.visibleImages[state.lightboxIndex];
    if (!image) return;
    elements.commentForm.reset();
    const offset = (state.firstPage - 1) * state.pagination.pageSize;
    elements.lightboxPosition.textContent = `${offset + state.lightboxIndex + 1} / ${state.pagination.total}`;
    elements.lightboxTitle.textContent = image.title || "冒险瞬间";
    elements.lightboxTime.textContent = formatTime(image.time);
    elements.lightboxCategory.textContent = image.categoryName;
    elements.lightboxComment.textContent = image.comment;
    elements.lightboxComment.hidden = !image.comment;
    elements.openOriginal.href = image.url;
    elements.downloadOriginal.href = `${image.url}?download=1`;
    elements.downloadOriginal.download = `${image.time.replace(/[: ]/g, "-")}-${image.id}`;
    elements.lightboxPrev.disabled = state.lightboxIndex === 0 && state.firstPage === 1;
    elements.lightboxNext.disabled = state.lightboxIndex === state.visibleImages.length - 1 && !state.pagination?.hasMore;
    elements.lightboxImage.alt = image.title || `${image.categoryName}大图`;
    elements.lightboxImage.classList.add("is-loading");
    elements.imageLoader.classList.add("is-visible");
    elements.lightboxImage.onload = () => {
      elements.lightboxImage.classList.remove("is-loading");
      elements.imageLoader.classList.remove("is-visible");
    };
    elements.lightboxImage.onerror = () => {
      elements.lightboxImage.classList.remove("is-loading");
      elements.imageLoader.classList.remove("is-visible");
    };
    elements.lightboxImage.src = image.previewUrl;
    loadComments(image);
  }

  function handleLightboxKeys(event) {
    if (event.target.matches("input, textarea, select")) return;
    if (event.key === "ArrowLeft") moveLightbox(-1);
    if (event.key === "ArrowRight") moveLightbox(1);
  }

  return { bind, openLightbox, moveLightbox };
}
