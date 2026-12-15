import { request } from "../../shared/api.js";
import { state, elements, makeBadge, renderAdminSignals, formatDisplayTime, formatBytes, showToast } from "./context.js";
import { createEditor } from "./editor.js";
import { createCategories } from "./categories.js";

const editor = createEditor(loadGallery);
const categories = createCategories(loadGallery);
let galleryRequest = 0;
let anchor = null;
let busy = false;
const hint = "点选图片或勾选框可多选，按住 Shift 连选。翻页保留选择，更改筛选会清空。";

function resetSelection() {
  anchor = null;
  state.selectedIds.clear();
  renderSelectionState();
}

function galleryParams() {
  return new URLSearchParams({
    page: state.page, limit: 50, q: state.query, category: state.category, state: state.filterState,
  });
}

function select(ids, checked) {
  const next = new Set(state.selectedIds);
  ids.forEach(id => checked ? next.add(id) : next.delete(id));
  if (next.size > 1000) showToast("一次最多选择 1000 张，请缩小筛选范围", true);
  else state.selectedIds = next;
  renderSelectionState();
}

async function selectMatches() {
  const params = galleryParams();
  params.set("view", "selection");
  setBusy(true);
  try {
    const { ids } = await request(`/api/admin/gallery?${params}`);
    if (ids.length > 1000) return showToast("筛选结果超过 1000 张，请缩小范围", true);
    resetSelection();
    select(ids, true);
    if (!ids.length) showToast("没有可自动选择的图片");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    setBusy(false);
  }
}

function setBusy(value) {
  busy = value;
  for (const el of [elements.list, document.querySelector(".filters"), document.querySelector(".bulk-bar")]) {
    el.inert = value;
  }
  renderSelectionState();
}

async function scanDuplicates() {
  setBusy(true);
  let after = "";
  let checked = 0;
  let missing = 0;
  elements.selectionNote.textContent = "正在检查原图…";
  try {
    do {
      const result = await request("/api/admin/duplicates", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "scan", after }),
      });
      checked += result.checked;
      missing += result.missing;
      after = result.next;
      elements.selectionNote.textContent = `已检查 ${checked} 张原图…`;
    } while (after);
    elements.selectionNote.textContent = (missing ? `${missing} 张原图无法读取，已跳过。` : "")
      + "按全库原图内容分组。自动选择会排除每组建议保留的图片，以及有留言、置顶或精选的副本。";
  } catch (error) {
    elements.selectionNote.textContent = "扫描未完成，仅显示已核对的重复项。请重新选择查找重复图片。";
    showToast(error.message, true);
  } finally {
    setBusy(false);
  }
}

export function bindGallery() {
  elements.selectionNote.textContent = hint;
  editor.bind();
  categories.bind();
  elements.previousPage.addEventListener("click", () => { state.page -= 1; void loadGallery(); });
  elements.nextPage.addEventListener("click", () => { state.page += 1; void loadGallery(); });
  let filterTimer;
  elements.query.addEventListener("input", (event) => {
    state.query = event.target.value;
    resetSelection();
    elements.list.inert = document.querySelector(".bulk-bar").inert = true;
    state.page = 1;
    clearTimeout(filterTimer);
    filterTimer = setTimeout(loadGallery, 180);
  });
  elements.category.addEventListener("change", (event) => {
    state.category = event.target.value;
    resetSelection();
    state.page = 1;
    void loadGallery();
  });
  elements.filterState.addEventListener("change", async (event) => {
    clearTimeout(filterTimer);
    state.filterState = event.target.value;
    resetSelection();
    state.page = 1;
    if (state.filterState === "duplicates") await scanDuplicates();
    else elements.selectionNote.textContent = hint;
    void loadGallery();
  });
  elements.selectMatches.addEventListener("click", selectMatches);
  elements.selectVisible.addEventListener("change", () => {
    anchor = null;
    select(state.images.map(image => image.id), elements.selectVisible.checked);
  });
  elements.bulkCategory.addEventListener("change", () => renderSelectionState());
  elements.bulkMove.addEventListener("click", () => runBulkAction("move"));
  elements.bulkButtons.forEach((button) => {
    button.addEventListener("click", () => runBulkAction(button.dataset.bulkAction));
  });
  elements.clearSelection.addEventListener("click", resetSelection);
}

