import {
  AudioLines,
  Captions,
  Crop as CropIcon,
  Film,
  FolderOpen,
  GripVertical,
  ImagePlus,
  Info,
  Layers,
  Link2,
  Link2Off,
  Plus,
  Shapes,
  Tags,
  Trash,
  Type,
} from "lucide";

import { api, type Probe } from "../shared/api";
import {
  basename,
  dirname,
  fmt,
  fmtSize,
  h,
  icon,
  menu,
  modal,
  segmented,
  toggle,
} from "../shared/ui";
import { captionsTab } from "./captionsPanel";
import {
  ASPECTS,
  frameLayout,
  isCropped,
  noCrop,
  sameAspect,
  type Crop,
  type Edit,
  type Look,
  type Overlay,
  type Track,
} from "./edit";
import { kindName, kindOf, TEMPLATES } from "./overlays";
import { setPage } from "./pages";
import { page } from "./state";

type Ctx = {
  path: string;
  probe: Probe;
  edit: Edit;
  addTrack: () => void;
  addImage: () => void;
  addTemplate: (id: string) => void;
  /** what's being cropped in the preview: an overlay's id, "video", or nothing */
  cropping: string | null;
  setCropping: (target: string | null) => void;
  showInfo: () => void;
  showMetadata: () => void;
};

export type InspectorTab = "video" | "image" | "audio";
type Tab = InspectorTab;
let activeTab: Tab = "video";

/** Switch tabs from outside, like "Show in Inspector" in a right-click menu. */
export function setInspectorTab(tab: Tab) {
  activeTab = tab;
}

const kv = (k: string, v: string) =>
  h(
    "div",
    { class: "kv" },
    h("span", { class: "dim" }, k),
    h("span", { title: v }, v)
  );

function trackCard(t: Track, n: number, e: Edit) {
  const setGain = (db: number) => {
    t.gainDb = Math.round(Math.min(Math.max(db, -30), 12) * 10) / 10;
    e.onChange();
  };
  const flag = (
    label: string | Node,
    on: boolean,
    cls: string,
    tip: string,
    patch: Partial<Track>
  ) =>
    h(
      "button",
      {
        class: `tl-flag ${cls}${on ? " on" : ""}`,
        "data-tip": tip,
        onclick: () => e.updateTrack(t.id, patch),
      },
      label
    );

  return h(
    "div",
    { class: "track-card", "data-track": t.id },
    h(
      "div",
      { class: "track-card-head" },
      h("span", { class: "tl-tag" }, `A${n}`),
      h("input", {
        class: "input input-ghost",
        value: t.name,
        spellcheck: "false",
        onchange: (ev: Event) =>
          e.updateTrack(t.id, {
            name: (ev.target as HTMLInputElement).value.trim() || t.name,
          }),
      }),
      flag(
        icon(t.linked ? Link2 : Link2Off, 12),
        t.linked,
        "link",
        t.linked ? "Linked to the video" : "Not linked",
        { linked: !t.linked }
      ),
      flag("M", t.muted, "mute", "Mute track", { muted: !t.muted }),
      flag("S", t.solo, "solo", "Solo (preview only)", { solo: !t.solo })
    ),
    h(
      "div",
      { class: "gain-row" },
      h("span", { class: "dim small label-w" }, "Volume"),
      h("input", {
        class: "range",
        type: "range",
        min: "-30",
        max: "12",
        step: "0.1",
        value: String(t.gainDb),
        onpointerdown: () => e.checkpoint(),
        oninput: (ev: Event) => setGain(+(ev.target as HTMLInputElement).value),
        ondblclick: () => e.updateTrack(t.id, { gainDb: 0 }),
      }),
      h(
        "label",
        { class: "num-input" },
        h("input", {
          type: "number",
          step: "0.5",
          min: "-30",
          max: "12",
          value: t.gainDb.toFixed(1),
          onchange: (ev: Event) => {
            const v = parseFloat((ev.target as HTMLInputElement).value);
            if (isFinite(v))
              e.updateTrack(t.id, {
                gainDb: Math.round(Math.min(Math.max(v, -30), 12) * 10) / 10,
              });
          },
        }),
        h("span", { class: "dim" }, "dB")
      )
    ),
    t.kind === "file"
      ? h(
          "div",
          { class: "gain-row" },
          h("span", { class: "dim small label-w" }, "Starts at"),
          h(
            "label",
            { class: "num-input wide" },
            h("input", {
              type: "number",
              step: "0.1",
              value: t.offset.toFixed(2),
              onchange: (ev: Event) => {
                const v = parseFloat((ev.target as HTMLInputElement).value);
                if (isFinite(v)) e.updateTrack(t.id, { offset: v });
              },
            }),
            h("span", { class: "dim" }, "s")
          ),
          h("div", { class: "spacer" }),
          h(
            "button",
            {
              class: "icon-btn sm",
              "data-tip": "Show file",
              onclick: () => api.reveal(t.path),
            },
            icon(FolderOpen, 14)
          ),
          h(
            "button",
            {
              class: "icon-btn sm danger",
              "data-tip": "Remove track",
              onclick: () => e.removeTrack(t.id),
            },
            icon(Trash, 14)
          )
        )
      : null,
    h(
      "div",
      { class: "track-sub dim small", title: t.path },
      t.kind === "file"
        ? `${basename(t.path)} · ${fmt(t.duration, false)}`
        : `${t.codec.toUpperCase()} · from the video`
    )
  );
}

