import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import {
  Captions as CaptionsIcon,
  Download,
  Ellipsis,
  FoldHorizontal,
  Merge,
  FileText,
  Plus,
  RefreshCw,
  Scissors,
  Settings2,
  ShieldCheck,
  Trash,
  TriangleAlert,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide";

import { api, type AudioSource } from "../shared/api";
import {
  captionStatus,
  installedModels,
  isEnglishOnly,
  LANGUAGES,
  modelName,
} from "../shared/models";
import { exportPath, saveSettings, store } from "../shared/settings";
import {
  basename,
  fmt,
  h,
  icon,
  menu,
  modal,
  progressBar,
  row,
  segmented,
  select,
  toast,
  toggle,
} from "../shared/ui";
import { seek, time } from "./actions";
import {
  type CapWord,
  type Captions,
  type CaptionStyle,
  type Cue,
  cueAt,
  cuesOf,
  deleteCue,
  FONTS,
  isPreset,
  mergeNext,
  mergeTranscript,
  newCaptions,
  newSpeaker,
  PRESETS,
  presetStyle,
  setCueSpeaker,
  setCueText,
  splitAt,
  subtitleFile,
} from "./captions";
import { iconBtn, openSettingsAt, toolBtn } from "./chrome";
import type { Edit } from "./edit";
import { setPage } from "./pages";
import { colorRow, once, sliderRow } from "./props";
import { session, tools } from "./state";

// ---- making captions

/** The dialog that listens to the video and writes down what's said. */
export async function generateCaptions() {
  const s = session;
  if (!s) return;
  if (!tools?.ffmpeg) {
    toast("ffmpeg not found", {
      body: "Captions need ffmpeg to read the audio. Install it with: winget install Gyan.FFmpeg",
      error: true,
    });
    return;
  }
  const e = s.edit;
  const p = store.settings.captions;
  const body = h("div", { class: "export-body" });
  let running = false;
  const { close } = modal("Generate captions", body, {
    onClose: () => {
      if (running) api.cancel();
    },
  });
  body.append(h("div", { class: "dim small" }, "Checking what's installed…"));
  const status = await captionStatus(true).catch(() => null);

  let model = p.model;
  let range: "kept" | "marked" | "all" = "kept";
  let audio = "all";
  let translate = false;
  let prompt = "";

  const ranges = (): [number, number][] => {
    if (range === "all") return [[0, e.duration]];
    const kept = e.kept();
    const r = e.range();
    if (range === "marked" && r)
      return kept
        .map(([a, b]): [number, number] => [
          Math.max(a, r[0]),
          Math.min(b, r[1]),
        ])
        .filter(([a, b]) => b - a > 0.05);
    return kept;
  };

  function render() {
    const models = installedModels();
    if (!status?.engine || !models.length) {
      body.replaceChildren(
        h(
          "div",
          { class: "cap-setup" },
          icon(CaptionsIcon, 28),
          h(
            "div",
            { class: "done-title" },
            status?.engine ? "Pick a speech model" : "Get the speech engine"
          ),
          h(
            "div",
            { class: "done-sub" },
            "Captions are made on this computer with a free speech model. Download one once in Settings (it takes a minute) and you're set. Nothing you record is uploaded."
          )
        ),
        h(
          "div",
          { class: "modal-foot" },
          h(
            "button",
            { class: "btn btn-ghost", onclick: () => close() },
            "Cancel"
          ),
          h(
            "button",
            {
              class: "btn btn-primary",
              onclick: () => {
                close();
                openSettingsAt("captions");
              },
            },
            icon(Download, 15),
            "Get a model"
          )
        )
      );
      return;
    }
    if (!models.some(m => m.value === model)) model = models[0].value;
    const english = isEnglishOnly(model);
    const listened = e.tracks.filter(t => !t.muted);
    const trackOptions = [
      {
        label:
          listened.length > 1
            ? `All ${listened.length} tracks mixed`
            : "The video's sound",
        value: "all",
      },
      ...e.tracks.map(t => ({ label: t.name, value: t.id })),
    ];
    const secs = ranges().reduce((n, [a, b]) => n + b - a, 0);
    body.replaceChildren(
      h(
        "div",
        { class: "form" },
        row(
          "Model",
          h(
            "div",
            { class: "inline" },
            select(models, model, v => {
              model = v;
              render();
            }),
            h(
              "button",
              {
                class: "link-btn",
                onclick: () => {
                  close();
                  openSettingsAt("captions");
                },
              },
              "More models"
            )
          )
        ),
        row(
          "Language",
          english
            ? h(
                "span",
                { class: "dim" },
                "English (this model only knows English)"
              )
            : select(LANGUAGES, p.language, v => {
                p.language = v;
                saveSettings();
              })
        ),
        !english &&
          row(
            "Translate",
            toggle(translate, on => {
              translate = on;
              render();
            }),
            translate
              ? "Writes the captions in English, whatever language is spoken. Turbo models are weak at this; Large v3 or Medium do it best."
              : "Write English captions for speech in another language"
          ),
        row(
          "Listen to",
          segmented(
            [
              { label: "Kept parts", value: "kept" as const },
              ...(e.range()
                ? [{ label: "Marked range", value: "marked" as const }]
                : []),
              { label: "Whole clip", value: "all" as const },
            ],
            range,
            v => {
              range = v;
              render();
            }
          ),
          `${fmt(secs, false)} of audio${e.captions ? ". Captions already in there get replaced; your style and speakers stay." : ""}`
        ),
        e.tracks.length > 1 &&
          row(
            "Audio",
            select(trackOptions, audio, v => (audio = v)),
            "Pick the track with the voices if the others are music or noise"
          ),
        row(
          "Words to expect",
          h("input", {
            class: "input",
            placeholder: "Names, brands, jargon…",
            spellcheck: "false",
            value: prompt,
            oninput: (ev: Event) =>
              (prompt = (ev.target as HTMLInputElement).value),
          }),
          "Helps spell them right"
        )
      ),
      h(
        "div",
        { class: "modal-foot" },
        h(
          "span",
          { class: "foot-note dim small" },
          icon(ShieldCheck, 14),
          "Runs on this computer"
        ),
        h(
          "button",
          { class: "btn btn-ghost", onclick: () => close() },
          "Cancel"
        ),
        h(
          "button",
          {
            class: "btn btn-primary",
            disabled: secs < 0.2,
            onclick: run,
          },
          "Generate"
        )
      )
    );
  }

  async function run() {
    const s2 = session;
    if (running || !s2 || s2 !== s) return;
    running = true;
    p.model = model;
    saveSettings();
    const english = isEnglishOnly(model);
    const segments = ranges();
    const picked =
      audio === "all"
        ? e.tracks.filter(t => !t.muted)
        : e.tracks.filter(t => t.id === audio);
    // speech gets heard at its own level, whatever the track's volume in the edit
    const sources: AudioSource[] = picked.map(t => ({
      path: t.kind === "file" ? t.path : null,
      track: t.index,
      offset: t.kind === "file" ? t.offset : 0,
      gainDb: 0,
    }));
    const bar = progressBar();
    const pct = h("span", { class: "progress-pct" }, "0%");
    const what = h("span", {}, "Getting the audio ready…");
    const started = performance.now();
    const left = h("span", { class: "dim" }, "");
    body.replaceChildren(
      h(
        "div",
        { class: "export-progress" },
        h("div", { class: "progress-head" }, what, pct),
        bar.el,
        h(
          "div",
          { class: "progress-meta" },
          left,
          h("span", { class: "dim" }, modelName(model))
        )
      ),
      h(
        "div",
        { class: "modal-foot" },
        h(
          "button",
          { class: "btn btn-secondary", onclick: () => api.cancel() },
          "Cancel"
        )
      )
    );
    const show = (v: number) => {
      bar.set(v);
      pct.textContent = `${Math.round(v * 100)}%`;
      if (v > 0.08) what.textContent = "Listening…";
      const secs = (performance.now() - started) / 1000;
      left.textContent =
        v > 0.12
          ? `About ${Math.max(1, Math.round((secs * (1 - v)) / v))}s left`
          : "";
    };
    const offs = await Promise.all([
      listen<{ p: number }>("job-progress", ev => show(ev.payload.p)),
      listen<{ p: number }>("caption-progress", ev => show(ev.payload.p)),
    ]);
    try {
      const res = await api.transcribe({
        input: s2.path,
        segments,
        sources,
        model,
        language: english ? "en" : p.language,
        translate: translate && !english,
        prompt,
      });
      if (session !== s) return;
      const words: CapWord[] = res.words.map(w => ({ w: w.w, s: w.s, e: w.e }));
      if (!words.length) {
        close();
        toast("No speech found", {
          body: "Nothing that sounded like talking. Check that the right track is unmuted.",
        });
        return;
      }
      const cur = e.captions;
      e.setCaptions(
        cur
          ? {
              ...cur,
              words: mergeTranscript(cur.words, words, segments),
              lang: res.language,
            }
          : newCaptions(words, res.language)
      );
      e.selected = ["captions"];
      e.onChange();
      setPage("captions");
      close();
      toast(`${words.length} words captioned`, {
        body: "Fix any word in the list, and press 1–9 while playing to color who's talking.",
      });
    } catch (err) {
      const msg = String(err);
      if (msg === "Cancelled") {
        if (body.isConnected) close();
        return;
      }
      body.replaceChildren(
        h(
          "div",
          { class: "export-done" },
          h("div", { class: "done-icon error" }, icon(TriangleAlert, 22, 2)),
          h("div", { class: "done-title" }, "Couldn't make captions"),
          h("pre", { class: "error-log" }, msg)
        ),
        h(
          "div",
          { class: "modal-foot" },
          h(
            "button",
            { class: "btn btn-ghost", onclick: () => close() },
            "Close"
          ),
          h("button", { class: "btn btn-secondary", onclick: render }, "Back")
        )
      );
    } finally {
      running = false;
      offs.forEach(off => off());
    }
  }

  render();
}

// ---- quick fixes from the keyboard and menus, on the caption under the playhead

function cueHere(e: Edit, t = time()) {
  const c = e.captions;
  if (!c) return null;
  const cues = cuesOf(c);
  const k = cueAt(cues, t);
  return k < 0 ? null : { c, cues, k, cue: cues[k] };
}

/** Give the caption at the playhead to speaker n (0 for nobody), adding the speaker if needed. */
export function setSpeakerAt(n: number, t?: number) {
  const e = session?.edit;
  const at = e && cueHere(e, t);
  if (!e || !at) return;
  const speakers =
    n && !at.c.speakers.some(s => s.id === n)
      ? [...at.c.speakers, newSpeaker(at.c.speakers, n)].sort(
          (a, b) => a.id - b.id
        )
      : at.c.speakers;
  e.updateCaptions({ words: setCueSpeaker(at.c, at.cue, n), speakers });
}

export function splitCaptionAt(t = time()) {
  const e = session?.edit;
  const at = e && cueHere(e, t);
  const words = at && splitAt(at.c, at.cue, t);
  if (e && words) e.updateCaptions({ words });
}

export function deleteCaptionAt(t = time()) {
  const e = session?.edit;
  const at = e && cueHere(e, t);
  if (e && at) e.updateCaptions({ words: deleteCue(at.c, at.cue) });
}

export function mergeCaptionAt(t = time()) {
  const e = session?.edit;
  const at = e && cueHere(e, t);
  const next = at?.cues[at.k + 1];
  if (e && at && next)
    e.updateCaptions({ words: mergeNext(at.c, at.cue, next) });
}

export const hasCaptionAt = (t: number) => {
  const e = session?.edit;
  return !!e && !!cueHere(e, t);
};

export async function saveSubtitles(kind: "srt" | "vtt") {
  const s = session;
  const c = s?.edit.captions;
  if (!s || !c) return;
  const out = await save({
    defaultPath: exportPath(s.path, kind),
    filters: [{ name: "Subtitles", extensions: [kind] }],
  });
  if (!out) return;
  try {
    await api.fileWrite(
      out,
      new TextEncoder().encode(subtitleFile(c, s.edit.kept(), kind))
    );
    toast("Subtitles saved", {
      body: `${basename(out)} · timed to the exported video`,
      action: { label: "Show in folder", run: () => api.reveal(out) },
    });
  } catch (err) {
    toast("Couldn't save subtitles", { body: String(err), error: true });
  }
}

// ---- the Captions page's toolbar, above the timeline

export function captionsToolbar(e: Edit) {
  const el = h("div", { class: "toolbar cap-toolbar" });
  const sep = () => h("div", { class: "tool-sep" });
  let key = "";
  const refresh = () => {
    const c = e.captions;
    // only rebuilt when the speakers change, since it runs on every edit
    const k = c ? JSON.stringify(c.speakers) : "";
    if (k === key && el.childElementCount) return;
    key = k;
    const items = [
      h(
        "button",
        {
          class: `btn btn-sm ${c ? "btn-secondary" : "btn-primary"}`,
          "data-key": "Ctrl Shift C",
          onclick: generateCaptions,
        },
        icon(c ? RefreshCw : CaptionsIcon, 14),
        c ? "Generate again" : "Generate captions"
      ),
      c && sep(),
      c &&
        h(
          "div",
          { class: "tool-group" },
          toolBtn(
            Scissors,
            "Split",
            "Split the caption at the playhead",
            "S",
            () => splitCaptionAt()
          ),
          toolBtn(Merge, "Join", "Join with the next caption", "G", () =>
            mergeCaptionAt()
          ),
          toolBtn(
            Trash,
            "Delete",
            "Delete the caption at the playhead",
            "Del",
            () => deleteCaptionAt()
          )
        ),
      c && sep(),
      c &&
        h(
          "div",
          { class: "tool-group speaker-tools" },
          ...c.speakers.map(sp =>
            h(
              "button",
              {
                class: "tool speaker-tool",
                style: `--sp:${sp.color}`,
                "data-tip": `Give the caption at the playhead to ${sp.name}`,
                "data-key": sp.id <= 9 ? String(sp.id) : null,
                onclick: () => setSpeakerAt(sp.id),
              },
              h("i", { class: "speaker-dot" }),
              h("span", {}, sp.name)
            )
          ),
          iconBtn(
            Plus,
            "New speaker for the caption at the playhead",
            null,
            () => setSpeakerAt(newSpeaker(c.speakers).id)
          )
        ),
      h("div", { class: "spacer" }),
      h(
        "div",
        { class: "tool-group" },
        iconBtn(ZoomOut, "Zoom out", "-", () => session?.tl.zoomBy(1 / 1.5)),
        iconBtn(FoldHorizontal, "Fit whole clip in the timeline", "\\", () =>
          session?.tl.fit()
        ),
        iconBtn(ZoomIn, "Zoom in", "+", () => session?.tl.zoomBy(1.5))
      ),
    ];
    el.replaceChildren(...(items.filter(Boolean) as Node[]));
  };
  refresh();
  return { el, refresh };
}

// ---- the Captions panel, on the Captions page

// the list of captions is only rebuilt when they change, so restyling stays snappy
let list: {
  cues: Cue[];
  speakers: string;
  el: HTMLElement;
  box: HTMLElement;
  rows: HTMLElement[];
  active: number;
} | null = null;
let focusRow = -1;

/** Highlight the caption being played in the list. Runs every frame. */
export function captionsTick(t: number, playing: boolean) {
  if (!list?.el.isConnected) return;
  const k = cueAt(list.cues, t);
  if (k === list.active) return;
  list.rows[list.active]?.classList.remove("active");
  list.active = k;
  const row = list.rows[k];
  if (!row) return;
  row.classList.add("active");
  if (playing) {
    const box = list.box;
    if (
      row.offsetTop < box.scrollTop ||
      row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight
    )
      box.scrollTop = row.offsetTop - box.clientHeight / 3;
  }
}

function speakerMenu(anchor: HTMLElement, c: Captions, cue: Cue) {
  menu(anchor, [
    ...c.speakers.map(s => ({
      label: s.name,
      hint: s.id <= 9 ? String(s.id) : undefined,
      checked: cue.sp === s.id,
      run: () => setSpeakerAt(s.id, cue.start + 0.001),
    })),
    {
      label: "New speaker",
      icon: Plus,
      run: () => setSpeakerAt(newSpeaker(c.speakers).id, cue.start + 0.001),
    },
    !!cue.sp && "sep",
    !!cue.sp && {
      label: "Nobody",
      hint: "0",
      run: () => setSpeakerAt(0, cue.start + 0.001),
    },
  ]);
}

function cueList(e: Edit, c: Captions) {
  const cues = cuesOf(c);
  const speakers = JSON.stringify(c.speakers);
  if (list && list.cues === cues && list.speakers === speakers) return list.el;
  const scroll = list?.box.scrollTop ?? 0;
  const rows = cues.map((cue, k) => {
    const who = c.speakers.find(s => s.id === cue.sp);
    const input = h("input", {
      class: "input input-ghost cue-text",
      value: cue.text,
      spellcheck: "true",
      onkeydown: (ev: KeyboardEvent) => {
        if (ev.key === "Enter") {
          focusRow = k + 1;
          (ev.target as HTMLInputElement).blur();
        } else if (ev.key === "Escape") {
          (ev.target as HTMLInputElement).value = cue.text;
          (ev.target as HTMLInputElement).blur();
        }
      },
      onfocus: () => seek(cue.start),
      onchange: (ev: Event) => {
        const text = (ev.target as HTMLInputElement).value;
        if (text.trim() === cue.text) return;
        const cur = e.captions;
        if (!cur) return;
        e.updateCaptions({
          words: text.trim() ? setCueText(cur, cue, text) : deleteCue(cur, cue),
        });
      },
    }) as HTMLInputElement;
    const chip = h(
      "button",
      {
        class: `cue-speaker${who ? "" : " none"}`,
        style: who ? `--sp:${who.color}` : "",
        "data-tip": who ? who.name : "No speaker",
      },
      // unnamed speakers show their number, which is also their key
      !who
        ? "·"
        : /^speaker \d+$/i.test(who.name) && who.id <= 9
          ? String(who.id)
          : who.name.slice(0, 1).toUpperCase()
    );
    chip.addEventListener("click", () => speakerMenu(chip, c, cue));
    return h(
      "div",
      { class: "cue-row" },
      h(
        "button",
        {
          class: "cue-time",
          "data-tip": "Go here",
          onclick: () => seek(cue.start),
        },
        fmt(cue.start, false)
      ),
      chip,
      input,
      h(
        "button",
        {
          class: "icon-btn sm cue-del",
          "data-tip": "Delete caption",
          onclick: () => {
            const cur = e.captions;
            if (cur) e.updateCaptions({ words: deleteCue(cur, cue) });
          },
        },
        icon(X, 13)
      )
    );
  });
  const box = h("div", { class: "cue-list" }, ...rows);
  const el = h(
    "div",
    {},
    box,
    !cues.length &&
      h("div", { class: "form-hint" }, "No captions left. Generate them again?")
  );
  list = { cues, speakers, el, box, rows, active: -1 };
  requestAnimationFrame(() => {
    box.scrollTop = scroll;
    if (focusRow >= 0) {
      rows[focusRow]?.querySelector("input")?.focus();
      focusRow = -1;
    }
  });
  return el;
}

/** A tiny sample of each preset, drawn with css so it's cheap. */
function presetTile(e: Edit, c: Captions, id: string, label: string) {
  const st = presetStyle(id, c.style);
  const sample = h("span", { class: "cap-sample" }, st.caps ? "AA" : "Aa");
  Object.assign(sample.style, {
    fontWeight: String(st.weight),
    color: st.spoken === "none" ? st.color : st.spokenColor,
    background:
      st.box === "none"
        ? "transparent"
        : `color-mix(in srgb, ${st.boxColor} ${st.boxOpacity * 100}%, transparent)`,
    webkitTextStroke: st.outline
      ? `${Math.min(2, st.outline * 12)}px ${st.outlineColor}`
      : "",
    textShadow: st.shadow ? `0 1px ${st.shadow * 4}px rgba(0,0,0,.8)` : "",
  });
  return h(
    "button",
    {
      class: `cap-preset${isPreset(c.style, id) ? " active" : ""}`,
      onclick: () => e.updateCaptions({ style: presetStyle(id, c.style) }),
    },
    sample,
    h("span", {}, label)
  );
}

export function captionsTab(e: Edit): Node[] {
  const c = e.captions;
  if (!c)
    return [
      h(
        "div",
        { class: "insp-empty cap-empty" },
        icon(CaptionsIcon, 26),
        h("div", { class: "cap-empty-title" }, "Auto captions"),
        "Write down what's said, then style it, color who's talking and fix any word.",
        h(
          "div",
          { class: "dim small cap-private" },
          icon(ShieldCheck, 13),
          "Made on this computer. Nothing gets uploaded."
        )
      ),
      h(
        "button",
        {
          class: "btn btn-primary btn-sm btn-block",
          onclick: generateCaptions,
        },
        icon(CaptionsIcon, 14),
        "Generate captions"
      ),
      h(
        "button",
        {
          class: "btn btn-ghost btn-sm btn-block",
          onclick: () => openSettingsAt("captions"),
        },
        icon(Settings2, 14),
        "Speech models"
      ),
    ];

  const st = c.style;
  // live tweaks change the style directly (after one undo step), commits go through updateCaptions
  const live =
    <K extends keyof CaptionStyle>(k: K) =>
    (v: CaptionStyle[K]) => {
      st[k] = v;
    };
  const commit =
    <K extends keyof CaptionStyle>(k: K) =>
    (v: CaptionStyle[K]) =>
      e.updateCaptions({ style: { ...st, [k]: v } });
  const slider = (
    label: string,
    k:
      | "size"
      | "weight"
      | "outline"
      | "shadow"
      | "boxOpacity"
      | "width"
      | "x"
      | "y"
      | "maxWords",
    opts: { min: number; max: number; step: number; unit: string; k?: number }
  ) =>
    sliderRow(e, label, st[k], opts, live(k), v =>
      commit(k)(k === "maxWords" || k === "weight" ? Math.round(v) : v)
    );
  const color = (
    label: string,
    k: "color" | "outlineColor" | "boxColor" | "spokenColor"
  ) => colorRow(e, label, st[k], live(k), v => commit(k)(v ?? "#ffffff"));
  const inline = (label: string, control: Node) =>
    h("div", { class: "props-inline" }, h("span", {}, label), control);
  const seg = <
    K extends "box" | "spoken" | "upcoming" | "enter" | "lines" | "maxStack",
  >(
    k: K,
    options: { label: string; value: CaptionStyle[K] }[]
  ) => segmented(options, st[k], commit(k));

  const moreBtn = h(
    "button",
    { class: "icon-btn sm", "data-tip": "More" },
    icon(Ellipsis, 15)
  );
  moreBtn.addEventListener("click", () =>
    menu(moreBtn, [
      {
        label: "Save as .srt…",
        icon: FileText,
        run: () => saveSubtitles("srt"),
      },
      {
        label: "Save as .vtt…",
        icon: FileText,
        run: () => saveSubtitles("vtt"),
      },
      "sep",
      {
        label: "Speech models",
        icon: Settings2,
        run: () => openSettingsAt("captions"),
      },
      {
        label: "Delete all captions",
        icon: Trash,
        danger: true,
        run: () => e.setCaptions(null),
      },
    ])
  );

  const cues = cuesOf(c);
  const counts = new Map<number, number>();
  for (const cue of cues) counts.set(cue.sp, (counts.get(cue.sp) ?? 0) + 1);
  const speakerRows = c.speakers.map(sp => {
    const start = once(e);
    return h(
      "div",
      { class: "speaker-row" },
      h("input", {
        class: "speaker-color",
        type: "color",
        value: sp.color,
        "data-tip": "Color",
        oninput: (ev: Event) => {
          start();
          sp.color = (ev.target as HTMLInputElement).value;
          e.onChange();
        },
      }),
      h("input", {
        class: "input input-ghost",
        value: sp.name,
        spellcheck: "false",
        onchange: (ev: Event) => {
          const name = (ev.target as HTMLInputElement).value.trim();
          if (name)
            e.updateCaptions({
              speakers: c.speakers.map(x =>
                x.id === sp.id ? { ...x, name } : x
              ),
            });
        },
      }),
      h("span", { class: "dim small" }, String(counts.get(sp.id) ?? 0)),
      sp.id <= 9 ? h("kbd", {}, String(sp.id)) : null,
      h(
        "button",
        {
          class: "icon-btn sm",
          "data-tip": "Remove speaker",
          onclick: () =>
            e.updateCaptions({
              speakers: c.speakers.filter(x => x.id !== sp.id),
              words: c.words.map(w =>
                w.sp === sp.id ? { ...w, sp: undefined } : w
              ),
            }),
        },
        icon(X, 13)
      )
    );
  });

  return [
    h(
      "div",
      { class: "cap-head" },
      h(
        "div",
        { class: "cap-count" },
        h("strong", {}, `${cues.length} captions`),
        h(
          "span",
          { class: "dim small" },
          `${c.words.length} words${c.lang ? ` · ${LANGUAGES.find(l => l.value === c.lang)?.label ?? c.lang}` : ""}`
        )
      ),
      h(
        "button",
        {
          class: "icon-btn sm",
          "data-tip": "Generate again",
          onclick: generateCaptions,
        },
        icon(RefreshCw, 15)
      ),
      moreBtn
    ),
    h(
      "section",
      { class: "props-section" },
      h("div", { class: "props-heading" }, "Style"),
      h(
        "div",
        { class: "cap-presets" },
        ...PRESETS.map(p => presetTile(e, c, p.id, p.label))
      ),
      h("div", { class: "props-label" }, "Font"),
      select(FONTS, st.font, commit("font")),
      slider("Size", "size", { min: 1, max: 15, step: 0.1, unit: "%", k: 100 }),
      slider("Weight", "weight", { min: 300, max: 900, step: 50, unit: "" }),
      inline("Capitals", toggle(st.caps, commit("caps"))),
      inline("Speaker colors", toggle(st.bySpeaker, commit("bySpeaker"))),
      // with speaker colors on, this is only for captions nobody's assigned to
      color(st.bySpeaker && c.speakers.length ? "Default" : "Color", "color"),
      slider("Outline", "outline", {
        min: 0,
        max: 30,
        step: 1,
        unit: "%",
        k: 100,
      }),
      st.outline > 0 && color("Outline", "outlineColor"),
      slider("Shadow", "shadow", {
        min: 0,
        max: 100,
        step: 5,
        unit: "%",
        k: 100,
      }),
      h("div", { class: "props-label" }, "Background"),
      seg("box", [
        { label: "None", value: "none" },
        { label: "Per line", value: "line" },
        { label: "Block", value: "block" },
      ]),
      st.box !== "none" && color("Fill", "boxColor"),
      st.box !== "none" &&
        slider("Opacity", "boxOpacity", {
          min: 0,
          max: 100,
          step: 5,
          unit: "%",
          k: 100,
        })
    ),
    h(
      "section",
      { class: "props-section" },
      h("div", { class: "props-heading" }, "Motion"),
      h("div", { class: "props-label" }, "Comes in"),
      seg("enter", [
        { label: "Cut", value: "none" },
        { label: "Fade", value: "fade" },
        { label: "Pop", value: "pop" },
        { label: "Slide", value: "slide" },
      ]),
      h("div", { class: "props-label" }, "Word being said"),
      seg("spoken", [
        { label: "Plain", value: "none" },
        { label: "Color", value: "color" },
        { label: "Box", value: "box" },
        { label: "Pop", value: "pop" },
      ]),
      st.spoken !== "none" && color("Highlight", "spokenColor"),
      h("div", { class: "props-label" }, "Words not said yet"),
      seg("upcoming", [
        { label: "Show", value: "show" },
        { label: "Dim", value: "dim" },
        { label: "Hide", value: "hide" },
      ])
    ),
    h(
      "section",
      { class: "props-section" },
      h("div", { class: "props-heading" }, "Layout"),
      slider("Words", "maxWords", { min: 1, max: 16, step: 1, unit: "max" }),
      h("div", { class: "props-label" }, "Lines"),
      seg("lines", [
        { label: "1", value: 1 },
        { label: "2", value: 2 },
        { label: "3", value: 3 },
      ]),
      slider("Width", "width", {
        min: 30,
        max: 100,
        step: 1,
        unit: "%",
        k: 100,
      }),
      slider("Across", "x", { min: 0, max: 100, step: 0.5, unit: "%", k: 100 }),
      slider("Down", "y", { min: 0, max: 100, step: 0.5, unit: "%", k: 100 }),
      inline(
        "Stack when people talk over each other",
        toggle(st.stack, commit("stack"))
      ),
      st.stack &&
        h(
          "div",
          { class: "gain-row" },
          h("span", { class: "dim small label-w" }, "At most"),
          seg("maxStack", [
            { label: "2", value: 2 },
            { label: "3", value: 3 },
            { label: "4", value: 4 },
          ])
        ),
      h(
        "div",
        { class: "form-hint" },
        "Drag the captions in the preview to move them. With stacking on, a new speaker's line slides in under the last one instead of replacing it."
      )
    ),
    h(
      "section",
      { class: "props-section" },
      h(
        "div",
        { class: "props-heading" },
        "Speakers",
        h(
          "button",
          {
            class: "link-btn",
            onclick: () =>
              e.updateCaptions({
                speakers: [...c.speakers, newSpeaker(c.speakers)],
              }),
          },
          "Add"
        )
      ),
      ...speakerRows,
      h(
        "div",
        { class: "form-hint" },
        "Play the video and press 1–9 to give the caption you hear to that speaker (0 clears it). Each speaker gets their own color, and a new speaker always starts a new caption."
      )
    ),
    h(
      "section",
      { class: "props-section" },
      h("div", { class: "props-heading" }, "Text"),
      cueList(e, c),
      h(
        "div",
        { class: "form-hint" },
        "Click a caption to jump there. Enter saves and moves to the next one. S splits the caption at the playhead, G joins it with the next."
      )
    ),
  ];
}
