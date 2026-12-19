import { api } from "../shared/api";
import { h } from "../shared/ui";
import type { Edit } from "./edit";
import { TEXT_FONT } from "./overlays";

/** One spoken word, in source seconds. `sp` is the speaker's id, `br` starts a new caption. */
export type CapWord = {
  w: string;
  s: number;
  e: number;
  sp?: number;
  br?: boolean;
};

export type Speaker = { id: number; name: string; color: string };

export type CaptionStyle = {
  /** a font family, "" for the app's own */
  font: string;
  /** text size as a fraction of the frame height */
  size: number;
  weight: number;
  caps: boolean;
  color: string;
  /** use the speaker's color instead of `color` when there is one */
  bySpeaker: boolean;
  /** outline width as a fraction of the text size */
  outline: number;
  outlineColor: string;
  /** 0..1 */
  shadow: number;
  box: "none" | "line" | "block";
  boxColor: string;
  boxOpacity: number;
  /** how the word being said right now stands out */
  spoken: "none" | "color" | "box" | "pop";
  spokenColor: string;
  /** words that haven't been said yet */
  upcoming: "show" | "dim" | "hide";
  enter: "none" | "fade" | "pop" | "slide";
  /** center of the newest caption, as fractions of the frame */
  x: number;
  y: number;
  /** widest a line can get, as a fraction of the frame width */
  width: number;
  maxWords: number;
  lines: number;
  /** different speakers' captions stack up instead of replacing each other */
  stack: boolean;
  maxStack: number;
};

export type Captions = {
  words: CapWord[];
  speakers: Speaker[];
  style: CaptionStyle;
  lang?: string;
};

/** A caption as shown: words[i..j) */
export type Cue = {
  i: number;
  j: number;
  start: number;
  end: number;
  /** when it leaves the screen */
  until: number;
  /** speaker id, 0 for nobody */
  sp: number;
  text: string;
};

export const FONTS: { label: string; value: string }[] = [
  { label: "Google Sans Flex", value: "" },
  { label: "Segoe UI", value: "Segoe UI" },
  { label: "Arial", value: "Arial" },
  { label: "Arial Black", value: "Arial Black" },
  { label: "Impact", value: "Impact" },
  { label: "Verdana", value: "Verdana" },
  { label: "Trebuchet MS", value: "Trebuchet MS" },
  { label: "Georgia", value: "Georgia" },
  { label: "Comic Sans MS", value: "Comic Sans MS" },
  { label: "Consolas", value: "Consolas" },
];

const BASE: CaptionStyle = {
  font: "",
  size: 0.055,
  weight: 650,
  caps: false,
  color: "#ffffff",
  bySpeaker: true,
  outline: 0.12,
  outlineColor: "#000000",
  shadow: 0.4,
  box: "none",
  boxColor: "#000000",
  boxOpacity: 0.6,
  spoken: "none",
  spokenColor: "#ffd60a",
  upcoming: "show",
  enter: "fade",
  x: 0.5,
  y: 0.86,
  width: 0.84,
  maxWords: 7,
  lines: 2,
  stack: true,
  maxStack: 2,
};

