import { elements } from "./modules/context.js";
import { bindGallery, loadGallery } from "./modules/gallery.js";
import { bindSiteSettings } from "./modules/settings.js";
import { loadFriends, showFriendManagerMessage, createFriend } from "./modules/friends.js";
import { refreshCommentBadge, loadCommentsManager, markAllCommentsRead } from "./modules/comments.js";
import { bindStatus } from "./modules/status.js";

document.addEventListener("DOMContentLoaded", init);

async function init() {
  bindControls();
  bindGallery();
  bindSiteSettings(loadGallery);
  bindStatus();
  await loadGallery();
  window.setInterval(() => {
    if (!document.hidden) refreshCommentBadge();
  }, 60_000);
}

function bindControls() {
  elements.commentManagerMore.addEventListener("click", () => loadCommentsManager(true));
  elements.commentReadFilter.addEventListener("change", () => loadCommentsManager());
  elements.commentImageFilter.addEventListener("change", () => loadCommentsManager());
  elements.openFriends.addEventListener("click", async () => {
    showFriendManagerMessage("");
    elements.friendsDialog.showModal();
    await loadFriends();
  });
  elements.openComments.addEventListener("click", async () => {
    elements.commentsDialog.showModal();
    await loadCommentsManager();
  });
  document.querySelectorAll("[data-close]").forEach((button) => {
    button.addEventListener("click", () => document.querySelector(`#${button.dataset.close}`).close());
  });
  elements.friendCreateForm.addEventListener("submit", createFriend);
  elements.markAllCommentsRead.addEventListener("click", markAllCommentsRead);
}
