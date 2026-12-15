import { request } from "../../shared/api.js";
import { createIconCrop } from "./icon-crop.js";
import { state, elements, formatDisplayTime, showToast } from "./context.js";

export function bindSiteSettings(loadGallery) {
  const crop = createIconCrop(elements.iconPreview);
  elements.openSiteSettings.addEventListener("click", openSiteSettings);
  elements.siteSettingsForm.addEventListener("submit", submitSiteSettings);
  document.querySelector("#pick-icon").addEventListener("click", () => elements.iconFile.click());
  elements.iconFile.addEventListener("change", previewIcon);
  document.querySelector("#reset-icon").addEventListener("click", () => {
    resetIconDraft(true);
    elements.iconStatus.textContent = "保存后将恢复默认头像。";
  });
  elements.siteSettingsDialog.addEventListener("close", () => {
    crop.clear();
    elements.iconFile.value = "";
    elements.iconPreview.removeAttribute("src");
    iconDraft = null;
  });

  let iconDraft = null;

  function resetIconDraft(reset = false) {
    crop.clear();
    iconDraft = reset ? "reset" : null;
    elements.iconFile.value = "";
    elements.iconPreview.src = reset ? "/apple-touch-icon.png?default=1"
      : document.querySelector('link[rel="apple-touch-icon"]').href;
    elements.iconStatus.textContent = "";
    elements.iconStatus.classList.remove("is-error");
  }

  function previewIcon() {
    const file = elements.iconFile.files[0];
    if (!file) return;
    resetIconDraft();
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
      elements.iconStatus.classList.add("is-error");
      elements.iconStatus.textContent = "请选择 5 MB 以内的 PNG、JPEG 或 WebP 图片。";
      return;
    }
    iconDraft = file;
    const reader = new FileReader();
    reader.onload = async () => {
      if (iconDraft !== file) return;
      const image = new Image();
      image.src = reader.result;
      try {
        await image.decode();
        if (iconDraft !== file) return;
        if (image.naturalWidth * image.naturalHeight > 24_000_000) throw new Error();
        crop.open(image);
        elements.iconStatus.textContent = "保存后将同步更新主站和后台图标。";
      } catch {
        if (iconDraft !== file) return;
        resetIconDraft();
        elements.iconStatus.classList.add("is-error");
        elements.iconStatus.textContent = "无法读取图片，请检查格式和尺寸（最多 2400 万像素）。";
      }
    };
    reader.onerror = () => {
      if (iconDraft !== file) return;
      resetIconDraft();
      elements.iconStatus.textContent = "读取图片失败，请重新选择。";
    };
    reader.readAsDataURL(file);
  }

  function openSiteSettings() {
    resetIconDraft();
    const form = elements.siteSettingsForm.elements;
    form.heroMode.value = state.heroMode;
    form.recentLimit.value = String(state.recentLimit);
    const hero = state.images.find((image) => image.id === state.heroImageId) || state.heroImage;
    elements.manualHeroNote.textContent = hero
      ? `当前固定照片：${hero.title || hero.categoryName || "未命名照片"}${hero.time ? ` · ${formatDisplayTime(hero.time)}` : ""}`
      : "尚未指定固定标题照片，可以在图片列表中点击“设为固定标题图”。";
    elements.siteSettingsDialog.showModal();
  }

  async function submitSiteSettings(event) {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    try {
      const body = new FormData(elements.siteSettingsForm);
      if (iconDraft === "reset") body.set("resetIcon", "true");
      else if (iconDraft) {
        if (!crop.region()) throw new Error("正在载入图标，请稍后再保存。");
        body.set("icon", iconDraft);
        body.set("crop", JSON.stringify(crop.region()));
      }
      const data = await request("/api/admin/site-settings", { method: "POST", body });
      const version = data.settings.iconVersion;
      if (version !== undefined) {
        for (const link of document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')) {
          const url = new URL(link.href);
          url.searchParams.set("v", version || "ringo-20261212");
          link.href = url.href;
        }
      }
      elements.siteSettingsDialog.close();
      await loadGallery();
      showToast("网站设置已保存");
    } catch (error) {
      elements.iconStatus.classList.add("is-error");
      elements.iconStatus.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  }
}
