import { formatTime } from "./model.js";

const ABOVE_FOLD_IMAGES = 6;

export function createCardRenderer(document, openImageById) {
  function createImageCard(image, index) {
    const article = document.createElement("article");
    article.className = "gallery-card";
    const imageButton = document.createElement("button");
    imageButton.type = "button";
    imageButton.className = "image-button";
    imageButton.setAttribute("aria-label", `查看大图：${image.title || formatTime(image.time)}`);
    imageButton.addEventListener("click", () => openImageById(image.id));

    const picture = document.createElement("img");
    const aboveFold = index < ABOVE_FOLD_IMAGES;
    picture.alt = image.title || `${image.categoryName}截图，拍摄于${formatTime(image.time)}`;
    picture.loading = aboveFold ? "eager" : "lazy";
    picture.fetchPriority = aboveFold ? "auto" : "low";
    picture.decoding = "async";
    picture.dataset.loading = "true";
    picture.addEventListener("load", () => delete picture.dataset.loading);
    picture.addEventListener("error", () => {
      delete picture.dataset.loading;
      imageButton.classList.add("has-error");
    });
    picture.src = image.thumbnailUrl;

    const viewMark = document.createElement("span");
    viewMark.className = "view-mark";
    viewMark.setAttribute("aria-hidden", "true");
    viewMark.textContent = "↗";
    const badges = document.createElement("span");
    badges.className = "card-badges";
    if (image.pinned) badges.append(makeSpan("置顶"));
    if (image.featured) badges.append(makeSpan("精选"));
    const error = document.createElement("span");
    error.className = "image-error";
    error.textContent = "图片暂时无法加载";
    imageButton.append(picture, badges, viewMark, error);

    const body = document.createElement("div");
    body.className = "card-body";
    const category = document.createElement("span");
    category.className = "card-category";
    category.textContent = image.categoryName;
    const time = document.createElement("p");
    time.className = "card-time";
    time.textContent = formatTime(image.time);
    body.append(category, time);

    if (image.title) {
      const title = document.createElement("p");
      title.className = "card-file";
      title.textContent = image.title;
      body.append(title);
    }
    if (image.comment) {
      const comment = document.createElement("p");
      comment.className = "card-comment";
      comment.textContent = image.comment;
      body.append(comment);
    }
    if (image.tags.length) {
      const tags = document.createElement("div");
      tags.className = "tag-list";
      image.tags.forEach((tag) => tags.append(makeSpan(`# ${tag}`)));
      body.append(tags);
    }
    if (image.friendCommentCount > 0) {
      body.append(createCardComments(image));
    }
    article.append(imageButton, body);
    return article;
  }

  function createCardComments(image) {
    const section = document.createElement("section");
    section.className = "card-friend-comments";
    image.friendComments.slice(0, 2).forEach((comment) => {
      const line = document.createElement("p");
      const author = document.createElement("strong");
      author.textContent = `${comment.authorName} · ${comment.authorVerified ? "已认证" : "待认证"}：`;
      const content = document.createElement("span");
      content.textContent = comment.content;
      line.append(author, content);
      section.append(line);
    });
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = `查看 ${image.friendCommentCount} 条好友留言`;
    open.addEventListener("click", () => openImageById(image.id));
    section.append(open);
    return section;
  }

  function makeSpan(text) {
    const span = document.createElement("span");
    span.textContent = text;
    return span;
  }

  return createImageCard;
}
