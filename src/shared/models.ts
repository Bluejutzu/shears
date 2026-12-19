import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Check,
  Cpu,
  Download,
  FolderOpen,
  Gpu,
  Search,
  ShieldCheck,
  Trash,
  X,
} from "lucide";

import { api, type CaptionStatus } from "./api";
import { saveSettings, store } from "./settings";
import { basename, fmtSize, h, icon, row, select, stem, toast } from "./ui";

/** The speech models Shears can fetch. The backend pins each one's exact size and hash. */
export type ModelInfo = {
  id: string;
  name: string;
  size: number;
  /** only understands English */
  english: boolean;
  /** 1 to 5, compared with the others in this list */
  accuracy: number;
  speed: number;
  badges: string[];
  about: string;
};

export const MODELS: ModelInfo[] = [
  {
    id: "large-v3-turbo-q5_0",
    name: "Whisper Large v3 Turbo",
    size: 574_041_195,
    english: false,
    accuracy: 5,
    speed: 3,
    badges: ["Recommended"],
    about:
      "Nearly as accurate as the biggest model at a fraction of the size. A good pick for most videos, in about 100 languages.",
  },
  {
    id: "large-v3-turbo",
    name: "Whisper Large v3 Turbo · full size",
    size: 1_624_555_275,
    english: false,
    accuracy: 5,
    speed: 2,
    badges: [],
    about:
      "The same model without compression. A touch more exact, almost three times the download.",
  },
  {
    id: "large-v3-q5_0",
    name: "Whisper Large v3",
    size: 1_081_140_203,
    english: false,
    accuracy: 5,
    speed: 1,
    badges: ["More accurate", "Translates"],
    about:
      "The biggest one. Slowest, but best with accents and noisy audio, and the one to use for translating into English.",
  },
  {
    id: "medium-q5_0",
    name: "Whisper Medium",
    size: 539_212_467,
    english: false,
    accuracy: 4,
    speed: 2,
    badges: ["Translates"],
    about: "Solid in many languages. Can translate into English.",
  },
  {
    id: "medium.en-q5_0",
    name: "Whisper Medium · English",
    size: 539_225_533,
    english: true,
    accuracy: 4,
    speed: 2,
    badges: [],
    about:
      "Tuned for English only, which it gets a bit more right than Medium.",
  },
  {
    id: "small-q5_1",
    name: "Whisper Small",
    size: 190_085_487,
    english: false,
    accuracy: 3,
    speed: 4,
    badges: ["Faster"],
    about: "Quick and small. Fine for clear speech.",
  },
  {
    id: "small.en-q5_1",
    name: "Whisper Small · English",
    size: 190_098_681,
    english: true,
    accuracy: 3,
    speed: 4,
    badges: ["Faster"],
    about: "Quick and small, English only.",
  },
  {
    id: "base-q5_1",
    name: "Whisper Base",
    size: 59_707_625,
    english: false,
    accuracy: 2,
    speed: 5,
    badges: ["Faster"],
    about: "Very fast. Expect a few mistakes to fix by hand.",
  },
  {
    id: "base.en-q5_1",
    name: "Whisper Base · English",
    size: 59_721_011,
    english: true,
    accuracy: 2,
    speed: 5,
    badges: ["Faster"],
    about: "Very fast, English only.",
  },
  {
    id: "tiny-q5_1",
    name: "Whisper Tiny",
    size: 32_152_673,
    english: false,
    accuracy: 1,
    speed: 5,
    badges: [],
    about: "The smallest. Good for trying things out, rough for real use.",
  },
  {
    id: "tiny.en-q5_1",
    name: "Whisper Tiny · English",
    size: 32_166_155,
    english: true,
    accuracy: 1,
    speed: 5,
    badges: [],
    about: "The smallest, English only.",
  },
];

