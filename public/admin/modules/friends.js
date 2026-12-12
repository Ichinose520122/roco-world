import { request } from "../../shared/api.js";
import { state, elements, renderAdminSignals, makeManagerMessage, formatDisplayTime } from "./context.js";

export async function loadFriends() {
  elements.friendManagerList.setAttribute("aria-busy", "true");
  elements.friendManagerList.replaceChildren(makeManagerMessage("正在读取好友名单…"));
  try {
    const data = await request("/api/admin/friends", { cache: "no-store" });
    state.friends = data.friends || [];
    state.friendAuthConfigured = data.configured !== false;
    state.activeFriendCount = state.friends.filter((friend) => friend.active).length;
    renderFriendConfiguration();
    renderAdminSignals();
    renderFriendManager();
  } catch (error) {
    elements.friendManagerList.replaceChildren(makeManagerMessage(error.message, true));
    showFriendManagerMessage(error.message, true);
  } finally {
    elements.friendManagerList.setAttribute("aria-busy", "false");
  }
}

function renderFriendConfiguration() {
  elements.friendConfigWarning.hidden = state.friendAuthConfigured;
  [...elements.friendCreateForm.elements].forEach((control) => {
    control.disabled = !state.friendAuthConfigured;
  });
}

export function showFriendManagerMessage(message, error = false) {
  elements.friendManagerMessage.hidden = !message;
  elements.friendManagerMessage.textContent = message;
  elements.friendManagerMessage.classList.toggle("is-error", Boolean(message) && error);
}

function renderFriendManager() {
  elements.friendManagerList.replaceChildren();
  if (!state.friends.length) {
    elements.friendManagerList.append(makeManagerMessage("还没有好友，请先在上方添加。"));
    return;
  }
  state.friends.forEach((friend) => elements.friendManagerList.append(createFriendManagerRow(friend)));
}

function createFriendManagerRow(friend) {
  const form = document.createElement("form");
  form.className = "friend-manager-row";
  form.dataset.friendId = friend.id;

  const name = document.createElement("input");
  name.name = "displayName";
  name.maxLength = 40;
  name.value = friend.displayName;
  name.setAttribute("aria-label", `${friend.displayName}的游戏名称`);
  const studentId = document.createElement("input");
  studentId.name = "studentId";
  studentId.autocomplete = "off";
  studentId.maxLength = 80;
  studentId.placeholder = state.friendAuthConfigured
    ? "新学号（不修改请留空）"
    : "请先配置 FRIEND_ID_SECRET";
  studentId.disabled = !state.friendAuthConfigured;
  studentId.setAttribute("aria-label", `${friend.displayName}的新学号`);

  const activeLabel = document.createElement("label");
  activeLabel.className = "friend-active";
  const active = document.createElement("input");
  active.type = "checkbox";
  active.name = "active";
  active.checked = friend.active;
  activeLabel.append(active, document.createTextNode("允许登录"));

  const verifiedLabel = document.createElement("label");
  verifiedLabel.className = "friend-active";
  const verified = document.createElement("input");
  verified.type = "checkbox";
  verified.name = "verified";
  verified.checked = friend.verified === true;
  verifiedLabel.append(verified, document.createTextNode("已认证"));
  const permissions = document.createElement("div");
  permissions.className = "friend-permissions";
  permissions.append(activeLabel, verifiedLabel);

  const meta = document.createElement("p");
  const loginText = friend.lastLoginAt
    ? `最近登录 ${formatDisplayTime(friend.lastLoginAt)}`
    : "尚未登录";
  meta.textContent = `${friend.verified ? "已认证" : "待认证"} · ${friend.commentCount} 条留言 · ${friend.activeSessions} 个会话 · ${loginText}`;

  const actions = document.createElement("div");
  actions.className = "manager-row-actions";
  const save = document.createElement("button");
  save.className = "primary";
  save.type = "submit";
  save.textContent = "保存";
  const revoke = document.createElement("button");
  revoke.type = "button";
  revoke.textContent = "退出所有设备";
  revoke.disabled = friend.activeSessions === 0;
  revoke.addEventListener("click", () => revokeFriendSessions(friend, revoke));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "danger";
  remove.textContent = "删除";
  remove.addEventListener("click", () => deleteFriend(friend, remove));
  actions.append(save, revoke, remove);
  form.append(name, studentId, permissions, meta, actions);
  form.addEventListener("submit", (event) => saveFriend(event, friend));
  return form;
}

export async function createFriend(event) {
  event.preventDefault();
  const submit = event.submitter;
  const form = elements.friendCreateForm.elements;
  submit.disabled = true;
  try {
    await request("/api/admin/friends", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: form.displayName.value,
        studentId: form.studentId.value,
      }),
    });
    elements.friendCreateForm.reset();
    await loadFriends();
    showFriendManagerMessage("好友已添加，可以使用游戏名称和学号登录");
  } catch (error) {
    if (error.message.includes("FRIEND_ID_SECRET")) {
      state.friendAuthConfigured = false;
      renderFriendConfiguration();
    }
    showFriendManagerMessage(error.message, true);
  } finally {
    submit.disabled = !state.friendAuthConfigured;
  }
}

async function saveFriend(event, friend) {
  event.preventDefault();
  const submit = event.submitter;
  const form = event.currentTarget.elements;
  submit.disabled = true;
  try {
    const saved = await request(`/api/admin/friends/${encodeURIComponent(friend.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: form.displayName.value,
        studentId: form.studentId.value,
        active: form.active.checked,
        verified: form.verified.checked,
      }),
    });
    await loadFriends();
    showFriendManagerMessage(saved.studentIdChanged
      ? "新学号已保存并校验，旧登录状态已清除；请使用此处的游戏 ID 和新学号重新登录"
      : "好友资料已保存，学号未变更");
  } catch (error) {
    if (error.message.includes("FRIEND_ID_SECRET")) {
      state.friendAuthConfigured = false;
      renderFriendConfiguration();
    }
    showFriendManagerMessage(error.message, true);
  } finally {
    submit.disabled = false;
  }
}

async function revokeFriendSessions(friend, button) {
  if (!confirm(`让“${friend.displayName}”在所有设备退出登录吗？`)) return;
  button.disabled = true;
  try {
    await request(`/api/admin/friends/${encodeURIComponent(friend.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revokeSessions: true }),
    });
    await loadFriends();
    showFriendManagerMessage("该好友的登录状态已全部清除");
  } catch (error) {
    showFriendManagerMessage(error.message, true);
    button.disabled = false;
  }
}

async function deleteFriend(friend, button) {
  if (!confirm(`确定从好友名单删除“${friend.displayName}”吗？已有留言会保留。`)) return;
  button.disabled = true;
  try {
    await request(`/api/admin/friends/${encodeURIComponent(friend.id)}`, { method: "DELETE" });
    await loadFriends();
    showFriendManagerMessage("好友已删除，历史留言仍然保留");
  } catch (error) {
    showFriendManagerMessage(error.message, true);
    button.disabled = false;
  }
}
