import { createGallery } from "./modules/gallery.js";

const gallery = createGallery({ document, window });
document.addEventListener("DOMContentLoaded", gallery.init);
