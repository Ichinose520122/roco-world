import { request } from "../../shared/api.js";
import { state, showToast } from "./context.js";

export function bindProcessing(loadGallery, sync) {
  const panel = document.querySelector("#queue-panel");
  const status = document.querySelector("#queue-status");
  const retry = document.querySelector("#retry-processing");
  let timer;
  let version = 0;

  async function refresh() {
    clearTimeout(timer);
    const current = ++version;
    const started = performance.now();
    try {
      const { jobs } = await request("/api/admin/processing", { cache: "no-store" });
      if (current !== version) return;
      const stages = new Map(jobs.map(job => [job.id, job.stage]));
      const failed = jobs.filter(job => job.stage === "failed").length;
      const active = jobs.filter(job => job.stage === "processing").length;
      const waiting = jobs.length - active - failed;
      sync(stages, started);
      panel.hidden = !jobs.length;
      retry.hidden = !failed;
      status.textContent = `后台转码 · 排队 ${waiting} · 处理中 ${active} · 失败 ${failed}。已接收的图片可在关闭网页后继续处理。`;
      if (waiting + active) {
        timer = setTimeout(refresh, 1500);
      } else if (state.images.some(image => image.processing && image.processing !== stages.get(image.id))) {
        await loadGallery();
      }
    } catch {
      if (current !== version) return;
      panel.hidden = false;
      status.textContent = "暂时无法获取后台进度，稍后自动重试。";
      timer = setTimeout(refresh, 5000);
    }
  }

  retry.addEventListener("click", async () => {
    retry.disabled = true;
    try {
      await request("/api/admin/processing", { method: "POST" });
      await refresh();
    } catch (error) {
      showToast(error.message, true);
    } finally {
      retry.disabled = false;
    }
  });
  void refresh();
  return refresh;
}