export async function loadGallery() {
  const requestId = ++galleryRequest;
  elements.list.setAttribute("aria-busy", "true");
  elements.list.inert = true;
  document.querySelector(".bulk-bar").inert = true;
  try {
    const params = galleryParams();
    const data = await request(`/api/admin/gallery?${params}`);
    if (requestId !== galleryRequest) return;
    state.pagination = data.pagination;
    state.page = data.pagination.page;
    state.totals = data.totals;
    state.heroImage = data.heroImage;
    state.categories = data.categories || [];
    state.images = data.images || [];
    state.heroImageId = data.settings?.heroImageId || "";
    state.heroMode = ["manual", "featured", "all"].includes(data.settings?.heroMode)
      ? data.settings.heroMode
      : "manual";
    state.recentLimit = [30, 50, 100].includes(Number(data.settings?.recentLimit))
      ? Number(data.settings.recentLimit)
      : 30;
    state.unreadCommentCount = Number(data.stats?.unreadCommentCount || 0);
    state.activeFriendCount = Number(data.stats?.activeFriendCount || 0);
    anchor = null;
    state.uploadLimits = data.uploadLimits;
    elements.adminEmail.textContent = data.admin || "";
    populateCategories(data.uncategorizedCount);
    renderAdminSignals();
    render();
    if (elements.categoryDialog.open) categories.startCategoryDraft();
  } catch (error) {
    if (requestId !== galleryRequest) return;
    showToast(error.message, true);
    state.images = [];
    elements.list.replaceChildren();
    resetSelection();
    elements.summary.textContent = "后台数据读取失败";
  } finally {
    if (requestId === galleryRequest) {
      elements.list.setAttribute("aria-busy", "false");
      elements.list.inert = document.querySelector(".bulk-bar").inert = busy;
    }
  }
}

function populateCategories(uncategorizedCount = 0) {
  const selects = [
    elements.category,
    elements.uploadForm.elements.category,
    elements.editForm.elements.category,
    elements.moveForm.elements.fromCategory,
    elements.moveForm.elements.toCategory,
    elements.bulkCategory,
  ];
  selects.forEach((select, index) => {
    const current = select.value;
    if (index === 0) select.replaceChildren(new Option("全部分类", ""));
    else if (select === elements.bulkCategory) select.replaceChildren(new Option("选择目标分组", ""));
    else select.replaceChildren();
    state.categories.forEach((category) => {
      const label = category.visible ? category.name : `${category.name}（已隐藏）`;
      select.add(new Option(label, category.id));
    });
    if (select === elements.category && (uncategorizedCount || state.category === "uncategorized")) {
      select.add(new Option(`未分组（${uncategorizedCount}）`, "uncategorized"));
    }
    select.value = current;
  });

  if (state.category && state.category !== "uncategorized" && !state.categories.some((category) => category.id === state.category)) {
    state.category = "";
    elements.category.value = "";
  }
}

function filteredImages() {
  return state.images;
}

function render() {
  const images = filteredImages();
  elements.list.replaceChildren();
  images.forEach((image) => elements.list.append(createRow(image)));
  elements.empty.hidden = images.length !== 0;
  elements.list.hidden = images.length === 0;
  elements.summary.textContent = `${state.totals.total || 0} 张图片 · ${state.totals.pinned || 0} 张置顶 · ${state.totals.featured || 0} 张精选`;
  elements.pageStatus.textContent = `第 ${state.page} / ${state.pagination?.pageCount || 1} 页 · ${state.pagination?.total || 0} 张`;
  elements.previousPage.disabled = state.page <= 1;
  elements.nextPage.disabled = !state.pagination?.hasMore;
  renderSelectionState(images);
}

