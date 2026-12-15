import { elements, formatBytes } from "./context.js";

const labels = {
  waiting: "排队中", checking: "校验原图", sending: "传输中", processing: "服务器处理中",
  retry: "等待重试", accepted: "已接收，等待转码", done: "已完成", skipped: "重复跳过", failed: "上传失败",
  encoding: "生成缩略图和预览图", error: "转码失败，原图已保留",
};
const bytes = n => n ? formatBytes(n) : "0 KB";

export function showUploadProgress(jobs, limits) {
  const panel = document.querySelector("#upload-progress");
  const summary = document.querySelector("#upload-summary");
  const bar = document.querySelector("#upload-bar");
  const stats = document.querySelector("#upload-stats");
  const list = document.querySelector("#upload-list");
  const start = performance.now();
  const total = jobs.reduce((sum, job) => sum + job.file.size, 0);
  const counts = Object.fromEntries(Object.keys(labels).map(key => [key, 0]));
  let sent = 0;
  let transferred = 0;
  let conflicts = 0;
  let phase = "";
  let stoppedAt;
  panel.hidden = false;
  bar.max = jobs.length;
  list.replaceChildren();
  const submit = elements.uploadForm.querySelector('[type="submit"]');

  function update(job, stage, fraction = 0, message = "") {
    if (job.stage) counts[job.stage]--;
    counts[stage]++;
    const delta = (fraction - job.fraction) * job.file.size;
    sent += delta;
    if (delta > 0) transferred += delta;
    Object.assign(job, { stage, fraction });
    if (stage === "accepted") job.acceptedAt ??= performance.now();
    const row = job.row;
    row.dataset.stage = stage;
    row.lastChild.textContent = [
      labels[stage], stage === "sending" ? `${Math.floor(fraction * 100)}%` : "", message,
    ].filter(Boolean).join(" · ");
    if (["accepted", "done", "encoding", "error"].includes(stage) && message) {
      if (!job.conflict) conflicts++;
      job.conflict = message;
      row.dataset.stage = "conflict";
    }
  }

  const fragment = document.createDocumentFragment();
  for (const job of jobs) {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = job.file.name;
    name.title = job.file.name;
    row.append(name, document.createElement("span"));
    fragment.append(row);
    Object.assign(job, { row, stage: null, fraction: 0 });
    update(job, "waiting");
  }
  list.append(fragment);

  function render() {
    const { done, failed, skipped, sending, processing, retry, checking } = counts;
    const received = done + counts.accepted + counts.encoding + counts.error;
    const finished = received + failed + skipped;
    const elapsed = ((stoppedAt ?? performance.now()) - start) / 1000;
    bar.value = finished;
    summary.textContent = `${phase || "正在上传"} ${finished}/${jobs.length} · 已接收 ${received} · 已完成 ${done} · 跳过 ${skipped} · 上传失败 ${failed} · 转码失败 ${counts.error} · 时间冲突 ${conflicts}`;
    const eta = elapsed > 2 && finished && finished < jobs.length
      ? ` · 预计剩余 ${Math.ceil(elapsed * (jobs.length - finished) / finished)} 秒` : "";
    stats.textContent = [
      `已传 ${bytes(Math.max(0, sent))} / 已选 ${bytes(total)} · 平均 ${bytes(transferred / Math.max(elapsed, 0.1))}/s · 耗时 ${Math.floor(elapsed)} 秒${eta}`,
      `校验 ${checking} · 等待 ${counts.waiting} · 传输 ${sending} · 确认接收 ${processing} · 重试 ${retry} · 上传上限 ${limits.concurrency} · 转码上限 ${limits.processing}`,
      `转码排队 ${counts.accepted} · 转码中 ${counts.encoding} · 已接收的图片可在关闭页面后继续处理`,
    ].join("\n");
    if (!phase) {
      submit.textContent = `处理中 ${finished}/${jobs.length}`;
      elements.openUpload.textContent = `上传进度 ${finished}/${jobs.length}`;
    }
  }
  render();
  panel.scrollIntoView({ block: "nearest" });
  const timer = setInterval(render, 300);
  return {
    update,
    counts,
    refreshing() {
      phase = "正在刷新图库";
      render();
    },
    finish(warning) {
      stoppedAt = performance.now();
      clearInterval(timer);
      phase = warning || "传输结束";
      render();
      elements.openUpload.textContent = "上传截图";
      const issues = list.querySelectorAll('[data-stage="failed"], [data-stage="conflict"]');
      for (const row of Array.from(issues).reverse()) list.prepend(row);
      list.scrollTop = 0;
      return summary.textContent;
    },
    sync(stages, started) {
      for (const job of jobs) {
        if (!job.id || job.acceptedAt > started) continue;
        if (!["accepted", "encoding", "error"].includes(job.stage)) continue;
        const stage = ({ queued: "accepted", processing: "encoding", failed: "error" })[stages.get(job.id)] || "done";
        if (stage !== job.stage) update(job, stage, 1, job.conflict);
      }
      render();
    },
  };
}
