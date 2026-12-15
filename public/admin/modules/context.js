export const state = {
  page: 1,
  pagination: null,
  totals: {},
  heroImage: null,
  categories: [],
  images: [],
  query: "",
  category: "",
  filterState: "",
  selectedIds: new Set(),
  editOriginal: null,
  categoryDrafts: [],
  heroImageId: "",
  heroMode: "manual",
  recentLimit: 30,
  friends: [],
  friendAuthConfigured: true,
  comments: [],
  commentCursor: null,
  commentTotal: 0,
  unreadCommentCount: 0,
  activeFriendCount: 0,
};

export const elements = {
  previousPage: document.querySelector("#previous-page"),
  nextPage: document.querySelector("#next-page"),
  pageStatus: document.querySelector("#page-status"),
  summary: document.querySelector("#summary"),
  adminEmail: document.querySelector("#admin-email"),
  list: document.querySelector("#image-list"),
  empty: document.querySelector("#empty"),
  query: document.querySelector("#filter-query"),
  category: document.querySelector("#filter-category"),
  filterState: document.querySelector("#filter-state"),
  selectVisible: document.querySelector("#select-visible"),
  selectMatches: document.querySelector("#select-matches"),
  selectionNote: document.querySelector("#selection-note"),
  selectedCount: document.querySelector("#selected-count"),
  bulkCategory: document.querySelector("#bulk-category"),
  bulkMove: document.querySelector("#bulk-move"),
  bulkUntil: document.querySelector("#bulk-until"),
  clearSelection: document.querySelector("#clear-selection"),
  bulkButtons: [...document.querySelectorAll("[data-bulk-action]")],
  openUpload: document.querySelector("#open-upload"),
  openCategories: document.querySelector("#open-categories"),
  openMove: document.querySelector("#open-move"),
  openSiteSettings: document.querySelector("#open-site-settings"),
  openFriends: document.querySelector("#open-friends"),
  openComments: document.querySelector("#open-comments"),
  friendCount: document.querySelector("#friend-count"),
  unreadCommentCount: document.querySelector("#unread-comment-count"),
  categoryDialog: document.querySelector("#category-dialog"),
  categoryCreateForm: document.querySelector("#category-create-form"),
  categoryManagerList: document.querySelector("#category-manager-list"),
  applyCategorySettings: document.querySelector("#apply-category-settings"),
  moveDialog: document.querySelector("#move-dialog"),
  moveForm: document.querySelector("#move-form"),
  uploadDialog: document.querySelector("#upload-dialog"),
  uploadForm: document.querySelector("#upload-form"),
  editDialog: document.querySelector("#edit-dialog"),
  editForm: document.querySelector("#edit-form"),
  deleteButton: document.querySelector("#delete-button"),
  siteSettingsDialog: document.querySelector("#site-settings-dialog"),
  siteSettingsForm: document.querySelector("#site-settings-form"),
  iconFile: document.querySelector("#icon-file"),
  iconPreview: document.querySelector("#icon-preview"),
  iconStatus: document.querySelector("#icon-status"),
  manualHeroNote: document.querySelector("#manual-hero-note"),
  friendsDialog: document.querySelector("#friends-dialog"),
  friendCreateForm: document.querySelector("#friend-create-form"),
  friendManagerList: document.querySelector("#friend-manager-list"),
  friendConfigWarning: document.querySelector("#friend-config-warning"),
  friendManagerMessage: document.querySelector("#friend-manager-message"),
  commentsDialog: document.querySelector("#comments-dialog"),
  commentManagerList: document.querySelector("#comment-manager-list"),
  commentManagerMore: document.querySelector("#comment-manager-more"),
  commentReadFilter: document.querySelector("#comment-read-filter"),
  commentImageFilter: document.querySelector("#comment-image-filter"),
  commentManagerSummary: document.querySelector("#comment-manager-summary"),
  markAllCommentsRead: document.querySelector("#mark-all-comments-read"),
  toast: document.querySelector("#toast"),
};

export function makeBadge(text) {
  const badge = document.createElement("b");
  badge.textContent = text;
  return badge;
}

export function renderAdminSignals() {
  elements.friendCount.textContent = String(state.activeFriendCount);
  elements.unreadCommentCount.textContent = String(state.unreadCommentCount);
  elements.unreadCommentCount.hidden = state.unreadCommentCount === 0;
  elements.openComments.classList.toggle("has-notification", state.unreadCommentCount > 0);
}

export function makeManagerMessage(message, error = false) {
  const paragraph = document.createElement("p");
  paragraph.className = `manager-empty${error ? " is-error" : ""}`;
  paragraph.textContent = message;
  return paragraph;
}

export function formatDisplayTime(value) {
  const date = new Date(String(value).replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}

export function formatBytes(bytes) {
  if (!bytes) return "未知大小";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

let toastTimer;
export function showToast(message, error = false) {
  clearTimeout(toastTimer);
  elements.toast.hidden = false;
  elements.toast.textContent = message;
  elements.toast.style.borderColor = error ? "rgba(255,133,143,.7)" : "#465064";
  toastTimer = setTimeout(() => {
    elements.toast.hidden = true;
  }, 4200);
}
