import { request } from "../../shared/api.js";
import { state, elements, renderAdminSignals, makeManagerMessage, formatDisplayTime, showToast } from "./context.js";

export async function refreshCommentBadge() {
  try {
    const data = await request("/api/admin/comments?summary=1", { cache: "no-store" });
    state.unreadCommentCount = Number(data.unreadCount || 0);
    renderAdminSignals();
  } catch (error) {
    console.warn(error);
  }
}

let commentRequest = 0;
export async function loadCommentsManager(append = false) {
  const requestId = ++commentRequest;
  elements.commentManagerMore.disabled = true;
  elements.commentManagerList.setAttribute("aria-busy", "true");
  if (!append) elements.commentManagerList.replaceChildren(makeManagerMessage("正在读取好友留言…"));
  try {
    const params = new URLSearchParams({ read: elements.commentReadFilter.value, imageId: elements.commentImageFilter.value.trim() });
    if (append && state.commentCursor) params.set("cursor", state.commentCursor);
    const data = await request(`/api/admin/comments?${params}`, { cache: "no-store" });
    if (requestId !== commentRequest) return;
    state.comments = append ? [...new Map([...state.comments, ...data.comments].map(comment => [comment.id, comment])).values()] : data.comments;
    state.commentCursor = data.nextCursor;
    state.commentTotal = Number(data.total || 0);
    state.unreadCommentCount = Number(data.unreadCount || 0);
    renderAdminSignals();
    renderCommentManager();
  } catch (error) {
    if (requestId === commentRequest) showToast(error.message, true);
  } finally {
    if (requestId === commentRequest) {
      elements.commentManagerList.setAttribute("aria-busy", "false");
      elements.commentManagerMore.disabled = false;
    }
  }
}

function renderCommentManager() {
  elements.commentManagerMore.hidden = !state.commentCursor;
  elements.commentManagerList.replaceChildren();
  elements.commentManagerSummary.textContent = `${state.commentTotal} 条留言 · ${state.unreadCommentCount} 条未读`;
  elements.markAllCommentsRead.disabled = state.unreadCommentCount === 0;
  if (!state.comments.length) {
    elements.commentManagerList.append(makeManagerMessage("还没有收到好友留言。"));
    return;
  }
  state.comments.forEach((comment) => {
    const row = document.createElement("article");
    row.className = "comment-manager-row";
    row.classList.toggle("is-unread", !comment.read);

    const photo = document.createElement("a");
    photo.href = `/?photo=${encodeURIComponent(comment.imageId)}`;
    photo.target = "_blank";
    photo.rel = "noopener noreferrer";
    photo.title = "在公开图库中打开照片";
    const image = document.createElement("img");
    image.src = comment.imageUrl;
    image.alt = comment.imageTitle;
    image.loading = "lazy";
    photo.append(image);

    const content = document.createElement("div");
    content.className = "comment-manager-content";
    const heading = document.createElement("div");
    const author = document.createElement("strong");
    author.textContent = `${comment.authorName} · ${comment.authorVerified ? "已认证" : "待认证"}`;
    const time = document.createElement("span");
    time.textContent = formatDisplayTime(comment.createdAt);
    heading.append(author, time);
    const message = document.createElement("p");
    message.textContent = comment.content;
    const photoMeta = document.createElement("small");
    photoMeta.textContent = `${comment.categoryName} · ${comment.imageTitle} · ${formatDisplayTime(comment.imageTime)}`;
    content.append(heading, message, photoMeta);

    const actions = document.createElement("div");
    actions.className = "manager-row-actions";
    if (!comment.read) {
      const read = document.createElement("button");
      read.type = "button";
      read.textContent = "标为已读";
      read.addEventListener("click", () => markCommentRead(comment, read));
      actions.append(read);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.textContent = "删除";
    remove.addEventListener("click", () => deleteAdminComment(comment, remove));
    actions.append(remove);
    row.append(photo, content, actions);
    elements.commentManagerList.append(row);
  });
}

async function markCommentRead(comment, button) {
  button.disabled = true;
  try {
    await request(`/api/admin/comments/${encodeURIComponent(comment.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ read: true }),
    });
    await loadCommentsManager();
  } catch (error) {
    showToast(error.message, true);
    button.disabled = false;
  }
}

export async function markAllCommentsRead() {
  elements.markAllCommentsRead.disabled = true;
  try {
    await request("/api/admin/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark-all-read" }),
    });
    await loadCommentsManager();
    showToast("全部留言已标为已读");
  } catch (error) {
    showToast(error.message, true);
    elements.markAllCommentsRead.disabled = false;
  }
}

async function deleteAdminComment(comment, button) {
  if (!confirm(`确定删除“${comment.authorName}”的这条留言吗？`)) return;
  button.disabled = true;
  try {
    await request(`/api/admin/comments/${encodeURIComponent(comment.id)}`, { method: "DELETE" });
    state.comments = state.comments.filter((item) => item.id !== comment.id);
    state.commentTotal = Math.max(0, state.commentTotal - 1);
    if (!comment.read) state.unreadCommentCount = Math.max(0, state.unreadCommentCount - 1);
    renderAdminSignals();
    renderCommentManager();
    showToast("留言已删除");
  } catch (error) {
    showToast(error.message, true);
    button.disabled = false;
  }
}
