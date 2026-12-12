import { request } from "../../shared/api.js";
import { state, elements, showToast } from "./context.js";

export function createCategories(loadGallery) {
  function startCategoryDraft() {
    state.categoryDrafts = state.categories.map((category) => ({ ...category }));
    renderCategoryManager();
  }

  function categoryDraftChanged() {
    if (state.categoryDrafts.length !== state.categories.length) return true;
    return state.categoryDrafts.some((draft, index) => {
      const original = state.categories[index];
      return !original
        || draft.id !== original.id
        || draft.name.trim() !== original.name
        || draft.visible !== original.visible;
    });
  }

  function syncCategoryApplyState() {
    elements.applyCategorySettings.disabled = !categoryDraftChanged();
  }

  function renderCategoryManager() {
    elements.categoryManagerList.replaceChildren();
    state.categoryDrafts.forEach((category, index) => {
      const row = document.createElement("article");
      row.className = "category-manager-row";

      const name = document.createElement("input");
      name.type = "text";
      name.maxLength = 60;
      name.value = category.name;
      name.setAttribute("aria-label", `${category.name}的分组名称`);
      name.addEventListener("input", () => {
        category.name = name.value;
        syncCategoryApplyState();
      });

      const visibleLabel = document.createElement("label");
      visibleLabel.className = "category-visible";
      const visible = document.createElement("input");
      visible.type = "checkbox";
      visible.checked = category.visible;
      visible.addEventListener("change", () => {
        category.visible = visible.checked;
        syncCategoryApplyState();
      });
      visibleLabel.append(visible, document.createTextNode("公开显示"));

      const count = document.createElement("span");
      count.className = "category-count";
      count.textContent = `${category.imageCount || 0} 张`;

      const up = document.createElement("button");
      up.type = "button";
      up.textContent = "↑";
      up.title = "向上移动";
      up.disabled = index === 0;
      up.addEventListener("click", () => reorderCategory(index, index - 1));

      const down = document.createElement("button");
      down.type = "button";
      down.textContent = "↓";
      down.title = "向下移动";
      down.disabled = index === state.categoryDrafts.length - 1;
      down.addEventListener("click", () => reorderCategory(index, index + 1));

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "删除";
      remove.disabled = Number(category.imageCount || 0) > 0;
      remove.title = remove.disabled ? "请先迁移这个分组中的图片" : "删除空分组";
      remove.addEventListener("click", () => deleteCategory(category, remove));

      row.append(name, visibleLabel, count, up, down, remove);
      elements.categoryManagerList.append(row);
    });
    syncCategoryApplyState();
  }

  async function createCategory(event) {
    event.preventDefault();
    if (categoryDraftChanged()) {
      showToast("请先确定应用或取消当前分组修改", true);
      return;
    }
    const submit = event.submitter;
    const name = elements.categoryCreateForm.elements.name.value.trim();
    if (!name) return;
    submit.disabled = true;
    try {
      await request("/api/admin/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      elements.categoryCreateForm.reset();
      await loadGallery();
      showToast(`已新增分组“${name}”`);
    } catch (error) {
      showToast(error.message, true);
    } finally {
      submit.disabled = false;
    }
  }

  async function applyCategorySettings() {
    if (!categoryDraftChanged()) return;
    const categories = state.categoryDrafts.map((category) => ({
      id: category.id,
      name: category.name.trim(),
      visible: category.visible,
    }));
    if (categories.some((category) => !category.name)) {
      showToast("分组名称不能为空", true);
      return;
    }
    elements.applyCategorySettings.disabled = true;
    try {
      await request("/api/admin/category-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categories }),
      });
      await loadGallery();
      elements.categoryDialog.close();
      showToast("分组名称、显示状态和顺序已一次性应用");
    } catch (error) {
      showToast(error.message, true);
    } finally {
      syncCategoryApplyState();
    }
  }

  function reorderCategory(fromIndex, toIndex) {
    if (toIndex < 0 || toIndex >= state.categoryDrafts.length) return;
    const [moved] = state.categoryDrafts.splice(fromIndex, 1);
    state.categoryDrafts.splice(toIndex, 0, moved);
    renderCategoryManager();
  }

  async function deleteCategory(category, button) {
    if (categoryDraftChanged()) {
      showToast("请先确定应用或取消当前分组修改", true);
      return;
    }
    if (!confirm(`确定删除空分组“${category.name}”吗？`)) return;
    button.disabled = true;
    try {
      await request(`/api/admin/categories/${encodeURIComponent(category.id)}`, {
        method: "DELETE",
      });
      await loadGallery();
      showToast(`已删除分组“${category.name}”`);
    } catch (error) {
      showToast(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  function syncMoveTargets() {
    const from = elements.moveForm.elements.fromCategory.value;
    const target = elements.moveForm.elements.toCategory;
    [...target.options].forEach((option) => {
      option.disabled = option.value === from;
    });
    if (!target.value || target.value === from) {
      target.value = [...target.options].find((option) => !option.disabled)?.value || "";
    }
  }

  async function moveCategory(event) {
    event.preventDefault();
    const submit = event.submitter;
    const fromCategory = elements.moveForm.elements.fromCategory.value;
    const toCategory = elements.moveForm.elements.toCategory.value;
    const fromName = state.categories.find((item) => item.id === fromCategory)?.name || fromCategory;
    const toName = state.categories.find((item) => item.id === toCategory)?.name || toCategory;
    const count = state.images.filter((image) => image.category === fromCategory).length;

    if (!count) {
      showToast("来源组中没有图片", true);
      return;
    }
    if (!confirm(`确定把“${fromName}”中的 ${count} 张图片全部移到“${toName}”吗？`)) return;

    submit.disabled = true;
    try {
      const result = await request("/api/admin/move-category", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromCategory, toCategory }),
      });
      elements.moveDialog.close();
      await loadGallery();
      showToast(`已迁移 ${result.moved} 张图片到“${toName}”`);
    } catch (error) {
      showToast(error.message, true);
    } finally {
      submit.disabled = false;
    }
  }

  function bind() {
    elements.openCategories.addEventListener("click", () => {
      startCategoryDraft();
      elements.categoryDialog.showModal();
    });
    elements.openMove.addEventListener("click", () => {
      syncMoveTargets();
      elements.moveDialog.showModal();
    });
    elements.moveForm.elements.fromCategory.addEventListener("change", syncMoveTargets);
    elements.moveForm.addEventListener("submit", moveCategory);
    elements.categoryCreateForm.addEventListener("submit", createCategory);
    elements.applyCategorySettings.addEventListener("click", applyCategorySettings);
  }

  return { bind, startCategoryDraft };
}
