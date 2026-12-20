import { Captions, Clapperboard, MonitorPlay, Pause, Play } from "lucide";

import { fmt, h, icon, menuOpen, modalOpen } from "../shared/ui";
import { seek, togglePlay } from "./actions";
import { $, clamp, type Page, page, session, setPageVar } from "./state";

// ---- the pages, tucked into a notch at the bottom edge that opens on hover

const bar = $("pagebar");

const PAGES: { id: Page; label: string; icon: typeof Play; tip: string }[] = [
  { id: "edit", label: "Edit", icon: Clapperboard, tip: "Cut the clip" },
  {
    id: "captions",
    label: "Captions",
    icon: Captions,
    tip: "Make, style and fix captions",
  },
  {
    id: "review",
    label: "Review",
    icon: MonitorPlay,
    tip: "Watch the cut as it'll be exported",
  },
];

// how long to wait before opening (so sweeping past the bottom doesn't pop it open),
// and how far and how long the pointer can stray before it closes again
const OPEN_DELAY = 70;
const MARGIN_X = 56;
const MARGIN_TOP = 64;
const STRAY_MS = 380;
const FAR = 200;

const ind = h("div", { class: "pb-ind" });
const tabBtns = PAGES.map((p, i) =>
  h(
    "button",
    {
      class: "page-tab",
      role: "tab",
      style: `--i:${i}`,
      "data-tip": p.tip,
      "data-key": `Alt ${i + 1}`,
      onclick: () => setPage(p.id),
    },
    icon(p.icon, 17),
    h("span", {}, p.label)
  )
);
const tabs = h("div", { class: "pb-tabs", role: "tablist" }, ind, ...tabBtns);
const peek = h(
  "div",
  { class: "pb-peek", "aria-hidden": "true" },
  ...PAGES.map(() => h("i"))
);
const shape = h("div", { class: "pb-shape" }, peek, tabs);
const hot = h("div", { class: "pb-hot" });
bar.setAttribute("aria-label", "Pages");
bar.append(hot, shape);

let isOpen = false;
let openTimer = 0;
let closeTimer = 0;
let flashTimer = 0;

/** Slide the highlight under the active tab. */
function placeIndicator() {
  const at = tabBtns[PAGES.findIndex(p => p.id === page)];
  if (!at) return;
  ind.style.width = `${at.offsetWidth}px`;
  ind.style.transform = `translateX(${at.offsetLeft}px)`;
}

function setOpen(on: boolean) {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  if (on === isOpen) return;
  isOpen = on;
  if (on) {
    bar.style.setProperty("--pb-w", `${tabs.offsetWidth}px`);
    placeIndicator();
  }
  bar.classList.toggle("open", on);
}

const blocked = () => modalOpen() || menuOpen();

hot.addEventListener("pointerenter", e => {
  // a drag that wanders down here (scrollbar, trim handle) shouldn't open it
  if (e.buttons || blocked()) return;
  clearTimeout(openTimer);
  openTimer = window.setTimeout(() => setOpen(true), OPEN_DELAY);
});
hot.addEventListener("pointerleave", () => {
  if (!isOpen) clearTimeout(openTimer);
});
// clicking the notch itself opens it right away
hot.addEventListener("pointerdown", () => setOpen(true));

document.addEventListener("pointermove", e => {
  if (bar.hidden) return;
  const r = shape.getBoundingClientRect();
  const dx = Math.max(r.left - e.clientX, 0, e.clientX - r.right);
  const dy = Math.max(r.top - e.clientY, 0, e.clientY - r.bottom);
  if (!isOpen) {
    // grows a little as the pointer gets close, so it's clear there's something there
    const d = Math.hypot(dx, dy);
    bar.style.setProperty("--near", d < 120 ? (1 - d / 120).toFixed(2) : "0");
    return;
  }
  if (dx <= MARGIN_X && dy <= MARGIN_TOP) {
    clearTimeout(closeTimer);
    closeTimer = 0;
    return;
  }
  // a quick slip outside gets a moment to come back; heading somewhere else closes sooner
  if (!closeTimer)
    closeTimer = window.setTimeout(
      () => setOpen(false),
      Math.hypot(dx, dy) > FAR ? 120 : STRAY_MS
    );
});
// leaving the window (often straight down past the edge) counts as straying
document.documentElement.addEventListener("pointerleave", () => {
  clearTimeout(openTimer);
  bar.style.setProperty("--near", "0");
  if (isOpen && !closeTimer)
    closeTimer = window.setTimeout(() => setOpen(false), STRAY_MS);
});
bar.addEventListener("focusin", () => setOpen(true));
bar.addEventListener("focusout", e => {
  if (!bar.contains(e.relatedTarget as Node)) setOpen(false);
});

/** Pop open for a moment, so switching pages from the keyboard shows where you landed. */
function flash() {
  clearTimeout(flashTimer);
  setOpen(true);
  flashTimer = window.setTimeout(() => {
    if (!shape.matches(":hover") && !bar.contains(document.activeElement))
      setOpen(false);
  }, 1100);
}