const ENGINES = [
  {
    id: "cpu",
    name: "Standard",
    size: 9_168_428,
    icon: Cpu,
    about: "Runs on any PC.",
  },
  {
    id: "cuda",
    name: "NVIDIA GPU",
    size: 735_571_214,
    icon: Gpu,
    about: "Several times faster on an NVIDIA card. Needs a recent driver.",
  },
];

export const LANGUAGES: { label: string; value: string }[] = [
  { label: "Detect automatically", value: "auto" },
  ...(
    [
      ["en", "English"],
      ["es", "Spanish"],
      ["fr", "French"],
      ["de", "German"],
      ["it", "Italian"],
      ["pt", "Portuguese"],
      ["nl", "Dutch"],
      ["pl", "Polish"],
      ["tr", "Turkish"],
      ["ru", "Russian"],
      ["uk", "Ukrainian"],
      ["sv", "Swedish"],
      ["da", "Danish"],
      ["no", "Norwegian"],
      ["fi", "Finnish"],
      ["cs", "Czech"],
      ["el", "Greek"],
      ["ro", "Romanian"],
      ["hu", "Hungarian"],
      ["ar", "Arabic"],
      ["he", "Hebrew"],
      ["hi", "Hindi"],
      ["id", "Indonesian"],
      ["vi", "Vietnamese"],
      ["th", "Thai"],
      ["zh", "Chinese"],
      ["ja", "Japanese"],
      ["ko", "Korean"],
    ] as const
  ).map(([value, label]) => ({ label, value })),
];

export const isEnglishOnly = (model: string) =>
  MODELS.find(m => m.id === model)?.english ?? /\.en[.-]/.test(model);

export const modelName = (model: string) =>
  MODELS.find(m => m.id === model)?.name ??
  store.settings.captions.custom.find(c => c.path === model)?.name ??
  stem(model);

// ---- what's installed, shared by the settings screen and the captions panel

let status: CaptionStatus | null = null;
let loading: Promise<CaptionStatus> | null = null;
const listeners = new Set<() => void>();
const notify = () => [...listeners].forEach(fn => fn());

export function captionStatus(refresh = false) {
  if (status && !refresh) return Promise.resolve(status);
  if (loading && !refresh) return loading;
  loading = fetchStatus().finally(() => (loading = null));
  return loading;
}

async function fetchStatus() {
  const st = await api.captionStatus();
  status = st;
  // fall back to a model that's actually there
  const p = store.settings.captions;
  const ok = (m: string) =>
    st.models.includes(m) || p.custom.some(c => c.path === m);
  if (!ok(p.model)) {
    const first =
      MODELS.find(m => st.models.includes(m.id))?.id ?? p.custom[0]?.path ?? "";
    if (first !== p.model) {
      p.model = first;
      saveSettings();
    }
  }
  notify();
  return st;
}

/** Call `fn` when what's installed changes, as long as `el` is on screen. */
export function onStatus(el: HTMLElement, fn: () => void) {
  const once = () => {
    listeners.delete(once);
    if (el.isConnected) fn();
  };
  listeners.add(once);
}

/** Models that can be used right now: downloaded ones, then the user's own files. */
export function installedModels() {
  const ids = status?.models ?? [];
  return [
    ...MODELS.filter(m => ids.includes(m.id)).map(m => ({
      value: m.id,
      label: m.name,
    })),
    ...store.settings.captions.custom.map(c => ({
      value: c.path,
      label: c.name,
    })),
  ];
}

// ---- downloads keep going (and reporting) while the settings screen is closed

const progress = new Map<string, { got: number; total: number }>();
listen<{ id: string; got: number; total: number }>("caption-download", e => {
  progress.set(e.payload.id, e.payload);
  for (const el of document.querySelectorAll<HTMLElement>(
    `[data-dl="${e.payload.id}"]`
  )) {
    const p = e.payload.got / Math.max(1, e.payload.total);
    el.querySelector<HTMLElement>(".dl-fill")!.style.width = `${p * 100}%`;
    el.querySelector<HTMLElement>(".dl-text")!.textContent =
      `${fmtSize(e.payload.got)} of ${fmtSize(e.payload.total)}`;
  }
}).catch(() => {});

