import { request } from "../../shared/api.js";
import { state, elements, showToast } from "./context.js";

import { uploadBatch } from "./upload-queue.js";
import { showUploadProgress } from "./upload-progress.js";
import { bindProcessing } from "./processing.js";

function uploadId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function createEditor(loadGallery) {
  let uploading = false;
  let report;
  let refreshQueue;
  let uploadJobs = [];

  function bind() {
    refreshQueue = bindProcessing(loadGallery, (stages, started) => report?.sync(stages, started));
    elements.openUpload.addEventListener("click", () => elements.uploadDialog.showModal());
    setupScheduleControls(elements.uploadForm);
    setupScheduleControls(elements.editForm);
    elements.uploadForm.elements.file.addEventListener("change", (event) => {
      report = null;
      document.querySelector("#upload-progress").hidden = true;
      const submit = elements.uploadForm.querySelector('[type="submit"]');
      submit.disabled = false;
      submit.textContent = "上传并保存";
      const files = [...event.target.files];
      uploadJobs = files.map(file => ({ file, id: uploadId() }));
      if (!files.length) return;

      const parsedTime = parseScreenshotTimeFromFilename(files[0].name);

      if (!parsedTime) {
        showToast(
          `无法从“${files[0].name}”读取时间，将使用手动填写的截图时间`,
          true,
        );
        return;
      }

      elements.uploadForm.elements.time.value = parsedTime.replace(" ", "T");

      if (files.length === 1) {
        showToast(`已读取截图时间：${parsedTime}`);
      } else {
        showToast(`已选择 ${files.length} 张图片，每张图片将分别读取文件名时间`);
      }
    });
    elements.uploadForm.addEventListener("submit", submitUpload);
    elements.editForm.addEventListener("submit", submitEdit);
    elements.deleteButton.addEventListener("click", deleteCurrent);
    setDefaultUploadTime();
  }

  function setupScheduleControls(form) {
    ["pinned", "featured"].forEach((name) => {
      const enabled = form.elements[`${name}Enabled`];
      const until = form.elements[`${name}Until`];
      const sync = () => {
        until.disabled = !enabled.checked;
        if (!enabled.checked) until.value = "";
      };
      enabled.addEventListener("change", sync);
      sync();
    });
  }

  function parseScreenshotTimeFromFilename(filename) {
    const match = String(filename).match(
      /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})(?:[_.-]|$)/,
    );

    if (!match) return null;

    const [, year, month, day, hour, minute, second] = match;

    const date = new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    );

    if (
      date.getFullYear() !== Number(year)
      || date.getMonth() !== Number(month) - 1
      || date.getDate() !== Number(day)
      || date.getHours() !== Number(hour)
      || date.getMinutes() !== Number(minute)
      || date.getSeconds() !== Number(second)
    ) {
      return null;
    }

    return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
  }

  async function submitUpload(event) {
    event.preventDefault();

    if (uploading) return;
    const jobs = uploadJobs.filter(job => !job.stage || job.stage === "failed");
    if (!jobs.length) return showToast("请选择至少一张图片", true);
    const form = elements.uploadForm;
    const submit = form.querySelector('[type="submit"]');
    const base = new FormData(form);
    base.delete("file");
    base.delete("time");
    normalizeFormDates(base);
    for (const name of ["pinnedEnabled", "featuredEnabled"]) base.set(name, String(form.elements[name].checked));
    const fallbackTime = fromLocalInput(form.elements.time.value);
    const controls = Array.from(form.querySelectorAll("input, select, textarea")).filter(el => !el.disabled);
    const limits = state.uploadLimits;
    if (!limits) return showToast("请刷新页面后再上传", true);
    uploading = true;
    submit.disabled = true;
    controls.forEach(el => { el.disabled = true; });
    report = showUploadProgress(jobs, limits);
    let warning = "";
    try {
      await uploadBatch(jobs, limits, ({ file, id }) => {
        const data = new FormData();
        for (const [key, value] of base) data.append(key, value);
        data.set("file", file, file.name);
        data.set("time", parseScreenshotTimeFromFilename(file.name) || fallbackTime);
        data.set("uploadId", id);
        data.set("background", "true");
        data.set("refreshSnapshot", "false");
        data.set("minimalResponse", "true");
        return data;
      }, (job, stage, ...details) => {
        report.update(job, stage, ...details);
        if (stage === "accepted" && !report.polling) {
          report.polling = true;
          void refreshQueue();
        }
      });
      if (jobs.some(job => job.acceptedAt || job.stage === "done")) {
        report.refreshing();
        try {
          await request("/api/admin/snapshot", { method: "POST" });
        } catch {
          warning = "索引刷新失败，导出时会重新生成";
        }
        await loadGallery();
        void refreshQueue();
      }
    } catch (error) {
      warning = error.message;
    } finally {
      const failed = report.counts.failed;
      const summary = report.finish(warning);
      controls.forEach(el => { el.disabled = false; });
      uploading = false;
      submit.disabled = !failed;
      submit.textContent = failed ? `仅重试失败的 ${failed} 张` : "请选择新图片";
      uploadJobs = jobs.filter(job => job.stage === "failed");
      if (!failed) {
        form.reset();
        setupFormAfterReset(form);
        setDefaultUploadTime();
      }
      showToast(summary, Boolean(warning || failed));
    }
  }

  function openEdit(image) {
    const form = elements.editForm.elements;
    state.editOriginal = {
      id: image.id,
      category: image.category,
      time: toLocalInput(image.time),
      title: image.title || "",
      comment: image.comment || "",
      tags: (image.tags || []).join(", "),
      pinnedEnabled: Boolean(image.pinnedEnabled),
      pinnedUntil: toLocalInput(image.pinnedUntil),
      featuredEnabled: Boolean(image.featuredEnabled),
      featuredUntil: toLocalInput(image.featuredUntil),
    };
    form.id.value = image.id;
    form.category.value = state.editOriginal.category;
    form.time.value = state.editOriginal.time;
    form.title.value = state.editOriginal.title;
    form.comment.value = state.editOriginal.comment;
    form.tags.value = state.editOriginal.tags;
    form.pinnedEnabled.checked = state.editOriginal.pinnedEnabled;
    form.pinnedUntil.value = state.editOriginal.pinnedUntil;
    form.featuredEnabled.checked = state.editOriginal.featuredEnabled;
    form.featuredUntil.value = state.editOriginal.featuredUntil;
    form.pinnedUntil.disabled = !form.pinnedEnabled.checked;
    form.featuredUntil.disabled = !form.featuredEnabled.checked;
    elements.editDialog.showModal();
  }

  async function submitEdit(event) {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    const form = elements.editForm.elements;
    const next = {
      id: form.id.value,
      category: form.category.value,
      time: form.time.value,
      title: form.title.value,
      comment: form.comment.value,
      tags: form.tags.value,
      pinnedEnabled: form.pinnedEnabled.checked,
      pinnedUntil: form.pinnedUntil.value,
      featuredEnabled: form.featuredEnabled.checked,
      featuredUntil: form.featuredUntil.value,
    };

    if (state.editOriginal && JSON.stringify(next) === JSON.stringify(state.editOriginal)) {
      elements.editDialog.close();
      submit.disabled = false;
      showToast("没有检测到需要保存的修改");
      return;
    }

    try {
      await request(`/api/admin/gallery/${encodeURIComponent(form.id.value)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: next.category,
          time: fromLocalInput(next.time),
          title: next.title,
          comment: next.comment,
          tags: next.tags,
          pinnedEnabled: next.pinnedEnabled,
          pinnedUntil: fromLocalInput(next.pinnedUntil),
          featuredEnabled: next.featuredEnabled,
          featuredUntil: fromLocalInput(next.featuredUntil),
        }),
      });
      elements.editDialog.close();
      state.editOriginal = null;
      await loadGallery();
      showToast("修改已同步到图库索引");
    } catch (error) {
      showToast(error.message, true);
    } finally {
      submit.disabled = false;
    }
  }

  async function deleteCurrent() {
    const id = elements.editForm.elements.id.value;
    if (!confirm("确定删除这张图片吗？VPS 中的图片文件也会被删除，此操作无法撤销。")) return;
    elements.deleteButton.disabled = true;
    try {
      await request(`/api/admin/gallery/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.selectedIds.delete(id);
      elements.editDialog.close();
      await loadGallery();
      showToast("图片已从 VPS 存储和图库索引删除");
    } catch (error) {
      showToast(error.message, true);
    } finally {
      elements.deleteButton.disabled = false;
    }
  }

  function normalizeFormDates(form) {
    ["time", "pinnedUntil", "featuredUntil"].forEach((name) => {
      if (form.has(name)) form.set(name, fromLocalInput(form.get(name)));
    });
  }

  function setupFormAfterReset(form) {
    ["pinned", "featured"].forEach((name) => {
      form.elements[`${name}Until`].disabled = true;
    });
  }

  function setDefaultUploadTime() {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    elements.uploadForm.elements.time.value = now.toISOString().slice(0, 19);
  }

  function fromLocalInput(value) {
    if (!value) return "";
    const text = String(value).replace("T", " ").slice(0, 19);
    return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(text) ? `${text}:00` : text;
  }

  function toLocalInput(value) {
    return value ? String(value).replace(" ", "T").slice(0, 19) : "";
  }

  return { bind, openEdit, fromLocalInput };
}
