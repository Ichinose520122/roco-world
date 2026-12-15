import {
  ensureSchema,
  getSettings,
  invalidateGalleryDerivedData,
  setSettings,
} from "../../_lib/db.js";
import { iconSettings, MAX_ICON_BYTES } from "../../_lib/site-icon.js";
import { apiError, cleanText, json, requireSameOrigin } from "../../_lib/http.js";

export async function onRequestPost(context) {
  const originError = requireSameOrigin(context.request);
  if (originError) return originError;

  try {
    await ensureSchema(context.env.DB);
    const multipart = context.request.headers.get("Content-Type")?.startsWith("multipart/form-data");
    const body = multipart ? Object.fromEntries(await context.request.formData()) : await context.request.json();
    const settings = await getSettings(
      context.env.DB,
      ["hero_image_id", "hero_mode", "recent_limit"],
    );
    const currentHeroImageId = settings.hero_image_id || "";
    const currentHeroMode = settings.hero_mode || "";
    const currentRecentLimit = settings.recent_limit || "";
    const heroImageId = body.heroImageId === undefined
      ? currentHeroImageId
      : cleanText(body.heroImageId, 64);
    if (heroImageId) {
      const image = await context.env.DB.prepare(
        "SELECT id FROM gallery_items WHERE id = ?1",
      ).bind(heroImageId).first();
      if (!image) return apiError("作为标题图的照片不存在", 404);
    }

    const heroMode = body.heroMode === undefined
      ? (["manual", "featured", "all"].includes(currentHeroMode) ? currentHeroMode : "manual")
      : cleanText(body.heroMode, 20);
    if (!["manual", "featured", "all"].includes(heroMode)) {
      return apiError("标题图模式无效");
    }
    const recentLimit = body.recentLimit === undefined
      ? ([30, 50, 100].includes(Number(currentRecentLimit)) ? Number(currentRecentLimit) : 30)
      : Number(body.recentLimit);
    if (![30, 50, 100].includes(recentLimit)) return apiError("最近更新数量只能是 30、50 或 100");

    let icon = {};
    if (multipart && body.icon) {
      if (!(body.icon instanceof File) || !body.icon.size) return apiError("请选择图标文件");
      if (body.icon.size > MAX_ICON_BYTES) return apiError("网站图标不能超过 5 MB", 413);
      try {
        icon = await iconSettings(body.icon, body.crop === undefined ? undefined : JSON.parse(body.crop));
      } catch {
        return apiError("请检查裁剪范围并使用有效的静态 PNG、JPEG 或 WebP 图片，最多 2400 万像素");
      }
    } else if (body.resetIcon === "true") {
      icon = await iconSettings(null);
    }
    await setSettings(context.env.DB, {
      hero_image_id: heroImageId,
      hero_mode: heroMode,
      recent_limit: String(recentLimit),
      ...icon,
    });
    await invalidateGalleryDerivedData(context);
    return json({ ok: true, settings: { heroImageId, heroMode, recentLimit, iconVersion: icon.site_icon_version } });
  } catch (error) {
    console.error(error);
    return apiError("保存网站设置失败", 500);
  }
}