async function download(kind: "engine" | "model", id: string) {
  const key = `${kind}:${id}`;
  progress.set(key, { got: 0, total: 1 });
  notify();
  try {
    await api.captionDownload(kind, id);
    if (kind === "model" && !store.settings.captions.model) {
      store.settings.captions.model = id;
      saveSettings();
    }
    toast(
      kind === "engine"
        ? "Speech engine installed"
        : `${MODELS.find(m => m.id === id)?.name} downloaded`
    );
  } catch (err) {
    if (String(err) !== "Cancelled")
      toast("Download failed", { body: String(err), error: true });
  } finally {
    progress.delete(key);
    await captionStatus(true).catch(() => {});
  }
}

// ---- the settings screen

let query = "";
let langFilter: "all" | "multi" | "en" = "all";
let sort: "recommended" | "accurate" | "fast" | "small" = "recommended";

const dots = (n: number, label: string) =>
  h(
    "span",
    { class: "model-dots", "data-tip": `${label}: ${n} of 5` },
    h("span", { class: "dim small" }, label),
    ...[1, 2, 3, 4, 5].map(i => h("i", { class: i <= n ? "on" : "" }))
  );

function progressRow(key: string) {
  const p = progress.get(key)!;
  const [kind, id] = key.split(":") as ["engine" | "model", string];
  return h(
    "div",
    { class: "dl-progress", "data-dl": key },
    h(
      "div",
      { class: "dl-bar" },
      h("div", {
        class: "dl-fill",
        style: `width:${(p.got / Math.max(1, p.total)) * 100}%`,
      })
    ),
    h(
      "span",
      { class: "dl-text dim small" },
      p.got ? `${fmtSize(p.got)} of ${fmtSize(p.total)}` : "Starting…"
    ),
    h(
      "button",
      {
        class: "icon-btn sm",
        "data-tip": "Stop downloading",
        onclick: () => api.captionCancelDownload(kind, id),
      },
      icon(X, 14)
    )
  );
}