function createRow(image) {
  const row = document.createElement("article");
  row.className = "image-row";
  row.classList.toggle("is-selected", state.selectedIds.has(image.id));
  row.classList.toggle("is-hero", state.heroMode === "manual" && state.heroImageId === image.id);

  const selection = document.createElement("label");
  selection.className = "row-select";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = state.selectedIds.has(image.id);
  checkbox.setAttribute("aria-label", `选择：${image.title || image.categoryName}`);
  const toggle = (checked, range) => {
    const ids = state.images.map(item => item.id);
    const from = ids.indexOf(anchor);
    const to = ids.indexOf(image.id);
    select(range && from >= 0 ? ids.slice(Math.min(from, to), Math.max(from, to) + 1) : [image.id], checked);
    anchor = image.id;
  };
  checkbox.addEventListener("click", event => toggle(checkbox.checked, event.shiftKey));
  row.addEventListener("click", event => {
    if (!event.target.closest("button, label") && !window.getSelection()?.toString()) {
      toggle(!checkbox.checked, event.shiftKey);
    }
  });
  selection.append(checkbox);

  const picture = document.createElement("img");
  picture.alt = image.title || image.categoryName;
  picture.loading = "lazy";
  picture.decoding = "async";
  if (["queued", "processing"].includes(image.processing)) picture.alt = "正在生成缩略图";
  else picture.src = image.thumbnailUrl || image.url;

  const main = document.createElement("div");
  main.className = "row-main";
  const title = document.createElement("strong");
  title.textContent = image.title || "未命名瞬间";
  const time = document.createElement("span");
  time.textContent = formatDisplayTime(image.time);
  main.append(title, time);
  if (image.comment) {
    const comment = document.createElement("p");
    comment.textContent = image.comment;
    main.append(comment);
  }
  const badges = document.createElement("div");
  badges.className = "badges";
  if (image.processing) badges.append(makeBadge(({ queued: "等待转码", processing: "转码中", failed: "转码失败" })[image.processing]));
  if (image.pinnedEnabled) badges.append(makeBadge(image.pinned ? "置顶" : "置顶已到期"));
  if (image.featuredEnabled) badges.append(makeBadge(image.featured ? "精选" : "精选已到期"));
  if (state.heroMode === "manual" && state.heroImageId === image.id) {
    badges.append(makeBadge("固定标题图"));
  }
  if (image.duplicate) {
    const { group, number, copies, comments } = image.duplicate;
    badges.append(makeBadge(`组 ${group} · ${number}/${copies}`));
    if (number === 1) badges.append(makeBadge("建议保留"));
    if (comments) badges.append(makeBadge(`${comments} 条留言`));
  }
  (image.tags || []).forEach((tag) => badges.append(makeBadge(`# ${tag}`)));
  main.append(badges);

  const meta = document.createElement("div");
  meta.className = "row-meta";
  const category = document.createElement("span");
  category.textContent = image.categoryName;
  const size = document.createElement("span");
  size.textContent = formatBytes(image.size);
  meta.append(category, size);

  const edit = document.createElement("button");
  edit.type = "button";
  edit.textContent = "编辑";
  edit.addEventListener("click", () => editor.openEdit(image));

  const hero = document.createElement("button");
  hero.type = "button";
  const isHero = state.heroMode === "manual" && state.heroImageId === image.id;
  hero.textContent = isHero ? "取消固定标题图" : "设为固定标题图";
  hero.className = isHero ? "quiet" : "";
  hero.addEventListener("click", () => setHeroImage(image, hero));

  const actions = document.createElement("div");
  actions.className = "row-actions";
  actions.append(hero, edit);
  row.append(selection, picture, main, meta, actions);
  return row;
}

async function setHeroImage(image, button) {
  const removing = state.heroMode === "manual" && state.heroImageId === image.id;
  const description = removing
    ? "取消当前网页顶部标题图"
    : `把这张照片设为网页顶部标题图`;
  if (!confirm(`${description}吗？`)) return;

  button.disabled = true;
  try {
    await request("/api/admin/site-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        heroImageId: removing ? "" : image.id,
        heroMode: "manual",
        recentLimit: state.recentLimit,
      }),
    });
    await loadGallery();
    showToast(removing ? "已取消网页标题图" : "网页标题图已更新");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
  }
}