export function renderPageBar() {
  bar.hidden = !session;
  if (bar.hidden) setOpen(false);
  PAGES.forEach((p, i) => {
    const on = page === p.id;
    tabBtns[i].classList.toggle("active", on);
    tabBtns[i].setAttribute("aria-selected", String(on));
    peek.children[i].classList.toggle("on", on);
  });
  if (isOpen) placeIndicator();
}

export function setPage(p: Page) {
  const s = session;
  if (!s || p === page) return;
  const fromBar = isOpen;
  setPageVar(p);
  document.body.dataset.page = p;
  renderPageBar();
  if (!fromBar) flash();
  const e = s.edit;
  if (p === "captions" && e.captions) e.selected = ["captions"];
  if (p === "review") {
    s.layer.cropping = null;
    const t = s.video.currentTime;
    if (!e.isKept(t)) seek(e.nextKept(t) ?? e.kept()[0]?.[0] ?? 0);
  }
  e.onChange();
}

/** Every clip opens on the Edit page. */
export function resetPage() {
  setPageVar("edit");
  delete document.body.dataset.page;
  renderPageBar();
}

// ---- Review: just the picture and a bar that only knows about the kept parts

const toOut = (kept: [number, number][], t: number) => {
  let o = 0;
  for (const [a, b] of kept) {
    if (t >= b) o += b - a;
    else {
      if (t > a) o += t - a;
      break;
    }
  }
  return o;
};

const toSource = (kept: [number, number][], o: number) => {
  for (const [a, b] of kept) {
    if (o <= b - a) return a + o;
    o -= b - a;
  }
  return kept.length ? kept[kept.length - 1][1] : 0;
};

let rv: {
  el: HTMLElement;
  play: HTMLElement;
  fill: HTMLElement;
  knob: HTMLElement;
  marks: HTMLElement;
  time: HTMLElement;
  total: HTMLElement;
  paused: boolean;
  cuts: string;
} | null = null;

export function reviewBar() {
  const play = h(
    "button",
    {
      class: "play-btn",
      "data-tip": "Play / pause",
      "data-key": "Space",
      onclick: togglePlay,
    },
    icon(Play, 18, 2)
  );
  const fill = h("div", { class: "review-fill" });
  const knob = h("div", { class: "review-knob" });
  const marks = h("div", { class: "review-marks" });
  const track = h("div", { class: "review-track" }, fill, marks, knob);
  const scrub = h("div", { class: "review-scrub" }, track);
  const time = h("span", { class: "time" }, "0:00");
  const total = h("span", { class: "time dim" }, "");
  const at = (x: number) => {
    const e = session?.edit;
    if (!e) return;
    const r = track.getBoundingClientRect();
    const kept = e.kept();
    const f = clamp((x - r.left) / r.width, 0, 1);
    seek(toSource(kept, f * e.outDuration()));
  };
  scrub.addEventListener("pointerdown", ev => {
    if (ev.button !== 0) return;
    scrub.setPointerCapture(ev.pointerId);
    scrub.classList.add("dragging");
    at(ev.clientX);
    const move = (m: PointerEvent) => at(m.clientX);
    const up = () => {
      scrub.classList.remove("dragging");
      scrub.removeEventListener("pointermove", move);
      scrub.removeEventListener("pointerup", up);
      scrub.removeEventListener("pointercancel", up);
    };
    scrub.addEventListener("pointermove", move);
    scrub.addEventListener("pointerup", up);
    scrub.addEventListener("pointercancel", up);
  });
  const el = h(
    "div",
    { class: "review-bar" },
    play,
    h("div", { class: "review-time" }, time, total),
    scrub
  );
  rv = {
    el,
    play,
    fill,
    knob,
    marks,
    time,
    total,
    paused: true,
    cuts: "",
  };
  return el;
}

/** Keeps the review bar in step with playback. Runs every frame. */
export function reviewTick(t: number, paused: boolean) {
  const e = session?.edit;
  if (!rv?.el.isConnected || page !== "review" || !e) return;
  const kept = e.kept();
  const dur = e.outDuration();
  const f = dur > 0 ? clamp(toOut(kept, t) / dur, 0, 1) : 0;
  rv.fill.style.width = `${f * 100}%`;
  rv.knob.style.left = `${f * 100}%`;
  rv.time.textContent = fmt(toOut(kept, t), false);
  // little ticks where two kept parts meet
  const cuts = kept.map(([a, b]) => `${a}-${b}`).join();
  if (cuts !== rv.cuts) {
    rv.cuts = cuts;
    rv.total.textContent = ` / ${fmt(dur, false)}`;
    let o = 0;
    rv.marks.replaceChildren(
      ...kept.slice(0, -1).map(([a, b]) => {
        o += b - a;
        return h("i", { style: `left:${(o / dur) * 100}%` });
      })
    );
  }
  if (paused !== rv.paused) {
    rv.paused = paused;
    rv.play.replaceChildren(icon(paused ? Play : Pause, 18, 2));
  }
}
