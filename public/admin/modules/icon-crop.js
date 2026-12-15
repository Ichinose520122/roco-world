const clamp = (value, max) => Math.max(0, Math.min(max, value));

export function createIconCrop(preview) {
  const panel = document.querySelector("#icon-crop");
  const frame = document.querySelector("#crop-frame");
  const zoom = document.querySelector("#crop-zoom");
  const scale = document.querySelector("#crop-scale");
  const ctx = frame.getContext("2d");
  const thumb = document.createElement("canvas");
  thumb.width = thumb.height = 180;
  const small = thumb.getContext("2d");
  let image, region, drag;

  function draw(left, top, size) {
    if (!image) return;
    region = {
      left: Math.round(clamp(left, image.naturalWidth - size)),
      top: Math.round(clamp(top, image.naturalHeight - size)),
      size,
    };
    const source = [image, region.left, region.top, size, size];
    ctx.clearRect(0, 0, frame.width, frame.height);
    ctx.drawImage(...source, 0, 0, frame.width, frame.height);
    small.clearRect(0, 0, 180, 180);
    small.drawImage(...source, 0, 0, 180, 180);
    preview.src = thumb.toDataURL();
    scale.value = zoom.value + "%";
    // Guides appear only on the positioning surface.
    ctx.strokeStyle = "rgba(255,255,255,.65)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const n of [180, 360]) {
      ctx.moveTo(n, 0);
      ctx.lineTo(n, 540);
      ctx.moveTo(0, n);
      ctx.lineTo(540, n);
    }
    ctx.stroke();
  }

  function center() {
    zoom.value = "100";
    const size = Math.min(image.naturalWidth, image.naturalHeight);
    draw((image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size);
  }

  function resize() {
    if (!region) return;
    const size = Math.max(1, Math.round(Math.min(image.naturalWidth, image.naturalHeight) * 100 / zoom.value));
    const offset = (region.size - size) / 2;
    draw(region.left + offset, region.top + offset, size);
  }

  document.querySelector("#crop-center").addEventListener("click", center);
  zoom.addEventListener("input", resize);
  frame.addEventListener("wheel", event => {
    event.preventDefault();
    zoom.value = Number(zoom.value) - Math.sign(event.deltaY) * 10;
    resize();
  }, { passive: false });
  frame.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    frame.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, y: event.clientY, id: event.pointerId, ...region };
  });
  frame.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const ratio = drag.size / frame.clientWidth;
    draw(drag.left - (event.clientX - drag.x) * ratio, drag.top - (event.clientY - drag.y) * ratio, drag.size);
  });
  frame.addEventListener("lostpointercapture", () => { drag = null; });
  frame.addEventListener("keydown", event => {
    const direction = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? 1 : Math.max(1, Math.round(region.size / 40));
    draw(region.left + step * direction[0], region.top + step * direction[1], region.size);
  });

  return {
    open(source) {
      image = source;
      panel.hidden = false;
      center();
    },
    region: () => region,
    clear() {
      image = region = drag = null;
      panel.hidden = true;
      ctx.clearRect(0, 0, frame.width, frame.height);
    },
  };
}