export const PRESETS: {
  id: string;
  label: string;
  style: Partial<CaptionStyle>;
}[] = [
  { id: "clean", label: "Clean", style: {} },
  {
    id: "boxed",
    label: "Boxed",
    style: {
      weight: 500,
      size: 0.05,
      outline: 0,
      shadow: 0,
      box: "line",
      boxOpacity: 0.65,
      maxWords: 9,
    },
  },
  {
    id: "punchy",
    label: "Punchy",
    style: {
      weight: 900,
      caps: true,
      size: 0.075,
      outline: 0.16,
      shadow: 0.5,
      spoken: "pop",
      enter: "pop",
      maxWords: 3,
      lines: 1,
    },
  },
  {
    id: "singalong",
    label: "Sing-along",
    style: {
      weight: 750,
      upcoming: "dim",
      spoken: "color",
      spokenColor: "#64d2ff",
      maxWords: 6,
    },
  },
  {
    id: "words",
    label: "Word by word",
    style: {
      weight: 800,
      caps: true,
      size: 0.07,
      upcoming: "hide",
      spoken: "box",
      spokenColor: "#7c5cff",
      enter: "none",
      maxWords: 4,
      lines: 1,
    },
  },
  {
    id: "subtle",
    label: "Subtle",
    style: {
      weight: 500,
      size: 0.042,
      color: "#f2f2f2",
      outline: 0,
      shadow: 0.9,
      maxWords: 10,
    },
  },
  {
    id: "chat",
    label: "Conversation",
    style: {
      weight: 600,
      size: 0.045,
      outline: 0,
      shadow: 0,
      box: "block",
      boxOpacity: 0.55,
      enter: "slide",
      maxWords: 8,
      maxStack: 3,
    },
  },
];

/** A preset's look, keeping where the captions sit. */
export function presetStyle(id: string, keep: CaptionStyle): CaptionStyle {
  const p = PRESETS.find(x => x.id === id) ?? PRESETS[0];
  return { ...BASE, ...p.style, x: keep.x, y: keep.y };
}

export function isPreset(style: CaptionStyle, id: string) {
  const want = presetStyle(id, style);
  return (Object.keys(want) as (keyof CaptionStyle)[]).every(
    k => want[k] === style[k]
  );
}

export const SPEAKER_COLORS = [
  "#ffd60a",
  "#64d2ff",
  "#ff9f0a",
  "#30d158",
  "#ff6b9a",
  "#bf5af2",
  "#ff453a",
  "#5ac8fa",
];

export function newSpeaker(list: Speaker[], id?: number): Speaker {
  const n = id ?? Math.max(0, ...list.map(s => s.id)) + 1;
  return {
    id: n,
    name: `Speaker ${n}`,
    color: SPEAKER_COLORS[(n - 1) % SPEAKER_COLORS.length],
  };
}

export const newCaptions = (words: CapWord[], lang?: string): Captions => ({
  words,
  speakers: [],
  style: { ...BASE },
  lang,
});

// ---- cues: the words grouped into captions, following the style's limits

