import { Captions, Clapperboard, MonitorPlay, Pause, Play } from "lucide";

import { fmt, h, icon } from "../shared/ui";
import { seek, togglePlay } from "./actions";
import { $, clamp, type Page, page, session, setPageVar } from "./state";

// ---- the bar of pages along the bottom, like Resolve's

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

export function renderPageBar() {
  bar.hidden = !session;
  bar.replaceChildren(
    ...PAGES.map((p, i) =>
      h(
        "button",
        {
          class: `page-tab${page === p.id ? " active" : ""}`,
          "data-tip": p.tip,
          "data-key": `Alt ${i + 1}`,
          onclick: () => setPage(p.id),
        },
        icon(p.icon, 17),
        h("span", {}, p.label)
      )
    )
  );
}

export function setPage(p: Page) {
  const s = session;
  if (!s || p === page) return;
  setPageVar(p);
  document.body.dataset.page = p;
  renderPageBar();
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
