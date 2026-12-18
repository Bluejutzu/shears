import "@fontsource-variable/google-sans-flex";
import { fileUrl } from "../shared/api";
import { h } from "../shared/ui";
import { isCropped, type Edit, type Overlay } from "./edit";

export const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/** Text overlays use the same font whatever the theme, so the export looks like the preview. */
export const TEXT_FONT = `"Google Sans Flex Variable", "Google Sans", system-ui, sans-serif`;

// one decoded image per file, shared by the timeline lanes and the preview
const cache = new Map<string, HTMLImageElement>();

export function getImage(path: string, onLoad?: () => void) {
  let img = cache.get(path);
  if (!img) {
    img = new Image();
    img.decoding = "async";
    img.src = fileUrl(path);
    cache.set(path, img);
  }
  if (onLoad && !img.complete)
    img.addEventListener("load", onLoad, { once: true });
  return img;
}

/** Loads an image and resolves with its natural size (or rejects if it can't be read). */
export function imageSize(path: string) {
  const img = getImage(path);
  if (img.complete && img.naturalWidth)
    return Promise.resolve({ w: img.naturalWidth, h: img.naturalHeight });
  return new Promise<{ w: number; h: number }>((resolve, reject) => {
    img.addEventListener(
      "load",
      () => resolve({ w: img.naturalWidth, h: img.naturalHeight }),
      { once: true }
    );
    img.addEventListener("error", () => reject(new Error("unreadable")), {
      once: true,
    });
  });
}

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b);

export const kindOf = (o: Overlay) => o.kind ?? "image";

const kindNames = { image: "image", shape: "shape", text: "text" } as const;
export const kindName = (o: Overlay) => kindNames[kindOf(o)];

// text boxes get a little room around the letters, a bit more when there's a box behind them
const textPad = (o: Overlay) => (o.bg ? [0.35, 0.15] : [0.1, 0.05]);

/**
 * The overlays drawn over the preview. The layer sits exactly on the output frame, so
 * positions are fractions of the frame like in the export. Drag one to move it (it snaps
 * to the middle), drag its corner to resize.
 */
export class OverlayLayer {
  readonly el = h("div", { class: "ov-layer" });
  private items = new Map<string, HTMLElement>();
  private hgt = 0;
  private time = 0;

  constructor(
    private edit: Edit,
    private select: (id: string) => void
  ) {}