const SENTENCE = /[.!?…。！？]["'”’)\]]*$/;
const PAUSE = /[,;:،、，]["'”’)\]]*$/;
/** a pause this long (seconds) always starts a new caption */
const GAP = 0.7;
/** how long a caption stays up after its last word when nothing replaces it */
const HOLD = 0.6;
const STACK_HOLD = 1.5;

// scripts written without spaces between words
const NO_SPACE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]/;
const spaced = (a: string, b: string) =>
  !(NO_SPACE.test(a.slice(-1)) && NO_SPACE.test(b[0] ?? ""));

export function joinWords(words: string[]) {
  return words.reduce(
    (out, w, i) => (i && spaced(words[i - 1], w) ? `${out} ${w}` : out + w),
    ""
  );
}

const memo = new WeakMap<CapWord[], { key: string; cues: Cue[] }>();

export function cuesOf(c: Captions): Cue[] {
  const st = c.style;
  const key = `${st.maxWords}|${st.stack}`;
  const hit = memo.get(c.words);
  if (hit?.key === key) return hit.cues;
  const cues = buildCues(c.words, st);
  memo.set(c.words, { key, cues });
  return cues;
}

function buildCues(words: CapWord[], st: CaptionStyle) {
  const out: Cue[] = [];
  let i = 0;
  const close = (j: number) => {
    if (j <= i) return;
    out.push({
      i,
      j,
      start: words[i].s,
      end: Math.max(words[j - 1].e, words[i].s + 0.05),
      until: 0,
      sp: words[i].sp ?? 0,
      text: joinWords(words.slice(i, j).map(w => w.w)),
    });
    i = j;
  };
  for (let k = 1; k < words.length; k++) {
    const w = words[k];
    const prev = words[k - 1];
    const n = k - i;
    if (
      w.br ||
      (w.sp ?? 0) !== (words[i].sp ?? 0) ||
      n >= st.maxWords ||
      w.s - prev.e > GAP ||
      SENTENCE.test(prev.w) ||
      (PAUSE.test(prev.w) && n >= st.maxWords * 0.6)
    )
      close(k);
  }
  close(words.length);
  // a caption stays up until the next one (from the same speaker, when they stack) takes over
  out.forEach((c, k) => {
    let next = Infinity;
    for (let m = k + 1; m < out.length; m++) {
      if (!st.stack || out[m].sp === c.sp) {
        next = out[m].start;
        break;
      }
      if (out[m].start > c.end + STACK_HOLD) break;
    }
    c.until = Math.max(
      c.start + 0.05,
      Math.min(next, c.end + (st.stack ? STACK_HOLD : HOLD))
    );
  });
  return out;
}

/** Index of the caption at t (being said, or still on screen), or -1. */
export function cueAt(cues: Cue[], t: number) {
  let lo = 0;
  let hi = cues.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 && t < cues[found].until ? found : -1;
}

// ---- editing: every change makes a new words list, so undo can keep the old one

/** Replace a caption's text, spreading its time over the new words by their length. */
export function setCueText(c: Captions, cue: Cue, text: string): CapWord[] {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  const total = parts.reduce((n, w) => n + w.length + 1, 0);
  const span = cue.end - cue.start;
  let at = cue.start;
  const sp = cue.sp || undefined;
  const fresh = parts.map((w, k) => {
    const len = ((w.length + 1) / total) * span;
    const word: CapWord = { w, s: r3(at), e: r3(at + len), sp };
    if (k === 0) word.br = true;
    at += len;
    return word;
  });
  return withBreakAfter(
    [...c.words.slice(0, cue.i), ...fresh, ...c.words.slice(cue.j)],
    cue.i + fresh.length
  );
}

export function deleteCue(c: Captions, cue: Cue): CapWord[] {
  return withBreakAfter(
    [...c.words.slice(0, cue.i), ...c.words.slice(cue.j)],
    cue.i
  );
}

export function setCueSpeaker(c: Captions, cue: Cue, sp: number): CapWord[] {
  return c.words.map((w, k) =>
    k >= cue.i && k < cue.j ? { ...w, sp: sp || undefined } : w
  );
}

/** Start a new caption at the first word said at or after t. */
export function splitAt(c: Captions, cue: Cue, t: number): CapWord[] | null {
  let k = cue.i + 1;
  while (k < cue.j && c.words[k].s < t) k++;
  if (k >= cue.j) return null;
  return c.words.map((w, m) => (m === k ? { ...w, br: true } : w));
}

/** Join a caption with the one after it. */
export function mergeNext(c: Captions, cue: Cue, next: Cue): CapWord[] {
  const sp = cue.sp || undefined;
  return c.words.map((w, k) =>
    k === next.i
      ? { ...w, br: undefined, sp }
      : k > next.i && k < next.j
        ? { ...w, sp }
        : w
  );
}

/** Move a caption's start and end, stretching its words to fit. */
export function retimeCue(
  words: CapWord[],
  i: number,
  j: number,
  from: [number, number],
  to: [number, number]
): CapWord[] {
  const [a, b] = from;
  const k = (to[1] - to[0]) / Math.max(b - a, 1e-6);
  const map = (t: number) => r3(to[0] + (t - a) * k);
  return words.map((w, m) =>
    m >= i && m < j ? { ...w, s: map(w.s), e: map(w.e) } : w
  );
}

/** Put a fresh transcript in place of the words inside the ranges it covered. */
export function mergeTranscript(
  old: CapWord[],
  fresh: CapWord[],
  ranges: [number, number][]
): CapWord[] {
  const inside = (t: number) => ranges.some(([a, b]) => t >= a && t < b);
  return [...old.filter(w => !inside(w.s)), ...fresh].sort((x, y) => x.s - y.s);
}

function withBreakAfter(words: CapWord[], k: number) {
  if (k < words.length && !words[k].br) words[k] = { ...words[k], br: true };
  return words;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

// ---- subtitle files, timed to the exported video

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
function stamp(t: number, sep: string) {
  const ms = Math.round(t * 1000);
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${sep}${pad(ms % 1000, 3)}`;
}

/** The captions laid onto the kept parts, back to back like the export. */
export function outputCues(c: Captions, parts: [number, number][]) {
  const list: { a: number; b: number; text: string }[] = [];
  let at = 0;
  for (const [p0, p1] of parts) {
    for (const cue of cuesOf(c)) {
      const a = Math.max(cue.start, p0);
      const b = Math.min(cue.end, p1);
      if (b > a + 0.01)
        list.push({ a: at + a - p0, b: at + b - p0, text: cue.text });
    }
    at += p1 - p0;
  }
  return list.sort((x, y) => x.a - y.a);
}

export function subtitleFile(
  c: Captions,
  parts: [number, number][],
  kind: "srt" | "vtt"
) {
  const text = (t: string) => (c.style.caps ? t.toLocaleUpperCase() : t);
  const cues = outputCues(c, parts);
  if (kind === "vtt")
    return `WEBVTT\n\n${cues.map(x => `${stamp(x.a, ".")} --> ${stamp(x.b, ".")}\n${text(x.text)}\n`).join("\n")}`;
  return cues
    .map(
      (x, i) =>
        `${i + 1}\n${stamp(x.a, ",")} --> ${stamp(x.b, ",")}\n${text(x.text)}\n`
    )
    .join("\n");
}

// ---- what's on screen at a moment

const ENTER = 0.22;
const EXIT = 0.18;
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);
const easeOut = (p: number) => 1 - (1 - p) ** 3;
const backOut = (p: number) => 1 + 2.7 * (p - 1) ** 3 + 1.7 * (p - 1) ** 2;

type Shown = {
  cue: Cue;
  /** opacity, scale, and how far it's still sliding up (in lines) */
  a: number;
  k: number;
  dy: number;
  /** how far in it has come, which pushes older captions up */
  p: number;
  /** the word being said, or -1 */
  hi: number;
  /** words said so far */
  n: number;
};

function shownAt(c: Captions, t: number): Shown[] {
  const cues = cuesOf(c);
  const st = c.style;
  let k = cueAt(cues, t);
  if (k < 0) {
    // the newest one may have ended while an older one (another speaker's) still lingers
    let lo = 0;
    let hi = cues.length - 1;
    k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) {
        k = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
  }
  const list: Cue[] = [];
  for (let m = k; m >= 0 && cues[m].start > t - 60; m--)
    if (t < cues[m].until) list.unshift(cues[m]);
  const keep = st.stack ? Math.max(1, st.maxStack) : 1;
  return list.slice(-keep).map(cue => {
    const p = st.enter === "none" ? 1 : clamp01((t - cue.start) / ENTER);
    const q =
      st.enter === "none" || cue.until <= cue.end + 0.05
        ? 1
        : clamp01((cue.until - t) / EXIT);
    let a = 1;
    let k = 1;
    let dy = 0;
    if (st.enter === "fade") a = easeOut(p) * q;
    else if (st.enter === "pop") {
      a = clamp01(p * 3) * q;
      k = 0.7 + 0.3 * backOut(p);
    } else if (st.enter === "slide") {
      a = p * q;
      dy = (1 - easeOut(p)) * 0.6;
    }
    let n = 0;
    while (cue.i + n < cue.j && c.words[cue.i + n].s <= t) n++;
    const hi = t < cue.end && n > 0 ? cue.i + n - 1 : -1;
    return { cue, a, k, dy, p: easeOut(p), hi, n };
  });
}

const q2 = (v: number) => Math.round(v * 50) / 50;

/** Everything that changes the picture at t, so the same picture is only drawn once. */
function keyOf(c: Captions, shown: Shown[]) {
  const st = c.style;
  return shown
    .map(
      s =>
        `${s.cue.i}-${s.cue.j}:${q2(s.a)}:${q2(s.k)}:${q2(s.dy)}:${shown.length > 1 ? q2(s.p) : 1}:${st.spoken === "none" ? 0 : s.hi}:${st.upcoming === "show" ? 0 : s.n}`
    )
    .join("|");
}

// ---- drawing: the same code draws the preview and the stills burned into the export

const family = (f: string) => (f ? `"${f}", ${TEXT_FONT}` : TEXT_FONT);
const fontOf = (st: CaptionStyle, px: number) =>
  `${st.weight} ${px.toFixed(1)}px ${family(st.font)}`;

type Word = { text: string; idx: number; w: number; gap: number };
type Line = { words: Word[]; w: number };
type Block = { lines: Line[]; px: number; lineH: number; w: number; h: number };

const measurer = document.createElement("canvas").getContext("2d")!;
const layouts = new Map<string, Block>();

const lineWidth = (ws: Word[]) =>
  ws.reduce((n, w, i) => n + w.w + (i ? w.gap : 0), 0);

/** Greedy wrap, then for two lines the split that keeps them closest in length. */
function wrap(ws: Word[], maxW: number): Line[] {
  const lines: Word[][] = [[]];
  for (const w of ws) {
    const cur = lines[lines.length - 1];
    if (cur.length && lineWidth([...cur, w]) > maxW) lines.push([w]);
    else cur.push(w);
  }
  if (lines.length === 2) {
    let best = 1;
    let bestW = Infinity;
    for (let k = 1; k < ws.length; k++) {
      const m = Math.max(lineWidth(ws.slice(0, k)), lineWidth(ws.slice(k)));
      if (m <= bestW) {
        best = k;
        bestW = m;
      }
    }
    lines.splice(0, 2, ws.slice(0, best), ws.slice(best));
  }
  return lines.map(l => ({ words: l, w: lineWidth(l) }));
}

function layout(c: Captions, cue: Cue, W: number, H: number): Block {
  const st = c.style;
  const key = `${cue.i}|${cue.text}|${W}x${H}|${st.font}|${st.weight}|${st.size}|${st.caps}|${st.width}|${st.lines}|${st.outline}|${st.spoken}`;
  const hit = layouts.get(key);
  if (hit) return hit;
  const maxW = st.width * W;
  let px = Math.max(4, st.size * H);
  let lines: Line[] = [];
  // too many lines: shrink the text until it fits
  for (let tries = 0; tries < 14; tries++) {
    measurer.font = fontOf(st, px);
    // thick outlines and the popping word need a bit more room between words
    const space =
      measurer.measureText(" ").width +
      px * (st.outline * 0.5 + (st.spoken === "pop" ? 0.1 : 0));
    const ws = c.words.slice(cue.i, cue.j).map((w, k, all) => {
      const text = st.caps ? w.w.toLocaleUpperCase() : w.w;
      return {
        text,
        idx: cue.i + k,
        w: measurer.measureText(text).width,
        gap: k && spaced(all[k - 1].w, w.w) ? space : 0,
      };
    });
    lines = wrap(ws, maxW);
    if (lines.length <= Math.max(1, st.lines)) break;
    px *= 0.92;
  }
  const lineH = px * 1.22;
  const b: Block = {
    lines,
    px,
    lineH,
    w: Math.max(...lines.map(l => l.w)),
    h: lines.length * lineH,
  };
  if (layouts.size > 400) layouts.clear();
  layouts.set(key, b);
  return b;
}

function textColor(c: Captions, sp: number) {
  const who =
    c.style.bySpeaker && sp ? c.speakers.find(s => s.id === sp) : null;
  return who?.color ?? c.style.color;
}

function hexAlpha(hex: string, a: number) {
  const v = parseInt(hex.replace("#", "").padEnd(6, "0").slice(0, 6), 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}

/**
 * Draws the captions at source time t onto a W×H frame. Returns the area they cover
 * (for grabbing them in the preview), or null when nothing's showing.
 */
export function drawCaptions(
  ctx: CanvasRenderingContext2D,
  c: Captions,
  W: number,
  H: number,
  t: number,
  shown = shownAt(c, t)
) {
  if (!shown.length) return null;
  const st = c.style;
  const blocks = shown.map(s => layout(c, s.cue, W, H));
  const pads = blocks.map(b =>
    st.box === "block"
      ? [b.px * 0.45, b.px * 0.28]
      : st.box === "line"
        ? [b.px * 0.3, b.px * 0.06]
        : [0, 0]
  );
  // the newest sits at the anchor, older ones stack above it as newer ones come in
  const centers: number[] = [];
  let cy = st.y * H;
  for (let m = blocks.length - 1; m >= 0; m--) {
    if (m < blocks.length - 1) {
      const newer = blocks[m + 1];
      const gap = newer.px * 0.3;
      const lift =
        (newer.h / 2 + pads[m + 1][1] + gap + blocks[m].h / 2 + pads[m][1]) *
        shown[m + 1].p;
      cy -= lift;
    }
    centers[m] = cy;
  }
  // keep the whole stack inside the frame
  const top = Math.min(
    ...blocks.map((b, m) => centers[m] - b.h / 2 - pads[m][1])
  );
  const bottom = Math.max(
    ...blocks.map((b, m) => centers[m] + b.h / 2 + pads[m][1])
  );
  const shift =
    top < H * 0.02 ? H * 0.02 - top : bottom > H * 0.98 ? H * 0.98 - bottom : 0;

  let box: { x: number; y: number; w: number; h: number } | null = null;
  blocks.forEach((b, m) => {
    const s = shown[m];
    const [padX, padY] = pads[m];
    const cx = Math.min(Math.max(st.x * W, b.w / 2 + padX), W - b.w / 2 - padX);
    const y0 = centers[m] + shift + s.dy * b.lineH - b.h / 2;
    const area = {
      x: cx - b.w / 2 - padX,
      y: y0 - padY,
      w: b.w + padX * 2,
      h: b.h + padY * 2,
    };
    box = box
      ? {
          x: Math.min(box.x, area.x),
          y: Math.min(box.y, area.y),
          w: Math.max(box.x + box.w, area.x + area.w) - Math.min(box.x, area.x),
          h: Math.max(box.y + box.h, area.y + area.h) - Math.min(box.y, area.y),
        }
      : area;
    if (s.a <= 0.001) return;
    ctx.save();
    ctx.globalAlpha = s.a;
    if (s.k !== 1) {
      const my = y0 + b.h / 2;
      ctx.translate(cx, my);
      ctx.scale(s.k, s.k);
      ctx.translate(-cx, -my);
    }
    drawBlock(ctx, c, b, s, cx, y0, padX, padY);
    ctx.restore();
  });
  return box as { x: number; y: number; w: number; h: number } | null;
}

function drawBlock(
  ctx: CanvasRenderingContext2D,
  c: Captions,
  b: Block,
  s: Shown,
  cx: number,
  y0: number,
  padX: number,
  padY: number
) {
  const st = c.style;
  const px = b.px;
  const color = textColor(c, s.cue.sp);
  const radius = px * 0.22;
  if (st.box === "block") {
    ctx.fillStyle = hexAlpha(st.boxColor, st.boxOpacity);
    ctx.beginPath();
    ctx.roundRect(
      cx - b.w / 2 - padX,
      y0 - padY,
      b.w + padX * 2,
      b.h + padY * 2,
      radius * 1.6
    );
    ctx.fill();
  }
  ctx.font = fontOf(st, px);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  const outline = st.outline * px * 2;
  const shadow = (on: boolean) => {
    ctx.shadowColor = on ? `rgba(0,0,0,${0.75 * st.shadow})` : "transparent";
    ctx.shadowBlur = on ? px * 0.3 * st.shadow : 0;
    ctx.shadowOffsetY = on ? px * 0.06 * st.shadow : 0;
  };
  const said = s.cue.i + s.n;
  b.lines.forEach((line, li) => {
    const my = y0 + b.lineH * (li + 0.5);
    let x = cx - line.w / 2;
    if (st.box === "line") {
      ctx.fillStyle = hexAlpha(st.boxColor, st.boxOpacity);
      ctx.beginPath();
      ctx.roundRect(
        x - padX,
        my - b.lineH / 2 - padY,
        line.w + padX * 2,
        b.lineH + padY * 2,
        radius
      );
      ctx.fill();
    }
    line.words.forEach((w, k) => {
      if (k) x += w.gap;
      const wx = x;
      x += w.w;
      const ahead = w.idx >= said;
      if (ahead && st.upcoming === "hide") return;
      const spoken = w.idx === s.hi && st.spoken !== "none";
      ctx.save();
      if (ahead && st.upcoming === "dim") ctx.globalAlpha *= 0.45;
      if (spoken && st.spoken === "pop") {
        const mx = wx + w.w / 2;
        ctx.translate(mx, my);
        ctx.scale(1.14, 1.14);
        ctx.translate(-mx, -my);
      }
      if (spoken && st.spoken === "box") {
        ctx.fillStyle = st.spokenColor;
        ctx.beginPath();
        ctx.roundRect(
          wx - px * 0.14,
          my - b.lineH * 0.46,
          w.w + px * 0.28,
          b.lineH * 0.92,
          radius
        );
        ctx.fill();
      }
      const fill =
        spoken && (st.spoken === "color" || st.spoken === "pop")
          ? st.spokenColor
          : color;
      if (outline > 0) {
        shadow(st.shadow > 0);
        ctx.strokeStyle = st.outlineColor;
        ctx.lineWidth = outline;
        ctx.strokeText(w.text, wx, my);
        shadow(false);
      } else shadow(st.shadow > 0);
      ctx.fillStyle = fill;
      ctx.fillText(w.text, wx, my);
      ctx.restore();
    });
  });
}

/** Make sure the caption font is loaded before drawing stills with it. */
export const loadFont = (st: CaptionStyle) =>
  document.fonts.load(fontOf(st, 40), "Ag").catch(() => {});

// ---- export: stills for ffmpeg to lay over the video, each shown for as long as it holds

export async function captionFrames(
  c: Captions,
  parts: [number, number][],
  W: number,
  H: number,
  opts: { fps: number; progress: (p: number) => void; alive: () => boolean }
) {
  await loadFont(c.style);
  // animations are sampled at up to 30 fps; still captions become one long frame
  const step = 1 / Math.min(Math.max(opts.fps, 10), 30);
  const runs: { key: string; t: number; dur: number }[] = [];
  for (const [a, b] of parts) {
    for (let x = 0; x < b - a - 1e-6; x += step) {
      const t = a + x;
      const shown = shownAt(c, t);
      const key = shown.length ? keyOf(c, shown) : "";
      const dur = Math.min(step, b - a - x);
      const last = runs[runs.length - 1];
      if (last && (last.key === key || dur < 1e-3)) last.dur += dur;
      else runs.push({ key, t, dur });
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const files = new Map<string, string>();
  const id = Date.now().toString(36);
  const out: { path: string; dur: number }[] = [];
  for (let k = 0; k < runs.length; k++) {
    if (!opts.alive()) throw new Error("Cancelled");
    const r = runs[k];
    let path = files.get(r.key);
    if (!path) {
      ctx.clearRect(0, 0, W, H);
      if (r.key) drawCaptions(ctx, c, W, H, r.t);
      // toBlob waits for idle time, which barely comes during an export; this doesn't
      const url = canvas.toDataURL("image/png");
      const bin = atob(url.slice(url.indexOf(",") + 1));
      path = await api.writeTemp(
        `cap-${id}-${files.size}.png`,
        Uint8Array.from(bin, ch => ch.charCodeAt(0))
      );
      files.set(r.key, path);
    }
    out.push({ path, dur: r.dur });
    opts.progress((k + 1) / runs.length);
  }
  return out;
}

// ---- the preview: a canvas over the frame, and a handle to drag the captions around

export class CaptionLayer {
  readonly canvas = h("canvas", { class: "cap-canvas" }) as HTMLCanvasElement;
  readonly hit = h("div", {
    class: "cap-hit",
    hidden: true,
    "data-tip": "Drag to move the captions",
  });
  private ctx = this.canvas.getContext("2d")!;
  private key = "";
  private time = 0;

  constructor(
    private edit: Edit,
    private select: () => void
  ) {
    document.fonts.addEventListener("loadingdone", () => this.invalidate());
    this.hit.addEventListener("pointerdown", ev => this.drag(ev));
  }

  /** Size it to the frame, in css pixels. */
  place(w: number, hgt: number) {
    const dpr = devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(hgt * dpr));
    if (cw !== this.canvas.width || ch !== this.canvas.height) {
      this.canvas.width = cw;
      this.canvas.height = ch;
      this.invalidate();
    }
  }

  invalidate() {
    this.key = "";
    this.tick(this.time);
  }

  /** Redraws only when what's on screen changes. Cheap enough for every frame. */
  tick(t: number) {
    this.time = t;
    const c = this.edit.captions;
    const shown = c ? shownAt(c, t) : [];
    const sel = this.edit.isSelected("captions");
    const key = c && shown.length ? `${keyOf(c, shown)}|${sel}` : "";
    if (key === this.key) return;
    this.key = key;
    const { width: W, height: H } = this.canvas;
    this.ctx.clearRect(0, 0, W, H);
    const box =
      c && shown.length ? drawCaptions(this.ctx, c, W, H, t, shown) : null;
    this.hit.hidden = !box;
    this.hit.classList.toggle("selected", sel);
    if (!box) return;
    if (!document.fonts.check(fontOf(c!.style, 20))) loadFont(c!.style);
    Object.assign(this.hit.style, {
      left: `${(box.x / W) * 100}%`,
      top: `${(box.y / H) * 100}%`,
      width: `${(box.w / W) * 100}%`,
      height: `${(box.h / H) * 100}%`,
    });
  }

  private drag(ev: PointerEvent) {
    const c = this.edit.captions;
    if (ev.button !== 0 || !c) return;
    ev.stopPropagation();
    this.select();
    const layer = this.canvas.parentElement!;
    const box = layer.getBoundingClientRect();
    const from = { x: c.style.x, y: c.style.y, cx: ev.clientX, cy: ev.clientY };
    let moved = false;
    this.hit.setPointerCapture(ev.pointerId);
    const move = (m: PointerEvent) => {
      if (!moved && Math.hypot(m.clientX - from.cx, m.clientY - from.cy) < 3)
        return;
      if (!moved) {
        moved = true;
        this.edit.checkpoint();
      }
      let x = clamp01(from.x + (m.clientX - from.cx) / box.width);
      let y = clamp01(from.y + (m.clientY - from.cy) / box.height);
      if (!m.shiftKey && Math.abs(x - 0.5) < 0.012) x = 0.5;
      if (!m.shiftKey && Math.abs(y - 0.5) < 0.012) y = 0.5;
      c.style.x = r3(x);
      c.style.y = r3(y);
      layer.classList.toggle("guide-x", x === 0.5);
      layer.classList.toggle("guide-y", y === 0.5);
      this.edit.onChange();
    };
    const up = () => {
      layer.classList.remove("guide-x", "guide-y");
      this.hit.removeEventListener("pointermove", move);
      this.hit.removeEventListener("pointerup", up);
      this.hit.removeEventListener("pointercancel", up);
    };
    this.hit.addEventListener("pointermove", move);
    this.hit.addEventListener("pointerup", up);
    this.hit.addEventListener("pointercancel", up);
  }
}