/** A slider with a number box. Shown as value * k (so 0.5 can read as 50%). */
export function sliderRow(
  e: Edit,
  label: string,
  value: number,
  opts: { min: number; max: number; step: number; unit: string; k?: number },
  set: (v: number) => void,
  commit: (v: number) => void
) {
  const k = opts.k ?? 1;
  const clampV = (v: number) => Math.min(Math.max(v, opts.min), opts.max);
  return h(
    "div",
    { class: "gain-row" },
    h("span", { class: "dim small label-w" }, label),
    h("input", {
      class: "range",
      type: "range",
      min: String(opts.min),
      max: String(opts.max),
      step: String(opts.step),
      value: String(value * k),
      onpointerdown: () => e.checkpoint(),
      oninput: (ev: Event) => {
        set(+(ev.target as HTMLInputElement).value / k);
        e.onChange();
      },
    }),
    h(
      "label",
      { class: "num-input" },
      h("input", {
        type: "number",
        step: String(opts.step),
        min: String(opts.min),
        max: String(opts.max),
        value: String(Math.round(value * k * 10) / 10),
        onchange: (ev: Event) => {
          const v = parseFloat((ev.target as HTMLInputElement).value);
          if (isFinite(v)) commit(clampV(v) / k);
        },
      }),
      h("span", { class: "dim" }, opts.unit)
    )
  );
}

/** Saves an undo step on the first change of a live edit (typing, picking a color). */
export function once(e: Edit) {
  let done = false;
  return () => {
    if (!done) e.checkpoint();
    done = true;
  };
}

const SWATCHES = [
  "#000000",
  "#ffffff",
  "#ff3b30",
  "#ffcc00",
  "#34c759",
  "#0a84ff",
];