function renderSelectionState(visibleImages = filteredImages()) {
  const selectedCount = state.selectedIds.size;
  const visibleIds = visibleImages.map((image) => image.id);
  const visibleSelected = visibleIds.filter((id) => state.selectedIds.has(id)).length;
  Array.from(elements.list.children).forEach((row, index) => {
    const selected = state.selectedIds.has(visibleIds[index]);
    row.classList.toggle("is-selected", selected);
    row.querySelector("input").checked = selected;
  });
  elements.selectMatches.textContent = state.filterState === "duplicates" ? "选择可清理副本" : "全选筛选结果";
  elements.selectMatches.disabled = !visibleIds.length;
  const elsewhere = selectedCount - visibleSelected;
  elements.selectedCount.textContent = `已选 ${selectedCount} 张` + (elsewhere ? `（其他页 ${elsewhere} 张）` : "");
  elements.selectVisible.checked = visibleIds.length > 0 && visibleSelected === visibleIds.length;
  elements.selectVisible.indeterminate = visibleSelected > 0 && visibleSelected < visibleIds.length;
  elements.selectVisible.disabled = visibleIds.length === 0;
  elements.bulkMove.disabled = selectedCount === 0 || !elements.bulkCategory.value;
  elements.clearSelection.disabled = selectedCount === 0;
  elements.bulkButtons.forEach((button) => { button.disabled = selectedCount === 0; });
}

const BULK_LABELS = Object.freeze({
  move: "移动分组",
  "feature-on": "设为精选",
  "feature-off": "取消精选",
  "pin-on": "置顶",
  "pin-off": "取消置顶",
});

async function runBulkAction(action) {
  const ids = [...state.selectedIds];
  if (!ids.length) return;
  const category = elements.bulkCategory.value;
  if (action === "move" && !category) {
    showToast("请先选择目标分组", true);
    return;
  }

  const categoryName = state.categories.find((item) => item.id === category)?.name || category;
  if (busy) return;
  if (action === "delete") return deleteSelected(ids);
  const description = action === "move"
    ? `把选中的 ${ids.length} 张图片移动到“${categoryName}”`
    : `对选中的 ${ids.length} 张图片执行“${BULK_LABELS[action]}”`;
  if (!confirm(`${description}吗？`)) return;

  setBusy(true);
  try {
    const result = await request("/api/admin/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ids,
        action,
        ...(action === "move" ? { category } : {}),
        ...(["feature-on", "pin-on"].includes(action)
          ? { until: editor.fromLocalInput(elements.bulkUntil.value) }
          : {}),
      }),
    });
    state.selectedIds.clear();
    await loadGallery();
    const skipped = ids.length - result.changed;
    showToast(skipped > 0
      ? `已更新 ${result.changed} 张图片，另有 ${skipped} 张未更新`
      : `批量操作完成，共更新 ${result.changed} 张图片`, skipped > 0);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    setBusy(false);
  }
}

async function deleteSelected(ids) {
  const duplicates = state.filterState === "duplicates";
  const warning = duplicates ? "每组至少会保留一张。" : "";
  if (!confirm(`确定永久删除所选的 ${ids.length} 张图片（含其他页）、文件及关联留言吗？${warning}此操作无法撤销。`)) return;
  setBusy(true);
  const note = elements.selectionNote.textContent;
  let failed = 0;
  let reason;
  try {
    for (const [index, id] of ids.entries()) {
      elements.selectionNote.textContent = `正在删除 ${index + 1} / ${ids.length}`;
      try {
        await request(`/api/admin/gallery/${encodeURIComponent(id)}${duplicates ? "?duplicate=1" : ""}`, { method: "DELETE" });
        state.selectedIds.delete(id);
      } catch (error) {
        reason = error.message;
        failed++;
      }
    }
    if (duplicates) state.selectedIds.clear();
    await loadGallery();
    showToast(`已删除 ${ids.length - failed} 张` + (failed ? `，${failed} 张未删除。${reason}` : ""), failed > 0);
  } finally {
    elements.selectionNote.textContent = note;
    setBusy(false);
  }
}