  /** Line the layer up with the shown frame, in pixels inside the stage. */
  place(left: number, top: number, w: number, hgt: number) {
    Object.assign(this.el.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${w}px`,
      height: `${hgt}px`,
    });
    // text is sized off the frame height, so it has to follow along
    if (Math.abs(hgt - this.hgt) > 0.5) {
      this.hgt = hgt;
      this.update(this.time);
    }
  }

  /** Rebuild after the overlays or the selection change. */
  update(time: number) {
    this.time = time;
    const e = this.edit;
    for (const [id, el] of this.items)
      if (!e.overlay(id)) {
        el.remove();
        this.items.delete(id);
      }
    e.overlays.forEach((o, i) => {
      let el = this.items.get(o.id);
      if (!el) {
        el = this.make(o.id);
        this.items.set(o.id, el);
        this.el.append(el);
      }
      const kind = kindOf(o);
      const body = el.firstElementChild as HTMLElement;
      if (body.dataset.kind !== kind) {
        body.dataset.kind = kind;
        body.className = `ov-body ov-${kind}`;
        body.removeAttribute("style");
        body.replaceChildren();
      }
      if (kind === "image") this.fillImage(body, o);
      else if (kind === "shape")
        Object.assign(body.style, {
          background: o.color ?? "#ffffff",
          borderRadius: o.shape === "ellipse" ? "50%" : "0",
        });
      else {
        const [px, py] = textPad(o);
        body.textContent = o.text ?? "";
        Object.assign(body.style, {
          fontFamily: TEXT_FONT,
          fontSize: `${(o.size ?? 0.08) * this.hgt}px`,
          fontWeight: o.bold ? "700" : "500",
          color: o.color ?? "#ffffff",
          background: o.bg ?? "transparent",
          borderRadius: "0.18em",
          padding: `${py}em ${px}em`,
        });
      }
      body.style.transform = o.flip ? "scaleX(-1)" : "";
      Object.assign(el.style, {
        left: `${o.x * 100}%`,
        top: `${o.y * 100}%`,
        width: kind === "text" ? "" : `${o.scale * 100}%`,
        height: kind === "shape" ? `${(o.height ?? o.scale) * 100}%` : "",
        opacity: String(o.opacity),
        zIndex: String(i + 1),
        transform: `translate(-50%, -50%)${o.rotate ? ` rotate(${o.rotate}deg)` : ""}`,
      });
      el.classList.toggle("selected", e.isSelected(o.id));
    });
    this.tick(time);
  }

  /** The picture, with only the cropped part showing. */
  private fillImage(body: HTMLElement, o: Overlay) {
    let img = body.firstElementChild as HTMLImageElement | null;
    if (!img) {
      img = h("img", { draggable: "false", alt: "" }) as HTMLImageElement;
      body.append(img);
    }
    const src = getImage(o.path, () => this.update(this.time));
    if (img.dataset.path !== o.path) {
      img.dataset.path = o.path;
      img.src = src.src;
    }
    const c = o.crop;
    if (c && isCropped(c) && src.naturalWidth) {
      const cw = 1 - c.l - c.r;
      const ch = 1 - c.t - c.b;
      body.style.aspectRatio = `${src.naturalWidth * cw} / ${src.naturalHeight * ch}`;
      img.classList.add("cropped");
      Object.assign(img.style, {
        width: `${100 / cw}%`,
        height: `${100 / ch}%`,
        left: `${(-c.l / cw) * 100}%`,
        top: `${(-c.t / ch) * 100}%`,
      });
    } else {
      body.style.aspectRatio = "";
      img.classList.remove("cropped");
      img.removeAttribute("style");
    }
  }

  /** Show only the overlays on screen at this moment. Cheap enough to run every frame. */
  tick(time: number) {
    for (const o of this.edit.overlays) {
      const el = this.items.get(o.id);
      const hidden = time < o.start || time >= o.start + o.duration;
      if (el && el.hidden !== hidden) el.hidden = hidden;
    }
  }

  private make(id: string) {
    const handle = h("div", { class: "ov-handle" });
    const el = h(
      "div",
      { class: "ov-item", "data-id": id },
      h("div", { class: "ov-body" }),
      handle
    );
    el.addEventListener("pointerdown", ev => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const o = this.edit.overlay(id);
      if (!o) return;
      this.select(id);
      this.edit.checkpoint();
      el.setPointerCapture(ev.pointerId);
      const box = this.el.getBoundingClientRect();
      const resizing = ev.target === handle;
      const kind = kindOf(o);
      const from = {
        x: o.x,
        y: o.y,
        scale: o.scale,
        height: o.height ?? o.scale,
        size: o.size ?? 0.08,
        // the text box width as a share of the frame, to scale the font with
        wf: Math.max(0.01, el.offsetWidth / box.width),
      };
      const sx = ev.clientX;
      const sy = ev.clientY;
      el.classList.add("dragging");
      const move = (m: PointerEvent) => {
        const dx = (m.clientX - sx) / box.width;
        const dy = (m.clientY - sy) / box.height;
        if (resizing) {
          // it stays centered, so the corner moves half as far as it grows
          if (kind === "text") {
            const wf = Math.max(0.01, from.wf + dx * 2);
            o.size = round(clamp((from.size * wf) / from.wf, 0.01, 1), 4);
          } else {
            o.scale = round(clamp(from.scale + dx * 2, 0.02, 3), 3);
            if (kind === "shape")
              o.height = round(clamp(from.height + dy * 2, 0.005, 3), 3);
          }
        } else {
          let x = clamp(from.x + dx, 0, 1);
          let y = clamp(from.y + dy, 0, 1);
          // snap to the middle unless shift is held
          if (!m.shiftKey && Math.abs(x - 0.5) < 0.012) x = 0.5;
          if (!m.shiftKey && Math.abs(y - 0.5) < 0.012) y = 0.5;
          o.x = round(x, 4);
          o.y = round(y, 4);
          this.el.classList.toggle("guide-x", x === 0.5);
          this.el.classList.toggle("guide-y", y === 0.5);
        }
        this.edit.onChange();
      };
      const up = () => {
        el.classList.remove("dragging");
        this.el.classList.remove("guide-x", "guide-y");
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
    return el;
  }
}

const round = (v: number, digits: number) =>
  Math.round(v * 10 ** digits) / 10 ** digits;

const newId = () =>
  `o${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** A fresh overlay for an image, sized to sit comfortably inside the frame. */
export function newOverlay(
  path: string,
  name: string,
  start: number,
  duration: number,
  imgAspect: number,
  frameAspect: number
): Overlay {
  return {
    id: newId(),
    name,
    path,
    kind: "image",
    start,
    duration,
    x: 0.5,
    y: 0.5,
    // half the frame wide, unless that would make a tall image run off the top and bottom
    scale: round(Math.min(0.5, (0.8 * imgAspect) / frameAspect), 3),
    opacity: 1,
  };
}

// ---- templates: ready-made shapes and text

export type Template = {
  id: string;
  label: string;
  /** for the small tiles in the media pool */
  short?: string;
  /** `aspect` is the frame's width / height, so squares come out square */
  make: (aspect: number) => Partial<Overlay>;
};

const square = (shape: "rect" | "ellipse") => (aspect: number) => {
  const scale = aspect >= 1 ? 0.25 : 0.4;
  return {
    kind: "shape" as const,
    shape,
    color: "#ffffff",
    scale,
    height: round(scale * aspect, 4),
  };
};

export const TEMPLATES: Template[] = [
  {
    id: "bar",
    label: "Black bar",
    make: () => ({
      kind: "shape",
      shape: "rect",
      color: "#000000",
      scale: 1,
      height: 0.12,
      y: 0.94,
    }),
  },
  {
    id: "rect",
    label: "White rectangle",
    short: "Rectangle",
    make: () => ({
      kind: "shape",
      shape: "rect",
      color: "#ffffff",
      scale: 0.4,
      height: 0.3,
    }),
  },
  {
    id: "square",
    label: "White square",
    short: "Square",
    make: square("rect"),
  },
  {
    id: "circle",
    label: "White circle",
    short: "Circle",
    make: square("ellipse"),
  },
  {
    id: "dim",
    label: "Darken",
    make: () => ({
      kind: "shape",
      shape: "rect",
      color: "#000000",
      scale: 1,
      height: 1,
      opacity: 0.5,
    }),
  },
  {
    id: "text",
    label: "Text",
    make: () => ({
      kind: "text",
      text: "Your text",
      size: 0.08,
      color: "#ffffff",
      bold: true,
      bg: null,
    }),
  },
  {
    id: "title",
    label: "Title",
    make: () => ({
      kind: "text",
      text: "Title",
      size: 0.15,
      color: "#ffffff",
      bold: true,
      bg: null,
      y: 0.4,
    }),
  },
  {
    id: "caption",
    label: "Caption",
    make: () => ({
      kind: "text",
      text: "Caption",
      size: 0.05,
      color: "#ffffff",
      bold: false,
      bg: "#000000",
      y: 0.86,
    }),
  },
];

export function newTemplate(
  id: string,
  start: number,
  duration: number,
  frameAspect: number
): Overlay | null {
  const t = TEMPLATES.find(x => x.id === id);
  if (!t) return null;
  return {
    id: newId(),
    name: t.label,
    path: "",
    start,
    duration,
    x: 0.5,
    y: 0.5,
    scale: 0.3,
    opacity: 1,
    ...t.make(frameAspect),
  };
}

/** A tiny picture of a template on a 16:9 frame, for the media pool. */
export function templatePreview(t: Template) {
  const o = { x: 0.5, y: 0.5, scale: 0.3, opacity: 1, ...t.make(16 / 9) };
  const style: Partial<CSSStyleDeclaration> = {
    left: `${o.x * 100}%`,
    top: `${o.y * 100}%`,
    opacity: String(o.opacity),
  };
  let child: HTMLElement;
  if (o.kind === "text") {
    child = h("span", { class: "tpl-text" }, o.text ?? "");
    Object.assign(style, {
      fontSize: `${Math.max(5, (o.size ?? 0.08) * 36)}px`,
      fontWeight: o.bold ? "700" : "500",
      color: o.color ?? "#ffffff",
      background: o.bg ?? "transparent",
    });
  } else {
    child = h("span", { class: "tpl-shape" });
    Object.assign(style, {
      width: `${o.scale * 100}%`,
      height: `${(o.height ?? o.scale) * 100}%`,
      background: o.color ?? "#ffffff",
      borderRadius: o.shape === "ellipse" ? "50%" : "1px",
    });
  }
  Object.assign(child.style, style);
  return h("div", { class: "tpl-prev" }, child);
}

/**
 * Draws a shape or text overlay into a PNG at the export's size, so ffmpeg can lay it
 * on like any other image. Returns the PNG and its width in pixels.
 */
export async function rasterize(o: Overlay, frameW: number, frameH: number) {
  const c = document.createElement("canvas");
  if (kindOf(o) === "shape") {
    c.width = Math.max(2, Math.round(o.scale * frameW));
    c.height = Math.max(2, Math.round((o.height ?? o.scale) * frameH));
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = o.color ?? "#ffffff";
    if (o.shape === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(
        c.width / 2,
        c.height / 2,
        c.width / 2,
        c.height / 2,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    } else ctx.fillRect(0, 0, c.width, c.height);
  } else {
    const px = Math.max(4, (o.size ?? 0.08) * frameH);
    const font = `${o.bold ? 700 : 500} ${px}px ${TEXT_FONT}`;
    const text = o.text ?? "";
    await document.fonts.load(font, text).catch(() => {});
    const lines = text.split("\n");
    const ctx = c.getContext("2d")!;
    ctx.font = font;
    const tw = Math.max(1, ...lines.map(l => ctx.measureText(l).width));
    const [ex, ey] = textPad(o);
    const lineH = px * 1.2;
    c.width = Math.max(2, Math.ceil(tw + ex * px * 2));
    c.height = Math.max(2, Math.ceil(lines.length * lineH + ey * px * 2));
    // resizing the canvas resets the drawing state
    ctx.font = font;
    if (o.bg) {
      ctx.fillStyle = o.bg;
      ctx.beginPath();
      ctx.roundRect(0, 0, c.width, c.height, px * 0.18);
      ctx.fill();
    }
    ctx.fillStyle = o.color ?? "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    lines.forEach((l, i) =>
      ctx.fillText(l, c.width / 2, ey * px + lineH * (i + 0.5))
    );
  }
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, "image/png"));
  if (!blob) throw new Error("Couldn't draw an overlay");
  return { data: new Uint8Array(await blob.arrayBuffer()), w: c.width };
}
