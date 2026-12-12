export function normalizeHeroImage(image) {
  if (!image?.id || !image?.url) return null;
  return {
    id: String(image.id),
    url: String(image.url),
    previewUrl: String(image.previewUrl || image.url),
    title: image.title ? String(image.title) : "",
    categoryName: image.categoryName ? String(image.categoryName) : "",
  };
}

export function normalizeImages(images, category) {
  return images
    .filter((image) => image && image.id)
    .map((image) => ({
      id: String(image.id),
      time: String(image.time || "未知时间"),
      tags: Array.isArray(image.tags) ? image.tags.map(String) : [],
      title: image.title ? String(image.title) : "",
      comment: image.comment ? String(image.comment) : "",
      pinned: Boolean(image.pinned),
      featured: Boolean(image.featured),
      url: String(image.url || `/gallery/${encodeURIComponent(image.id)}`),
      thumbnailUrl: String(
        image.thumbnailUrl
        || `/gallery/${encodeURIComponent(image.id)}?variant=thumbnail`,
      ),
      previewUrl: String(
        image.previewUrl
        || `/gallery/${encodeURIComponent(image.id)}?variant=preview`,
      ),
      categoryId: String(image.categoryId || category.id),
      categoryName: String(image.categoryName || category.name || "未命名分类"),
      friendCommentCount: Number(image.friendCommentCount || 0),
      friendComments: normalizeComments(image.friendComments),
    }));
}

export function normalizeComments(comments) {
  if (!Array.isArray(comments)) return [];
  return comments
    .filter((comment) => comment?.id)
    .map((comment) => ({
      id: String(comment.id),
      authorName: String(comment.authorName || "好友"),
      authorVerified: comment.authorVerified === true,
      content: String(comment.content || ""),
      createdAt: String(comment.createdAt || ""),
    }));
}

function parseTime(time) {
  const value = Date.parse(String(time).replace(" ", "T"));
  return Number.isNaN(value) ? 0 : value;
}

export function formatTime(time) {
  const date = new Date(String(time).replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return time;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

export function formatCommentTime(time) {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return time;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}
