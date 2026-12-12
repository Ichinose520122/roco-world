import { normalizeComments, formatCommentTime } from "./model.js";

const friendSessionApi = "/api/friend/session";

export function createSocial({ document, elements, state, requestJson, createImageCard }) {
  function bind() {
    elements.commentsMore.addEventListener("click", () => {
      const image = state.visibleImages[state.lightboxIndex];
      if (image) void loadComments(image, true);
    });
    elements.friendEntry.addEventListener("click", openFriendDialog);
    elements.friendDialogClose.addEventListener("click", () => elements.friendDialog.close());
    elements.friendLoginForm.addEventListener("submit", submitFriendLogin);
    elements.friendLogout.addEventListener("click", logoutFriend);
    elements.commentsLogin.addEventListener("click", openFriendDialog);
    elements.commentsGuestLogin.addEventListener("click", openFriendDialog);
    elements.commentForm.addEventListener("submit", submitComment);
  }

  async function loadFriendSession() {
    try {
      applyFriendSession(await requestJson(friendSessionApi, { cache: "no-store" }));
    } catch (error) {
      state.friendServiceAvailable = false;
      console.warn(error);
    }
    renderFriendState();
  }

  function initialCommentRecord(image) {
    return {
      total: image.friendCommentCount,
      comments: image.friendComments,
      error: "",
    };
  }

  async function loadComments(image, append = false) {
    if (!state.commentsByImage.has(image.id)) {
      state.commentsByImage.set(image.id, initialCommentRecord(image));
    }
    const record = state.commentsByImage.get(image.id);
    if (record.loading) return;
    record.loading = true;
    record.error = "";
    renderComments(image.id);
    try {
      const params = new URLSearchParams();
      if (append && record.nextCursor) params.set("cursor", record.nextCursor);
      const data = await requestJson(`/api/comments/${encodeURIComponent(image.id)}?${params}`, {
        cache: "no-store",
      });
      state.commentsByImage.set(image.id, {
        total: Number(data.total || 0),
        comments: append ? [...new Map([...record.comments, ...normalizeComments(data.comments)].map(comment => [comment.id, comment])).values()] : normalizeComments(data.comments),
        nextCursor: data.nextCursor,
        error: "",
      });
      syncImageCommentSummaries(image.id);
    } catch (error) {
      record.error = error.message;
    } finally {
      record.loading = false;
    }
    renderComments(image.id);
  }

  function renderComments(imageId) {
    const current = state.visibleImages[state.lightboxIndex];
    if (!current || current.id !== imageId) return;
    const record = state.commentsByImage.get(imageId) || initialCommentRecord(current);
    elements.commentsMore.hidden = !record.nextCursor;
    elements.commentsMore.disabled = Boolean(record.loading);
    elements.commentsCount.textContent = `${record.total} 条`;
    elements.commentsList.replaceChildren();
    record.comments.forEach((comment) => {
      const article = document.createElement("article");
      const header = document.createElement("div");
      const author = document.createElement("strong");
      author.textContent = `${comment.authorName} · ${comment.authorVerified ? "已认证" : "待认证"}`;
      const time = document.createElement("time");
      time.dateTime = comment.createdAt;
      time.textContent = formatCommentTime(comment.createdAt);
      const content = document.createElement("p");
      content.textContent = comment.content;
      header.append(author, time);
      article.append(header, content);
      elements.commentsList.append(article);
    });
    if (!record.comments.length && !record.error) {
      const empty = document.createElement("p");
      empty.className = "comments-empty";
      empty.textContent = "还没有留言，来写下第一张小纸条吧。";
      elements.commentsList.append(empty);
    }
    elements.commentsStatus.textContent = record.error;
    elements.commentsStatus.classList.toggle("is-error", Boolean(record.error));
    renderFriendState();
  }

  function applyFriendSession(data) {
    state.friend = data.authenticated && data.friend
      ? { id: String(data.friend.id), displayName: String(data.friend.displayName), verified: data.friend.verified === true }
      : null;
    state.friendSessionExpiresAt = data.expiresAt || null;
    state.friendServiceAvailable = true;
  }

  function renderFriendState() {
    const loggedIn = Boolean(state.friend);
    elements.friendEntryLabel.textContent = loggedIn
      ? `${state.friend.displayName} · ${state.friend.verified ? "已认证" : "待认证"}`
      : "好友登录";
    elements.friendEntry.classList.toggle("is-logged-in", loggedIn);
    elements.friendLoginForm.hidden = loggedIn;
    elements.friendSession.hidden = !loggedIn;
    elements.friendSessionName.textContent = loggedIn ? `你好，${state.friend.displayName} · ${state.friend.verified ? "已认证" : "待认证"}` : "";
    elements.commentForm.hidden = !loggedIn;
    elements.commentsGuest.hidden = loggedIn;
    elements.commentsLogin.textContent = loggedIn ? `${state.friend.displayName} · ${state.friend.verified ? "已认证" : "待认证"}` : "好友登录";
    elements.commentAs.textContent = loggedIn ? `以 ${state.friend.displayName} 的身份留言（${state.friend.verified ? "已认证" : "待后台认证，可正常留言"}）` : "";
    if (!state.friendServiceAvailable && !loggedIn) {
      elements.commentsGuest.querySelector("p").textContent = "好友登录服务暂时不可用。";
    }
  }

  function openFriendDialog() {
    elements.friendAuthMessage.textContent = "";
    renderFriendState();
    if (!elements.friendDialog.open) elements.friendDialog.showModal();
    if (!state.friend) elements.friendLoginForm.elements.displayName.focus();
  }

  async function submitFriendLogin(event) {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    elements.friendAuthMessage.textContent = "正在登录留言身份…";
    elements.friendAuthMessage.classList.remove("is-error");
    try {
      const data = await requestJson(friendSessionApi, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: elements.friendLoginForm.elements.displayName.value,
          studentId: elements.friendLoginForm.elements.studentId.value,
        }),
      });
      applyFriendSession(data);
      elements.friendLoginForm.reset();
      renderFriendState();
      elements.friendDialog.close();
      if (elements.lightbox.open) elements.commentForm.elements.content.focus();
    } catch (error) {
      elements.friendAuthMessage.textContent = error.message;
      elements.friendAuthMessage.classList.add("is-error");
    } finally {
      submit.disabled = false;
    }
  }

  async function logoutFriend() {
    elements.friendLogout.disabled = true;
    try {
      const data = await requestJson(friendSessionApi, { method: "DELETE" });
      applyFriendSession(data);
      renderFriendState();
      elements.friendDialog.close();
    } catch (error) {
      elements.friendAuthMessage.textContent = error.message;
      elements.friendAuthMessage.classList.add("is-error");
    } finally {
      elements.friendLogout.disabled = false;
    }
  }

  async function submitComment(event) {
    event.preventDefault();
    const image = state.visibleImages[state.lightboxIndex];
    if (!image || !state.friend) return;
    const submit = event.submitter;
    const content = elements.commentForm.elements.content.value.trim();
    if (!content) return;
    submit.disabled = true;
    elements.commentsStatus.textContent = "正在放好小纸条…";
    elements.commentsStatus.classList.remove("is-error");
    try {
      const data = await requestJson(`/api/comments/${encodeURIComponent(image.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      const record = state.commentsByImage.get(image.id) || initialCommentRecord(image);
      record.comments = [data.comment, ...record.comments.filter((item) => item.id !== data.comment.id)];
      record.total += 1;
      record.error = "";
      state.commentsByImage.set(image.id, record);
      elements.commentForm.reset();
      syncImageCommentSummaries(image.id);
      const index = state.visibleImages.findIndex(item => item.id === image.id);
      if (index >= 0) elements.grid.children[index].replaceWith(createImageCard(state.visibleImages[index], index));
      renderComments(image.id);
      elements.commentsStatus.textContent = "留言已经发表啦。";
    } catch (error) {
      elements.commentsStatus.textContent = error.message;
      elements.commentsStatus.classList.add("is-error");
      if (error.message.includes("登录")) {
        state.friend = null;
        renderFriendState();
      }
    } finally {
      submit.disabled = false;
    }
  }

  function syncImageCommentSummaries(imageId) {
    const record = state.commentsByImage.get(imageId);
    if (!record) return;
    const image = state.visibleImages.find(item => item.id === imageId);
    if (!image) return;
    image.friendCommentCount = record.total;
    image.friendComments = record.comments.slice(0, 2);
  }

  return { bind, loadComments, loadFriendSession };
}