/** The captions page in Settings: the engine, the model list and your own model files. */
export function captionsView(opts: { rerender: () => void; nvidia: boolean }) {
  const p = store.settings.captions;
  const root = h("div", { class: "models" });
  const list = h("div", { class: "model-list" });

  // render() builds every section, so only the one on screen listens
  queueMicrotask(() => {
    if (root.isConnected) onStatus(root, opts.rerender);
  });
  if (!status) captionStatus().catch(() => {});

  const use = (model: string) => {
    p.model = model;
    saveSettings();
    opts.rerender();
  };

  function fillList() {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const order = { recommended: 0, accurate: 1, fast: 2, small: 3 }[sort];
    const shown = MODELS.filter(
      m =>
        (langFilter === "all" || m.english === (langFilter === "en")) &&
        words.every(w => `${m.name} ${m.about}`.toLowerCase().includes(w))
    ).sort((a, b) =>
      order === 1
        ? b.accuracy - a.accuracy || a.size - b.size
        : order === 2
          ? b.speed - a.speed || a.size - b.size
          : order === 3
            ? a.size - b.size
            : 0
    );
    list.replaceChildren(
      ...shown.map(m => {
        const have = !!status?.models.includes(m.id);
        const key = `model:${m.id}`;
        const inUse = have && p.model === m.id;
        return h(
          "div",
          { class: `model-row${inUse ? " active" : ""}` },
          h(
            "div",
            { class: "model-main" },
            h(
              "div",
              { class: "model-name" },
              h("span", {}, m.name),
              ...m.badges.map(b =>
                h(
                  "span",
                  { class: `chip${b === "Recommended" ? " accent" : ""}` },
                  b
                )
              ),
              m.english && h("span", { class: "chip" }, "English only")
            ),
            h("div", { class: "model-about dim small" }, m.about),
            h(
              "div",
              { class: "model-meta" },
              dots(m.accuracy, "Accuracy"),
              dots(m.speed, "Speed"),
              h("span", { class: "dim small" }, fmtSize(m.size))
            )
          ),
          h(
            "div",
            { class: "model-actions" },
            progress.has(key)
              ? progressRow(key)
              : !have
                ? h(
                    "button",
                    {
                      class: "btn btn-secondary btn-sm",
                      onclick: () => download("model", m.id),
                    },
                    icon(Download, 14),
                    "Download"
                  )
                : inUse
                  ? h(
                      "span",
                      { class: "chip accent" },
                      icon(Check, 12, 2.5),
                      "In use"
                    )
                  : h(
                      "button",
                      {
                        class: "btn btn-secondary btn-sm",
                        onclick: () => use(m.id),
                      },
                      "Use"
                    ),
            have &&
              !progress.has(key) &&
              h(
                "button",
                {
                  class: "icon-btn sm danger",
                  "data-tip": "Delete the download",
                  onclick: async () => {
                    await api.captionRemove("model", m.id);
                    await captionStatus(true);
                  },
                },
                icon(Trash, 14)
              )
          )
        );
      })
    );
    if (!shown.length)
      list.append(h("div", { class: "settings-empty" }, "No models match"));
  }

  const engine = status?.engine ?? null;
  const engineRow = h(
    "div",
    { class: "engine-list" },
    ...(status?.engine === "system"
      ? [
          h(
            "div",
            { class: "dim small" },
            "Using the whisper-cli that's installed on this computer."
          ),
        ]
      : status && !status.canDownloadEngine && !engine
        ? [
            h(
              "div",
              { class: "dim small" },
              "Install whisper.cpp (for example with brew install whisper-cpp) and restart Shears."
            ),
          ]
        : ENGINES.map(e => {
            const key = `engine:${e.id}`;
            const have = engine === e.id;
            return h(
              "div",
              { class: `model-row engine${have ? " active" : ""}` },
              h(
                "div",
                { class: "model-main" },
                h(
                  "div",
                  { class: "model-name" },
                  icon(e.icon, 15),
                  h("span", {}, e.name),
                  e.id === "cuda" &&
                    opts.nvidia &&
                    h("span", { class: "chip accent" }, "Your GPU"),
                  e.id === "cpu" &&
                    !opts.nvidia &&
                    h("span", { class: "chip accent" }, "Recommended")
                ),
                h(
                  "div",
                  { class: "model-about dim small" },
                  `${e.about} ${fmtSize(e.size)}.`
                )
              ),
              h(
                "div",
                { class: "model-actions" },
                progress.has(key)
                  ? progressRow(key)
                  : have
                    ? h(
                        "span",
                        { class: "chip accent" },
                        icon(Check, 12, 2.5),
                        "Installed"
                      )
                    : h(
                        "button",
                        {
                          class: "btn btn-secondary btn-sm",
                          onclick: () => download("engine", e.id),
                        },
                        icon(Download, 14),
                        engine ? "Switch" : "Download"
                      ),
                have &&
                  h(
                    "button",
                    {
                      class: "icon-btn sm danger",
                      "data-tip": "Remove the engine",
                      onclick: async () => {
                        await api.captionRemove("engine", e.id);
                        await captionStatus(true);
                      },
                    },
                    icon(Trash, 14)
                  )
              )
            );
          }))
  );

  const pathInput = h("input", {
    class: "input",
    placeholder: "Path to a ggml .bin model file",
    spellcheck: "false",
  }) as HTMLInputElement;
  const addCustom = (path: string) => {
    path = path.trim().replace(/^"|"$/g, "");
    if (!path) return;
    if (!/\.bin$/i.test(path)) {
      toast("That doesn't look like a whisper.cpp model", {
        body: "Pick a ggml-….bin file.",
        error: true,
      });
      return;
    }
    if (!p.custom.some(c => c.path === path))
      p.custom.push({ name: stem(path), path });
    p.model = path;
    saveSettings();
    opts.rerender();
  };

  fillList();
  root.append(
    h(
      "div",
      { class: "privacy-note" },
      icon(ShieldCheck, 18),
      h(
        "div",
        {},
        h("strong", {}, "Runs on this computer. "),
        "Your audio never leaves it. Shears only downloads the engine (whisper.cpp, from GitHub) and the models (OpenAI's free Whisper models, from Hugging Face), checks every file against a known fingerprint, and keeps them in ",
        h(
          "button",
          {
            class: "link-btn",
            onclick: () => status && api.openFolder(status.dir),
          },
          "its own folder"
        ),
        "."
      )
    ),
    h(
      "div",
      { class: "form" },
      row(
        "Speech engine",
        engineRow,
        engine
          ? undefined
          : "Needed once. Then download a model below, or point at one you already have."
      ),
      installedModels().length > 0 &&
        row(
          "Captions use",
          select(installedModels(), p.model, use),
          "Picked by default when you generate captions"
        )
    ),
    h(
      "div",
      { class: "model-tools" },
      h(
        "div",
        { class: "settings-search model-search" },
        icon(Search, 15),
        h("input", {
          class: "input",
          placeholder: "Search models",
          spellcheck: "false",
          value: query,
          oninput: (e: Event) => {
            query = (e.target as HTMLInputElement).value;
            fillList();
          },
        })
      ),
      select(
        [
          { label: "All languages", value: "all" },
          { label: "Many languages", value: "multi" },
          { label: "English only", value: "en" },
        ],
        langFilter,
        v => {
          langFilter = v;
          fillList();
        }
      ),
      select(
        [
          { label: "Recommended", value: "recommended" },
          { label: "Most accurate", value: "accurate" },
          { label: "Fastest", value: "fast" },
          { label: "Smallest", value: "small" },
        ],
        sort,
        v => {
          sort = v;
          fillList();
        }
      )
    ),
    list,
    h(
      "div",
      { class: "model-custom" },
      h(
        "div",
        { class: "props-label" },
        "Already downloaded one elsewhere? Paste the model file's path."
      ),
      h(
        "div",
        { class: "inline" },
        pathInput,
        h(
          "button",
          {
            class: "btn btn-ghost btn-sm",
            onclick: async () => {
              const picked = await open({
                multiple: false,
                directory: false,
                filters: [{ name: "Whisper model", extensions: ["bin"] }],
              });
              if (typeof picked === "string") addCustom(picked);
            },
          },
          icon(FolderOpen, 14),
          "Browse"
        ),
        h(
          "button",
          {
            class: "btn btn-secondary btn-sm",
            onclick: () => addCustom(pathInput.value),
          },
          "Use existing"
        )
      ),
      ...p.custom.map(c =>
        h(
          "div",
          { class: `model-row custom${p.model === c.path ? " active" : ""}` },
          h(
            "div",
            { class: "model-main" },
            h("div", { class: "model-name" }, h("span", {}, c.name)),
            h("div", { class: "dim small path-text", title: c.path }, c.path)
          ),
          h(
            "div",
            { class: "model-actions" },
            p.model === c.path
              ? h(
                  "span",
                  { class: "chip accent" },
                  icon(Check, 12, 2.5),
                  "In use"
                )
              : h(
                  "button",
                  {
                    class: "btn btn-secondary btn-sm",
                    onclick: () => use(c.path),
                  },
                  "Use"
                ),
            h(
              "button",
              {
                class: "icon-btn sm",
                "data-tip": `Forget ${basename(c.path)} (the file stays)`,
                onclick: () => {
                  p.custom = p.custom.filter(x => x.path !== c.path);
                  if (p.model === c.path) p.model = "";
                  saveSettings();
                  captionStatus(true).catch(() => {});
                  opts.rerender();
                },
              },
              icon(X, 14)
            )
          )
        )
      )
    )
  );
  return [root];
}
