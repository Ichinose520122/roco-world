import { request } from "../../shared/api.js";
import { state, elements, showToast } from "./context.js";

export function createEditor(loadGallery) {
  const UPLOAD_CONCURRENCY = 1;
  let uploadJobs = [];

  function bind() {
    elements.openUpload.addEventListener("click", () => elements.uploadDialog.showModal());
    setupScheduleControls(elements.uploadForm);
    setupScheduleControls(elements.editForm);
    elements.uploadForm.elements.file.addEventListener("change", (event) => {
      const files = [...event.target.files];
      uploadJobs = files.map((file) => ({ file, id: crypto.randomUUID(), uploaded: false }));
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

    const submit = event.submitter;
    const fileInput = elements.uploadForm.elements.file;
    const jobs = uploadJobs.filter((job) => !job.uploaded);

    if (!jobs.length) {
      showToast("请选择至少一张图片", true);
      return;
    }

    submit.disabled = true;
    fileInput.disabled = true;

    const originalText = submit.textContent;
    let uploaded = 0;
    let completed = 0;
    const failures = [];
    let snapshotWarning = "";
    const fallbackTime = fromLocalInput(
      elements.uploadForm.elements.time.value,
    );

    try {
      /*
       * 获取所有图片共用的字段。
       * file 和 time 会在循环中为每张图片单独设置。
       */
      const baseForm = new FormData(elements.uploadForm);

      baseForm.delete("file");
      baseForm.delete("time");

      normalizeFormDates(baseForm);

      baseForm.set(
        "pinnedEnabled",
        String(elements.uploadForm.elements.pinnedEnabled.checked),
      );

      baseForm.set(
        "featuredEnabled",
        String(elements.uploadForm.elements.featuredEnabled.checked),
      );

      submit.textContent = `正在并发上传 0/${jobs.length}`;
      const uploadOne = async (job) => {
        const { file } = job;
        const screenshotTime =
          parseScreenshotTimeFromFilename(file.name)
          || fallbackTime;

        if (!screenshotTime) {
          failures.push({
            name: file.name,
            message: "无法从文件名读取时间，且未填写备用截图时间",
          });
          completed += 1;
          submit.textContent = `正在并发上传 ${completed}/${jobs.length}`;
          return;
        }

        const form = new FormData();

        for (const [name, value] of baseForm.entries()) {
          form.append(name, value);
        }

        form.set("file", file, file.name);
        form.set("time", screenshotTime);
        form.set("uploadId", job.id);
        form.set("refreshSnapshot", "false");
        form.set("minimalResponse", "true");

        try {
          for (let attempt = 0; ; attempt += 1) {
            try {
              await request("/api/admin/upload", { method: "POST", body: form });
              break;
            } catch (error) {
              if (error.status !== 503 || attempt >= 4) throw error;
              await new Promise(resolve => setTimeout(resolve, 2000));
            }
          }

          job.uploaded = true;
          uploaded += 1;
        } catch (error) {
          failures.push({
            name: file.name,
            message: error.message,
          });
        } finally {
          completed += 1;
          submit.textContent = `正在并发上传 ${completed}/${jobs.length}`;
        }
      };

      await runWithConcurrency(jobs, UPLOAD_CONCURRENCY, uploadOne);

      if (uploaded > 0) {
        submit.textContent = "正在刷新图库索引";
        try {
          await request("/api/admin/snapshot", { method: "POST" });
        } catch (error) {
          console.error(error);
          snapshotWarning = "。图库索引刷新失败，导出时会重新生成";
        }
      }

      if (!failures.length) {
        elements.uploadDialog.close();
        elements.uploadForm.reset();
        uploadJobs = [];
        setupFormAfterReset(elements.uploadForm);
        setDefaultUploadTime();
      }

      await loadGallery();

      if (!failures.length) {
        showToast(
          `已上传 ${uploaded} 张图片${snapshotWarning}`,
          Boolean(snapshotWarning),
        );

        return;
      }

      const failureDetails = failures
        .slice(0, 3)
        .map((failure) => `${failure.name}：${failure.message}`)
        .join("；");

      const remaining =
        failures.length > 3
          ? `；另有 ${failures.length - 3} 张失败`
          : "";

      showToast(
        `成功 ${uploaded} 张，失败 ${failures.length} 张。${failureDetails}${remaining}${snapshotWarning}`,
        true,
      );
    } catch (error) {
      showToast(error.message, true);
    } finally {
      submit.disabled = false;
      fileInput.disabled = false;
      submit.textContent = originalText;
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

  async function runWithConcurrency(items, concurrency, worker) {
    let nextIndex = 0;
    const limit = Math.max(1, Math.min(concurrency, items.length));
    const runners = Array.from({ length: limit }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        await worker(items[index], index);
      }
    });
    await Promise.all(runners);
  }

  async function deleteCurrent() {
    const id = elements.editForm.elements.id.value;
    if (!confirm("确定删除这张图片吗？VPS 中的图片文件也会被删除，此操作无法撤销。")) return;
    elements.deleteButton.disabled = true;
    try {
      await request(`/api/admin/gallery/${encodeURIComponent(id)}`, { method: "DELETE" });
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