/** A few quick colors and a picker. `none` adds an off swatch (for text boxes). */
export function colorRow(
  e: Edit,
  label: string,
  value: string | null,
  live: (v: string) => void,
  commit: (v: string | null) => void,
  none = false
) {
  const start = once(e);
  const same = (a: string | null, b: string | null) =>
    (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  return h(
    "div",
    { class: "gain-row" },
    h("span", { class: "dim small label-w" }, label),
    h(
      "div",
      { class: "color-row" },
      none
        ? h("button", {
            class: `color-chip none${value == null ? " active" : ""}`,
            "data-tip": "None",
            onclick: () => commit(null),
          })
        : null,
      ...SWATCHES.map(c =>
        h("button", {
          class: `color-chip${same(c, value) ? " active" : ""}`,
          style: `background:${c}`,
          "data-tip": c,
          onclick: () => commit(c),
        })
      ),
      h("input", {
        class: `color-chip picker${value && !SWATCHES.some(c => same(c, value)) ? " active" : ""}`,
        type: "color",
        "data-tip": "Pick a color",
        value: value ?? "#000000",
        oninput: (ev: Event) => {
          start();
          live((ev.target as HTMLInputElement).value);
          e.onChange();
        },
      })
    )
  );
}

/** Left/right/top/bottom crop sliders. Opposite sides can't eat more than 90% between them. */
function cropRows(
  e: Edit,
  crop: Crop,
  live: (c: Crop) => void,
  commit: (c: Crop) => void
) {
  const side = (label: string, key: keyof Crop, other: keyof Crop) => {
    const fix = (v: number) => ({
      ...crop,
      [key]: Math.round(Math.min(v, 0.9 - crop[other]) * 1000) / 1000,
    });
    return sliderRow(
      e,
      label,
      crop[key],
      { min: 0, max: 90, step: 0.5, unit: "%", k: 100 },
      v => {
        crop = fix(v);
        live(crop);
      },
      v => commit(fix(v))
    );
  };
  return [
    side("Left", "l", "r"),
    side("Right", "r", "l"),
    side("Top", "t", "b"),
    side("Bottom", "b", "t"),
  ];
}

/** Switches the preview to dragging the crop around, and back. */
const cropButton = (ctx: Ctx, target: string) => {
  const on = ctx.cropping === target;
  return h(
    "button",
    {
      class: `btn btn-${on ? "primary" : "secondary"} btn-sm btn-block`,
      "data-key": "C",
      onclick: () => ctx.setCropping(on ? null : target),
    },
    icon(CropIcon, 14),
    on ? "Done cropping" : "Crop in preview"
  );
};

function overlayCard(o: Overlay, n: number, e: Edit, ctx: Ctx) {
  const set = (patch: Partial<Overlay>) => e.updateOverlay(o.id, patch);
  const kind = kindOf(o);
  const secs = (tip: string, value: number, apply: (v: number) => void) =>
    h(
      "label",
      { class: "num-input wide", "data-tip": tip },
      h("input", {
        type: "number",
        step: "0.1",
        min: "0",
        value: value.toFixed(2),
        onchange: (ev: Event) => {
          const v = parseFloat((ev.target as HTMLInputElement).value);
          if (isFinite(v) && v >= 0) apply(Math.round(v * 1000) / 1000);
        },
      }),
      h("span", { class: "dim" }, "s")
    );
  return h(
    "div",
    { class: "track-card", "data-track": o.id },
    h(
      "div",
      { class: "track-card-head" },
      h("span", { class: "tl-tag" }, `V${n}`),
      h("input", {
        class: "input input-ghost",
        value: o.name,
        spellcheck: "false",
        onchange: (ev: Event) =>
          set({ name: (ev.target as HTMLInputElement).value.trim() || o.name }),
      }),
      kind === "image" &&
        h(
          "button",
          {
            class: "icon-btn sm",
            "data-tip": "Show file",
            onclick: () => api.reveal(o.path),
          },
          icon(FolderOpen, 14)
        ),
      h(
        "button",
        {
          class: "icon-btn sm danger",
          "data-tip": `Delete ${kindName(o)}`,
          onclick: () => e.removeItems([o.id]),
        },
        icon(Trash, 14)
      )
    ),
    kind === "text" &&
      h(
        "textarea",
        {
          class: "input text-input",
          rows: "2",
          spellcheck: "false",
          placeholder: "Type something",
          oninput: (() => {
            const start = once(e);
            return (ev: Event) => {
              start();
              o.text = (ev.target as HTMLTextAreaElement).value;
              e.onChange();
            };
          })(),
        },
        o.text ?? ""
      ),
    kind === "text" &&
      sliderRow(
        e,
        "Size",
        o.size ?? 0.08,
        { min: 1, max: 50, step: 0.5, unit: "%", k: 100 },
        v => (o.size = v),
        v => set({ size: v })
      ),
    kind === "shape" &&
      segmented<NonNullable<Overlay["shape"]>>(
        [
          { label: "Rectangle", value: "rect" },
          { label: "Ellipse", value: "ellipse" },
        ],
        o.shape ?? "rect",
        shape => set({ shape })
      ),
    kind !== "text" &&
      sliderRow(
        e,
        kind === "shape" ? "Width" : "Size",
        o.scale,
        { min: 1, max: 300, step: 1, unit: "%", k: 100 },
        v => (o.scale = v),
        v => set({ scale: v })
      ),
    kind === "shape" &&
      sliderRow(
        e,
        "Height",
        o.height ?? o.scale,
        { min: 0.5, max: 300, step: 0.5, unit: "%", k: 100 },
        v => (o.height = v),
        v => set({ height: v })
      ),
    kind !== "image" &&
      colorRow(
        e,
        "Color",
        o.color ?? "#ffffff",
        v => (o.color = v),
        v => set({ color: v ?? "#ffffff" })
      ),
    kind === "text" &&
      colorRow(
        e,
        "Box",
        o.bg ?? null,
        v => (o.bg = v),
        v => set({ bg: v }),
        true
      ),
    kind === "text" &&
      h(
        "div",
        { class: "props-inline" },
        h("span", {}, "Bold"),
        toggle(!!o.bold, bold => set({ bold }))
      ),
    sliderRow(
      e,
      "Opacity",
      o.opacity,
      { min: 0, max: 100, step: 1, unit: "%", k: 100 },
      v => (o.opacity = v),
      v => set({ opacity: v })
    ),
    sliderRow(
      e,
      "Across",
      o.x,
      { min: 0, max: 100, step: 0.5, unit: "%", k: 100 },
      v => (o.x = v),
      v => set({ x: v })
    ),
    sliderRow(
      e,
      "Down",
      o.y,
      { min: 0, max: 100, step: 0.5, unit: "%", k: 100 },
      v => (o.y = v),
      v => set({ y: v })
    ),
    sliderRow(
      e,
      "Rotate",
      o.rotate ?? 0,
      { min: -180, max: 180, step: 1, unit: "°" },
      v => (o.rotate = v),
      v => set({ rotate: v })
    ),
    kind === "image" &&
      h(
        "div",
        { class: "props-inline" },
        h("span", {}, "Flip horizontally"),
        toggle(!!o.flip, flip => set({ flip }))
      ),
    kind === "image" &&
      h(
        "div",
        { class: "props-label row-between" },
        "Crop",
        isCropped(o.crop) &&
          h(
            "button",
            {
              class: "link-btn",
              onclick: () => set({ crop: undefined }),
            },
            "Reset"
          )
      ),
    ...(kind === "image"
      ? cropRows(
          e,
          o.crop ?? noCrop(),
          c => (o.crop = c),
          c => set({ crop: c })
        )
      : []),
    kind === "image" && cropButton(ctx, o.id),
    h(
      "div",
      { class: "gain-row" },
      h("span", { class: "dim small label-w" }, "From"),
      secs("Starts at", o.start, v =>
        set({ start: Math.min(v, e.duration - 0.1) })
      ),
      h("span", { class: "dim small" }, "for"),
      secs("Length", o.duration, v => set({ duration: Math.max(0.1, v) }))
    ),
    h(
      "div",
      { class: "track-sub dim small", title: o.path },
      `${kind === "image" ? basename(o.path) : o.shape === "ellipse" ? "Ellipse" : kind === "shape" ? "Rectangle" : "Text"} · ${fmt(o.start, false)} – ${fmt(o.start + o.duration, false)}`
    )
  );
}

/** One button per aspect ratio, each with a little box of its shape. */
function ratioGrid(e: Edit, videoAspect: number) {
  return h(
    "div",
    { class: "ratio-grid" },
    ...ASPECTS.map(a => {
      const r = a.value ?? videoAspect;
      const w = r >= 1 ? 20 : 20 * r;
      const hgt = r >= 1 ? 20 / r : 20;
      return h(
        "button",
        {
          class: `ratio-btn${sameAspect(a.value, e.look.aspect) ? " active" : ""}`,
          "data-tip": a.hint ?? "Same shape as the video",
          onclick: () => e.setLook({ aspect: a.value, panX: 0.5, panY: 0.5 }),
        },
        h(
          "span",
          { class: "ratio-box" },
          h("span", {
            class: `ratio-shape${a.value == null ? " dashed" : ""}`,
            style: `width:${w}px;height:${hgt}px`,
          })
        ),
        h("span", {}, a.label)
      );
    })
  );
}

/** Slide cards from where they were to where they are now, so reordering doesn't just snap. */
function animateMoves(el: HTMLElement, before: Map<string, DOMRect>) {
  for (const card of el.querySelectorAll<HTMLElement>("[data-track]")) {
    const old = before.get(card.dataset.track!);
    if (!old) continue;
    const dy = old.top - card.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) continue;
    card.animate(
      [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
      { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" }
    );
  }
}

export function renderProps(el: HTMLElement, ctx: Ctx) {
  const { edit: e } = ctx;
  // the Captions page has its own panel here
  if (page === "captions") {
    const scroll = el.scrollTop;
    el.replaceChildren(
      h(
        "div",
        {
          class: "props-title",
          "data-tip": "Drag to move the panel to the other side",
        },
        icon(GripVertical, 14),
        "Captions"
      ),
      ...captionsTab(e)
    );
    el.scrollTop = scroll;
    return;
  }
  const look = e.look;
  const selAudio = e.tracks.filter(t => e.isSelected(t.id));
  const selImages = e.overlays.filter(o => e.isSelected(o.id));
  const has: Record<Tab, boolean> = {
    video: e.isSelected("video"),
    image: selImages.length > 0,
    audio: selAudio.length > 0,
  };
  if (!has[activeTab])
    activeTab =
      (["video", "image", "audio"] as Tab[]).find(t => has[t]) ?? "video";
  const nothing = !has.video && !has.image && !has.audio;
  const sideways = (deg: number) =>
    Math.abs((((deg % 180) + 180) % 180) - 90) < 1;
  let videoAspect = ctx.probe.height
    ? ctx.probe.width / ctx.probe.height
    : 16 / 9;
  if (sideways(ctx.probe.rotation ?? 0) !== sideways(look.rotate))
    videoAspect = 1 / videoAspect;
  // which ways the video can be moved in the frame
  const L = frameLayout(videoAspect, 1, look);
  const pan = {
    x: Math.abs(L.w - L.vw) > 0.001,
    y: Math.abs(L.h - L.vh) > 0.001,
  };

  const before = new Map<string, DOMRect>();
  for (const card of el.querySelectorAll<HTMLElement>("[data-track]"))
    before.set(card.dataset.track!, card.getBoundingClientRect());
  const scroll = el.scrollTop;

  const tab = (id: Tab, ic: typeof Film, label: string) =>
    h(
      "button",
      {
        class: `insp-tab${activeTab === id && !nothing ? " active" : ""}`,
        disabled: !has[id],
        onclick: () => {
          activeTab = id;
          renderProps(el, ctx);
        },
      },
      icon(ic, 16),
      h("span", {}, label)
    );

  const videoTab = () => [
    h(
      "section",
      { class: "props-section" },
      h(
        "div",
        { class: "props-heading" },
        "Transform",
        h(
          "button",
          {
            class: "icon-btn sm",
            "data-tip": "Clip info",
            "data-key": "Ctrl I",
            onclick: ctx.showInfo,
          },
          icon(Info, 15)
        )
      ),
      h("div", { class: "props-label" }, "Rotate"),
      segmented<Look["rotate"]>(
        [
          { label: "0°", value: 0 },
          { label: "90°", value: 90 },
          { label: "180°", value: 180 },
          { label: "270°", value: 270 },
        ],
        look.rotate,
        rotate => e.setLook({ rotate })
      ),
      h(
        "div",
        { class: "props-inline" },
        h("span", {}, "Flip horizontally"),
        toggle(look.flip, flip => e.setLook({ flip }))
      )
    ),
    h(
      "section",
      { class: "props-section" },
      h(
        "div",
        { class: "props-heading" },
        "Crop",
        isCropped(look.crop) &&
          h(
            "button",
            {
              class: "link-btn",
              onclick: () => e.setLook({ crop: noCrop() }),
            },
            "Reset"
          )
      ),
      ...cropRows(
        e,
        look.crop,
        c => (look.crop = c),
        crop => e.setLook({ crop })
      ),
      cropButton(ctx, "video")
    ),
    h(
      "section",
      { class: "props-section" },
      h("div", { class: "props-heading" }, "Frame"),
      ratioGrid(e, videoAspect),
      look.aspect != null &&
        segmented<Look["fit"]>(
          [
            { label: "Fit · whole video", value: "fit" },
            { label: "Fill · cut edges", value: "fill" },
          ],
          look.fit,
          fit => e.setLook({ fit, panX: 0.5, panY: 0.5 })
        ),
      pan.x &&
        sliderRow(
          e,
          "Across",
          look.panX,
          { min: 0, max: 100, step: 0.5, unit: "%", k: 100 },
          v => (look.panX = v),
          v => e.setLook({ panX: v })
        ),
      pan.y &&
        sliderRow(
          e,
          "Down",
          look.panY,
          { min: 0, max: 100, step: 0.5, unit: "%", k: 100 },
          v => (look.panY = v),
          v => e.setLook({ panY: v })
        ),
      look.aspect != null &&
        look.fit === "fit" &&
        colorRow(
          e,
          "Bars",
          look.bg,
          v => (look.bg = v),
          v => e.setLook({ bg: v ?? "#000000" })
        ),
      h(
        "div",
        { class: "form-hint" },
        look.aspect == null
          ? "Pick a shape to make a vertical or square version. Crop and reshaping re-encode the export."
          : "Drag the video in the preview to move it around in the frame."
      )
    ),
    h(
      "section",
      { class: "props-section" },
      h("div", { class: "props-heading" }, "Metadata"),
      h(
        "div",
        { class: "form-hint" },
        e.meta.strip
          ? "All tags will be left out of exports."
          : Object.keys(e.meta.tags).length
            ? `${Object.keys(e.meta.tags).length} changed, applied when you export.`
            : "Title, date, location, device and more."
      ),
      h(
        "button",
        {
          class: "btn btn-secondary btn-sm btn-block",
          "data-key": "Ctrl Shift M",
          onclick: ctx.showMetadata,
        },
        icon(Tags, 14),
        "Edit metadata"
      )
    ),
  ];

  const audioTab = () => [
    h(
      "div",
      { class: "track-list" },
      ...selAudio.map(t => trackCard(t, e.tracks.indexOf(t) + 1, e))
    ),
    h(
      "button",
      { class: "btn btn-secondary btn-sm btn-block", onclick: ctx.addTrack },
      icon(Plus, 14),
      "Add audio track"
    ),
    h(
      "div",
      { class: "form-hint" },
      "Drag the line inside a track to change its volume, double-click to reset. Mute leaves a track out of the export; solo is just for listening."
    ),
  ];

  const addShape = h(
    "button",
    {
      class: "btn btn-secondary btn-sm",
      onclick: () =>
        menu(
          addShape,
          TEMPLATES.map(t => ({
            label: t.label,
            icon: t.make(1).kind === "text" ? Type : Shapes,
            run: () => ctx.addTemplate(t.id),
          }))
        ),
    },
    icon(Shapes, 14),
    "Shape or text"
  );
  const imageTab = () => [
    h(
      "div",
      { class: "track-list" },
      ...selImages.map(o => overlayCard(o, e.overlays.indexOf(o) + 2, e, ctx))
    ),
    h(
      "div",
      { class: "btn-pair" },
      h(
        "button",
        { class: "btn btn-secondary btn-sm", onclick: ctx.addImage },
        icon(ImagePlus, 14),
        "Image"
      ),
      addShape
    ),
    h(
      "div",
      { class: "form-hint" },
      "Drag an overlay in the preview to move it (it snaps to the middle), or drag its corner to resize. Overlays are baked in when re-encoding."
    ),
  ];

  el.replaceChildren(
    h(
      "div",
      {
        class: "props-title",
        "data-tip": "Drag to move the inspector to the other side",
      },
      icon(GripVertical, 14),
      "Inspector"
    ),
    h(
      "div",
      { class: "insp-tabs" },
      tab("video", Film, "Video"),
      tab("image", Layers, "Overlay"),
      tab("audio", AudioLines, "Audio")
    ),
    ...(nothing && e.isSelected("captions")
      ? [
          h(
            "div",
            { class: "insp-empty" },
            "Captions get styled and fixed on their own page."
          ),
          h(
            "button",
            {
              class: "btn btn-secondary btn-sm btn-block",
              onclick: () => setPage("captions"),
            },
            icon(Captions, 14),
            "Open the Captions page"
          ),
        ]
      : nothing
        ? [
            h(
              "div",
              { class: "insp-empty" },
              "Select a clip in the timeline to see its properties.",
              h(
                "div",
                { class: "dim small" },
                "Linked tracks get selected together with the video. Ctrl-click to add to the selection."
              )
            ),
            h(
              "button",
              {
                class: "btn btn-secondary btn-sm btn-block",
                onclick: ctx.addTrack,
              },
              icon(Plus, 14),
              "Add audio track"
            ),
          ]
        : activeTab === "video"
          ? videoTab()
          : activeTab === "image"
            ? imageTab()
            : audioTab())
  );
  el.scrollTop = scroll;
  animateMoves(el, before);
}

export function showClipInfo(
  path: string,
  probe: Probe,
  tracks: Track[],
  editMetadata: () => void
) {
  const rotation = ((-probe.rotation % 360) + 360) % 360;
  const body = h(
    "div",
    { class: "clip-info" },
    h(
      "div",
      { class: "kv-grid" },
      kv("File", basename(path)),
      kv("Folder", dirname(path)),
      probe.container
        ? kv("Container", probe.container.split(",")[0].toUpperCase())
        : null,
      probe.size ? kv("Size", fmtSize(probe.size)) : null,
      kv("Length", fmt(probe.duration))
    ),
    h("div", { class: "props-label" }, "Video"),
    h(
      "div",
      { class: "kv-grid" },
      probe.width ? kv("Resolution", `${probe.width}×${probe.height}`) : null,
      probe.fps ? kv("Frame rate", `${+probe.fps.toFixed(3)} fps`) : null,
      probe.vcodec ? kv("Codec", probe.vcodec.toUpperCase()) : null,
      rotation ? kv("Rotation", `${rotation}°`) : null
    ),
    h(
      "div",
      { class: "props-label" },
      `Audio · ${probe.audio.length} ${probe.audio.length === 1 ? "track" : "tracks"}`
    ),
    h(
      "div",
      { class: "kv-grid" },
      ...(probe.audio.length
        ? probe.audio.map((a, i) =>
            kv(
              tracks.find(t => t.kind === "source" && t.index === i)?.name ??
                `Track ${i + 1}`,
              `${a.codec.toUpperCase()} · ${a.channels === 1 ? "mono" : a.channels === 2 ? "stereo" : `${a.channels} ch`}`
            )
          )
        : [h("span", { class: "dim" }, "No audio")])
    ),
    h(
      "div",
      { class: "modal-foot" },
      h(
        "button",
        { class: "btn btn-secondary", onclick: () => api.reveal(path) },
        icon(FolderOpen, 15),
        "Show in folder"
      ),
      h(
        "button",
        {
          class: "btn btn-primary",
          onclick: () => {
            close();
            editMetadata();
          },
        },
        icon(Tags, 15),
        "Edit metadata"
      )
    )
  );
  const { close } = modal("Clip info", body);
}
