import { createHash } from "node:crypto";
import sharp from "sharp";

export const MAX_ICON_BYTES = 5 * 1024 * 1024;
export const ICON_KEYS = new Map([
  ["/favicon.png", "site_icon_png"],
  ["/favicon.ico", "site_icon_ico"],
  ["/apple-touch-icon.png", "site_icon_touch"],
]);

// The ICO directory points to PNG frames for the common browser tab sizes.
function encodeIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  for (const [index, { size, png }] of images.entries()) {
    const pos = 6 + index * 16;
    header[pos] = header[pos + 1] = size;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(png.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...images.map(image => image.png)]);
}

export async function iconSettings(file) {
  if (!file) return { site_icon_version: "", site_icon_png: "", site_icon_ico: "", site_icon_touch: "" };
  const input = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 24_000_000 });
  const metadata = await input.metadata();
  if (!["png", "jpeg", "webp"].includes(metadata.format) || metadata.pages > 1) {
    throw new Error("Unsupported icon format");
  }
  const square = await input.rotate().resize(180, 180, { fit: "cover" }).png().toBuffer();
  const render = size => sharp(square).resize(size, size).png().toBuffer();
  const frames = [];
  for (const size of [16, 32, 48]) frames.push({ size, png: await render(size) });
  return {
    site_icon_version: createHash("sha256").update(square).digest("hex").slice(0, 16),
    site_icon_png: (await render(96)).toString("base64"),
    site_icon_touch: square.toString("base64"),
    site_icon_ico: encodeIco(frames).toString("base64"),
  };
}
