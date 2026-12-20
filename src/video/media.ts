import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowRight,
  ChevronRight,
  Copy,
  Ellipsis,
  FileMusic,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  ImagePlus,
  Pencil,
  Play,
  RefreshCw,
  Scissors,
  Trash2,
  X,
} from "lucide";

import {
  imageCategories,
  imagePath,
  imageThumb,
  libraryImages,
  onLibrary,
  type ImageItem,
} from "../images";
import { api, fileUrl, type ClipLibrary, type MediaFile } from "../shared/api";
import { saveSettings, setRecents, store } from "../shared/settings";
import {
  ago,
  basename,
  dirname,
  ext,
  fmt,
  fmtSize,
  h,
  icon,
  join,
  menu,
  modal,
  stem,
  toast,
  type MenuItem,
} from "../shared/ui";
import { IMAGE_EXTS, TEMPLATES, templatePreview } from "./overlays";
import { session } from "./state";

type Info = { duration: number; thumb: string | null };

const POLL_MS = 4000;
/** the sidebar shows this many per group, the library window has the rest */
const SIDEBAR_MAX = 8;
const listings = new Map<string, MediaFile[] | { error: string }>();
const infos = new Map<string, Info>();
const pending = new Set<string>();
const queue: { key: string; path: string }[] = [];
let active = 0;
let clipLib: ClipLibrary | null = null;

const listeners = new Set<() => void>();
/** Runs `fn` whenever anything in the pool changes. Returns a function that stops it. */
export function onMediaChange(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
const changed = () => listeners.forEach(fn => fn());

export const infoKey = (path: string, modified = 0) => `${path}|${modified}`;
export const isImage = (path: string) => IMAGE_EXTS.includes(ext(path));

/** Look for new or removed files in the watched folders and the library, and redraw if anything changed. */
export async function refreshMedia() {
  let dirty = false;
  const folders = store.settings.mediaFolders;
  for (const dir of [...listings.keys()]) {
    if (!folders.includes(dir)) {
      listings.delete(dir);
      dirty = true;
    }
  }
  await Promise.all([
    ...folders.map(async dir => {
      let next: MediaFile[] | { error: string };
      try {
        next = await api.listMedia(dir);
      } catch (err) {
        next = { error: String(err) };
      }
      const prev = listings.get(dir);
      if (JSON.stringify(prev) !== JSON.stringify(next)) {
        listings.set(dir, next);
        dirty = true;
      }
    }),
    api
      .libraryList()
      .then(next => {
        if (JSON.stringify(next) !== JSON.stringify(clipLib)) {
          clipLib = next;
          dirty = true;
        }
      })
      .catch(() => {}),
  ]);
  if (dirty) changed();
}

/** Every video and image in the watched folders. */
export function poolVideos() {
  return [...listings.values()].flatMap(l => (Array.isArray(l) ? l : []));
}

export const folderListing = (dir: string) => listings.get(dir);
export const clipLibrary = () => clipLib;

export function startMediaWatch(onChange: () => void) {
  onMediaChange(onChange);
  onLibrary(changed);
  refreshMedia();
  setInterval(() => {
    if (document.visibilityState === "visible") refreshMedia();
  }, POLL_MS);
  window.addEventListener("focus", () => refreshMedia());
}

export async function addMediaFolder(dir?: string) {
  if (!dir) {
    const picked = await open({ directory: true });
    if (typeof picked !== "string") return;
    dir = picked;
  }
  if (store.settings.mediaFolders.includes(dir)) {
    toast("Already in the media pool", { body: dir });
    return;
  }
  store.settings.mediaFolders = [...store.settings.mediaFolders, dir];
  saveSettings();
  await refreshMedia();
}

/** Keep images in the pool's Images tab, newest first. */
export function rememberImages(paths: string[]) {
  const list = store.settings.mediaImages;
  const next = [...new Set([...paths, ...list])].slice(0, 200);
  if (next.join("|") === list.join("|")) return;
  store.settings.mediaImages = next;
  // show them where they landed
  store.settings.ui.poolTab = "images";
  saveSettings();
  changed();
}

export async function addPoolImages() {
  const picked = await open({
    multiple: true,
    directory: false,
    filters: [{ name: "Images", extensions: IMAGE_EXTS }],
  });
  if (Array.isArray(picked) && picked.length) rememberImages(picked);
}

export function forgetImage(path: string) {
  store.settings.mediaImages = store.settings.mediaImages.filter(
    p => p !== path
  );
  saveSettings();
  changed();
}

export function removeFolder(dir: string) {
  store.settings.mediaFolders = store.settings.mediaFolders.filter(
    d => d !== dir
  );
  saveSettings();
  refreshMedia();
}

// ---- the clip library: exports in the app's own folder, sorted into categories

/** A one-line text prompt. Resolves to the trimmed text, or null when cancelled. */
export function promptText(
  title: string,
  value: string,
  ok: string,
  placeholder = ""
) {
  return new Promise<string | null>(resolve => {
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      resolve(v);
      close();
    };
    const input = h("input", {
      class: "input",
      value,
      placeholder,
      spellcheck: "false",
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === "Enter" && input.value.trim()) {
          e.preventDefault();
          finish(input.value.trim());
        }
      },
    }) as HTMLInputElement;
    const { close } = modal(
      title,
      h(
        "div",
        { class: "form" },
        input,
        h(
          "div",
          { class: "modal-foot" },
          h(
            "button",
            { class: "btn btn-ghost", onclick: () => finish(null) },
            "Cancel"
          ),
          h(
            "button",
            {
              class: "btn btn-primary",
              onclick: () => input.value.trim() && finish(input.value.trim()),
            },
            ok
          )
        )
      ),
      {
        onClose: () => {
          if (!done) {
            done = true;
            resolve(null);
          }
        },
      }
    );
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  });
}

const fail = (title: string) => (err: unknown) =>
  toast(title, { body: String(err), error: true });

/** The open clip holds its file, so it can't be moved or deleted. */
function busy(path: string) {
  if (session?.path !== path) return false;
  toast("That clip is open", {
    body: "Close it first (Ctrl W), then try again.",
  });
  return true;
}

/** A clip moved or renamed: keep its spot in Recent. */
function moved(from: string, to: string) {
  if (from === to) return;
  if (store.recents.some(r => r.path === from))
    setRecents(
      store.recents.map(r => (r.path === from ? { ...r, path: to } : r))
    );
}

export async function newCategory() {
  const name = await promptText(
    "New category",
    "",
    "Create",
    "e.g. Highlights"
  );
  if (!name) return null;
  try {
    const made = await api.libraryAddCategory(name);
    await refreshMedia();
    return made;
  } catch (err) {
    fail("Couldn't make that category")(err);
    return null;
  }
}

export async function renameCategory(name: string) {
  const to = await promptText("Rename category", name, "Rename");
  if (!to || to === name) return null;
  try {
    const done = await api.libraryRenameCategory(name, to);
    const dir = clipLib?.dir ?? store.paths.clips;
    const from = join(dir, name);
    for (const r of store.recents)
      if (dirname(r.path) === from)
        moved(r.path, join(join(dir, done), basename(r.path)));
    if (store.settings.exportCategory === name) {
      store.settings.exportCategory = done;
      saveSettings();
    }
    await refreshMedia();
    return done;
  } catch (err) {
    fail("Couldn't rename that category")(err);
    return null;
  }
}

export async function removeCategory(name: string) {
  const inside = clipLib?.clips.filter(c => c.category === name) ?? [];
  if (inside.some(c => busy(c.path))) return;
  try {
    await api.libraryRemoveCategory(name);
    if (store.settings.exportCategory === name) {
      store.settings.exportCategory = "";
      saveSettings();
    }
    await refreshMedia();
    toast(`Removed ${name}`, {
      body: inside.length
        ? `${inside.length} ${inside.length === 1 ? "clip is" : "clips are"} still in the library, with no category.`
        : undefined,
    });
  } catch (err) {
    fail("Couldn't remove that category")(err);
  }
}

export async function moveClip(path: string, category: string) {
  if (busy(path)) return;
  try {
    const to = await api.libraryMove(path, category);
    moved(path, to);
    await refreshMedia();
  } catch (err) {
    fail("Couldn't move that clip")(err);
  }
}

export async function renameClip(path: string) {
  if (busy(path)) return;
  const name = await promptText("Rename clip", stem(path), "Rename");
  if (!name || name === stem(path)) return;
  try {
    const to = await api.libraryRename(path, name);
    moved(path, to);
    await refreshMedia();
  } catch (err) {
    fail("Couldn't rename that clip")(err);
  }
}

export async function trashClip(path: string) {
  if (busy(path)) return;
  try {
    await api.libraryTrash(path);
    setRecents(store.recents.filter(r => r.path !== path));
    await refreshMedia();
    toast("Moved to the recycle bin", { body: basename(path) });
  } catch (err) {
    fail("Couldn't delete that clip")(err);
  }
}

/** "Move to" for a library clip: every category, plus a new one. */
export function moveItems(path: string, current: string): MenuItem[] {
  const cats = clipLib?.categories ?? [];
  return [
    {
      label: "No category",
      checked: current === "",
      run: () => moveClip(path, ""),
    },
    cats.length ? "sep" : null,
    ...cats.map(c => ({
      label: c,
      icon: Folder,
      checked: current === c,
      run: () => moveClip(path, c),
    })),
    "sep",
    {
      label: "New category…",
      icon: FolderPlus,
      run: async () => {
        const c = await newCategory();
        if (c) moveClip(path, c);
      },
    },
  ];
}

/** Everything you can do with a clip in the library, for its "…" and right-click menus. */
export function libraryClipActions(path: string, category: string): MenuItem[] {
  return [
    { label: "Move to", icon: FolderInput, items: moveItems(path, category) },
    { label: "Rename…", icon: Pencil, run: () => renameClip(path) },
    { label: "Show in folder", icon: FolderOpen, run: () => api.reveal(path) },
    "sep",
    {
      label: "Move to recycle bin",
      icon: Trash2,
      danger: true,
      run: () => trashClip(path),
    },
  ];
}

// ---- thumbnails and durations load lazily for items that scroll into view, two at a time

const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const el = entry.target as HTMLElement;
    observer.unobserve(el);
    const key = el.dataset.infoKey!;
    if (!infos.has(key) && !pending.has(key)) {
      pending.add(key);
      queue.push({ key, path: el.dataset.path! });
      pump();
    }
  }
});

function pump() {
  while (active < 2 && queue.length) {
    const job = queue.shift()!;
    active++;
    api
      .mediaInfo(job.path)
      .then(info => {
        infos.set(job.key, info);
        for (const el of document.querySelectorAll<HTMLElement>(
          `[data-info-key="${CSS.escape(job.key)}"]`
        ))
          fillInfo(el, info);
      })
      .catch(() => infos.set(job.key, { duration: 0, thumb: null }))
      .finally(() => {
        pending.delete(job.key);
        active--;
        pump();
      });
  }
}

// reused across redraws so thumbnails don't reload and flash
const thumbImgs = new Map<string, HTMLImageElement>();

function fillInfo(el: HTMLElement, info: Info) {
  const thumb = el.querySelector(".media-thumb");
  if (info.thumb && thumb) {
    let img = thumbImgs.get(info.thumb);
    if (!img || img.isConnected) {
      img = h("img", {
        src: fileUrl(info.thumb),
        alt: "",
        draggable: "false",
      }) as HTMLImageElement;
      thumbImgs.set(info.thumb, img);
    }
    thumb.replaceChildren(img);
  }
  const dur = el.querySelector(".media-dur");
  if (dur && info.duration) dur.textContent = fmt(info.duration, false);
}

/** Fill in `el`'s .media-thumb and .media-dur once it scrolls into view. */
export function watchInfo(el: HTMLElement, path: string, key: string) {
  el.dataset.infoKey = key;
  el.dataset.path = path;
  const info = infos.get(key);
  if (info) fillInfo(el, info);
  else observer.observe(el);
}

// ---- sidebar rows

type ItemOpts = {
  path: string;
  name: string;
  meta: string;
  key: string;
  current: boolean;
  open: () => void;
  /** add this file's audio to the open clip as a new track */
  addAudio?: () => void;
  /** an image: clicking lays it over the open clip instead of opening it */
  image?: boolean;
  /** a picture to show instead of loading the file itself */
  thumb?: string;
  actions: MenuItem[];
};

function moreBtn(items: () => MenuItem[]) {
  const btn = h(
    "button",
    {
      class: "icon-btn sm more",
      "aria-label": "More",
      onclick: (e: MouseEvent) => {
        e.stopPropagation();
        menu(btn, items());
      },
    },
    icon(Ellipsis, 15)
  );
  return btn;
}

function item(o: ItemOpts) {
  if (o.image) return imageItem(o);
  const el = h(
    "div",
    {
      class: `media-item${o.current ? " active" : ""}`,
      role: "button",
      title: o.path,
      onclick: o.open,
      oncontextmenu: (e: MouseEvent) => {
        e.preventDefault();
        menu({ x: e.clientX, y: e.clientY }, [
          { label: "Open", icon: Play, disabled: o.current, run: o.open },
          !o.current &&
            !!o.addAudio && {
              label: "Add its audio as a track",
              icon: FileMusic,
              run: o.addAudio,
            },
          {
            label: "Copy path",
            icon: Copy,
            run: () => navigator.clipboard?.writeText(o.path),
          },
          "sep",
          ...o.actions,
        ]);
      },
    },
    h("div", { class: "media-thumb" }, icon(Film, 16, 1.5)),
    h(
      "div",
      { class: "media-text" },
      h("div", { class: "media-name" }, o.name),
      h(
        "div",
        { class: "media-meta" },
        h("span", { class: "media-dur" }),
        o.meta
      )
    ),
    moreBtn(() => o.actions)
  );
  watchInfo(el, o.path, o.key);
  return el;
}

function imageItem(o: ItemOpts) {
  const thumb = h(
    "div",
    { class: "media-thumb image" },
    h("img", {
      src: o.thumb ?? fileUrl(o.path),
      alt: "",
      draggable: "false",
      loading: "lazy",
      onerror: (e: Event) =>
        (e.target as HTMLElement).replaceWith(icon(ImageIcon, 16, 1.5)),
    })
  );
  return h(
    "div",
    {
      class: "media-item",
      role: "button",
      title: o.path,
      onclick: o.open,
      oncontextmenu: (e: MouseEvent) => {
        e.preventDefault();
        menu({ x: e.clientX, y: e.clientY }, [
          { label: "Add to the clip", icon: ImagePlus, run: o.open },
          {
            label: "Copy path",
            icon: Copy,
            run: () => navigator.clipboard?.writeText(o.path),
          },
          "sep",
          ...o.actions,
        ]);
      },
    },
    thumb,
    h(
      "div",
      { class: "media-text" },
      h("div", { class: "media-name" }, o.name),
      h("div", { class: "media-meta" }, o.meta)
    ),
    moreBtn(() => o.actions)
  );
}

export const needClip = () =>
  toast("Open a video first", {
    body: "Images and templates get laid over the open clip.",
  });

export function templateGrid(add?: (id: string) => void, cls = "pool-tpls") {
  return h(
    "div",
    { class: cls },
    ...TEMPLATES.map((t, i) =>
      h(
        "button",
        {
          class: "tpl-tile",
          style: `--i:${i}`,
          "data-tip": `Add ${t.label.toLowerCase()} at the playhead`,
          onclick: () => (add ? add(t.id) : needClip()),
        },
        templatePreview(t),
        h("span", { class: "tpl-label" }, t.short ?? t.label)
      )
    )
  );
}

function toggleCollapsed(id: string) {
  const ui = store.settings.ui;
  ui.collapsed = ui.collapsed.includes(id)
    ? ui.collapsed.filter(x => x !== id)
    : [...ui.collapsed, id];
  saveSettings();
  changed();
}

function group(
  id: string,
  title: string,
  count: number | null,
  children: Node[],
  items: MenuItem[] = []
) {
  const collapsed = store.settings.ui.collapsed.includes(id);
  const toggle = () => toggleCollapsed(id);
  return h(
    "div",
    { class: `media-group${collapsed ? " collapsed" : ""}` },
    h(
      "div",
      {
        class: "media-group-head",
        role: "button",
        "aria-expanded": String(!collapsed),
        onclick: toggle,
        oncontextmenu: (e: MouseEvent) => {
          e.preventDefault();
          menu({ x: e.clientX, y: e.clientY }, [
            {
              label: collapsed ? "Expand" : "Collapse",
              icon: ChevronRight,
              run: toggle,
            },
            "sep",
            ...items,
          ]);
        },
      },
      h("span", { class: "chev" }, icon(ChevronRight, 14)),
      h("span", { class: "media-group-title", title }, title),
      count != null ? h("span", { class: "media-count" }, String(count)) : null,
      items.length ? moreBtn(() => items) : null
    ),
    collapsed ? null : h("div", { class: "media-items" }, ...children)
  );
}

export type PoolOpts = {
  current: string | null;
  open: (path: string) => void;
  removeRecent: (path: string) => void;
  /** opens the library window at a section, see library.ts */
  browse: (section?: string) => void;
  addAudio?: (path: string) => void;
  /** these are missing when no clip is open */
  addImage?: (path: string, name?: string) => void;
  addTemplate?: (id: string) => void;
  editImage: (id: string) => void;
};

export function renderMediaPool(opts: PoolOpts) {
  const addAudio = (path: string) =>
    opts.addAudio && (() => opts.addAudio!(path));
  const addImage = (path: string, name?: string) => () =>
    opts.addImage ? opts.addImage(path, name) : needClip();

  /** the first few, and a way into the library for the rest */
  const capped = <T>(
    list: T[],
    section: string,
    build: (x: T) => Node
  ): Node[] =>
    [
      ...list.slice(0, SIDEBAR_MAX).map(build),
      list.length > SIDEBAR_MAX
        ? h(
            "button",
            { class: "media-more", onclick: () => opts.browse(section) },
            `See all ${list.length}`,
            icon(ArrowRight, 14)
          )
        : null,
    ].filter(Boolean) as Node[];

  const ui = store.settings.ui;
  const tab = ui.poolTab;
  const lib = clipLib;
  const images = libraryImages();
  const added = store.settings.mediaImages;

  // ---- Clips: recently opened, and the watched folders
  const clipsTab = () => {
    const groups: Node[] = [];
    const recents = store.recents;
    if (recents.length)
      groups.push(
        group(
          "recent",
          "Recent",
          recents.length,
          capped(recents, "recent", r =>
            item({
              path: r.path,
              name: basename(r.path),
              meta: ago(r.at),
              key: infoKey(r.path),
              current: opts.current === r.path,
              open: () => opts.open(r.path),
              addAudio: addAudio(r.path),
              actions: [
                {
                  label: "Show in folder",
                  icon: FolderOpen,
                  run: () => api.reveal(r.path),
                },
                {
                  label: "Remove from recents",
                  icon: X,
                  danger: true,
                  run: () => opts.removeRecent(r.path),
                },
              ],
            })
          ),
          [
            {
              label: "See all in the library",
              icon: ArrowRight,
              run: () => opts.browse("recent"),
            },
          ]
        )
      );
    for (const dir of store.settings.mediaFolders) {
      const listing = listings.get(dir);
      const files = Array.isArray(listing) ? listing : [];
      const folderItems: MenuItem[] = [
        {
          label: "See all in the library",
          icon: ArrowRight,
          run: () => opts.browse(`folder:${dir}`),
        },
        {
          label: "Open folder",
          icon: FolderOpen,
          run: () => api.openFolder(dir),
        },
        { label: "Refresh", icon: RefreshCw, run: () => refreshMedia() },
        "sep",
        {
          label: "Remove from media pool",
          icon: X,
          danger: true,
          run: () => removeFolder(dir),
        },
      ];
      const children = !listing
        ? [h("div", { class: "media-note" }, "Looking…")]
        : "error" in listing
          ? [h("div", { class: "media-note warn" }, "Can't read this folder")]
          : files.length
            ? capped(files, `folder:${dir}`, f =>
                item({
                  path: f.path,
                  name: f.name,
                  meta: fmtSize(f.size),
                  key: infoKey(f.path, f.modified),
                  current: opts.current === f.path,
                  image: isImage(f.path),
                  open: isImage(f.path)
                    ? addImage(f.path)
                    : () => opts.open(f.path),
                  addAudio: addAudio(f.path),
                  actions: [
                    {
                      label: "Show in folder",
                      icon: FolderOpen,
                      run: () => api.reveal(f.path),
                    },
                  ],
                })
              )
            : [h("div", { class: "media-note" }, "Nothing in here yet")];
      groups.push(
        group(dir, basename(dir) || dir, files.length, children, folderItems)
      );
    }
    if (!store.settings.mediaFolders.length)
      groups.push(
        h(
          "button",
          { class: "media-empty", onclick: () => addMediaFolder() },
          icon(Folder, 18, 1.5),
          h("span", {}, "Add a folder"),
          h(
            "span",
            { class: "dim small" },
            "Point it at your recordings folder and new clips show up here on their own. You can also drop a folder onto the window."
          )
        )
      );
    return groups;
  };

  // ---- Edits: what came out of Shears, by category
  const editsTab = () => {
    if (!lib) return [h("div", { class: "media-note" }, "Looking…")];
    if (!lib.clips.length && !lib.categories.length)
      return [
        h(
          "div",
          { class: "media-empty static" },
          icon(Scissors, 18, 1.5),
          h("span", {}, "Your edits land here"),
          h(
            "span",
            { class: "dim small" },
            "Export a clip and it's saved in Shears' own library. Sort them into categories as you go, or make one now."
          ),
          h(
            "button",
            { class: "btn btn-secondary btn-sm", onclick: () => newCategory() },
            icon(FolderPlus, 14),
            "New category"
          )
        ),
      ];
    const clipItem = (c: (typeof lib.clips)[number]) =>
      item({
        path: c.path,
        name: c.name,
        meta: `${fmtSize(c.size)} · ${ago(c.modified)}`,
        key: infoKey(c.path, c.modified),
        current: opts.current === c.path,
        open: () => opts.open(c.path),
        addAudio: addAudio(c.path),
        actions: libraryClipActions(c.path, c.category),
      });
    const groups: Node[] = [];
    const loose = lib.clips.filter(c => !c.category);
    if (loose.length)
      groups.push(
        group(
          "edits:",
          lib.categories.length ? "No category" : "All edits",
          loose.length,
          capped(loose, "edits:", clipItem),
          [
            {
              label: "See all in the library",
              icon: ArrowRight,
              run: () => opts.browse("edits:"),
            },
          ]
        )
      );
    for (const cat of lib.categories) {
      const inside = lib.clips.filter(c => c.category === cat);
      groups.push(
        group(
          `edits:${cat}`,
          cat,
          inside.length,
          inside.length
            ? capped(inside, `edits:${cat}`, clipItem)
            : [
                h(
                  "div",
                  { class: "media-note" },
                  "Nothing in here yet. Pick it when exporting, or move clips in from the library."
                ),
              ],
          [
            {
              label: "See all in the library",
              icon: ArrowRight,
              run: () => opts.browse(`edits:${cat}`),
            },
            {
              label: "Open folder",
              icon: FolderOpen,
              run: () => api.openFolder(join(lib.dir, cat)),
            },
            { label: "Rename…", icon: Pencil, run: () => renameCategory(cat) },
            "sep",
            {
              label: "Remove category",
              hint: "keeps the clips",
              icon: X,
              danger: true,
              run: () => removeCategory(cat),
            },
          ]
        )
      );
    }
    return groups;
  };

  // ---- Images: the image library by category, and pictures added from anywhere
  const imagesTab = () => {
    const groups: Node[] = [];
    const libItem = (i: ImageItem) =>
      item({
        path: imagePath(i.id),
        name: i.name,
        meta: `${i.w} × ${i.h}`,
        key: i.id,
        current: false,
        image: true,
        thumb: imageThumb(i),
        open: addImage(imagePath(i.id), i.name),
        actions: [
          {
            label: "Edit in the image editor",
            icon: Pencil,
            run: () => opts.editImage(i.id),
          },
          {
            label: "Show in folder",
            icon: FolderOpen,
            run: () => api.reveal(imagePath(i.id)),
          },
        ],
      });
    const newest = (list: ImageItem[]) =>
      [...list].sort((a, b) => b.updated - a.updated);
    const cats = imageCategories();
    const loose = newest(images.filter(i => !i.category));
    if (loose.length)
      groups.push(
        group(
          "images:",
          cats.length ? "Unsorted" : "Image library",
          loose.length,
          capped(loose, "images:", libItem)
        )
      );
    for (const [cat, n] of cats)
      groups.push(
        group(
          `images:${cat}`,
          cat,
          n,
          capped(
            newest(images.filter(i => i.category === cat)),
            `images:${cat}`,
            libItem
          )
        )
      );
    groups.push(
      group(
        "added",
        "Added",
        added.length,
        added.length
          ? capped(added, "added", p =>
              item({
                path: p,
                name: basename(p),
                meta: ext(p).toUpperCase(),
                key: p,
                current: false,
                image: true,
                open: addImage(p),
                actions: [
                  {
                    label: "Show in folder",
                    icon: FolderOpen,
                    run: () => api.reveal(p),
                  },
                  {
                    label: "Remove from media pool",
                    icon: X,
                    danger: true,
                    run: () => forgetImage(p),
                  },
                ],
              })
            )
          : [
              h(
                "div",
                { class: "media-note" },
                "Drop pictures onto the window or add some with the + above, and they stay around for every clip."
              ),
            ]
      )
    );
    return groups;
  };

  const tabBtn = (id: typeof tab, label: string, count = 0) =>
    h(
      "button",
      {
        class: `pool-tab${tab === id ? " active" : ""}`,
        role: "tab",
        "aria-selected": String(tab === id),
        onclick: () => {
          if (tab === id) return;
          ui.poolTab = id;
          saveSettings();
          changed();
        },
      },
      label,
      count ? h("span", { class: "media-count" }, String(count)) : null
    );
  const action =
    tab === "clips"
      ? h(
          "button",
          {
            class: "icon-btn sm",
            "data-tip":
              "Add a folder: its videos and images always show up here",
            onclick: () => addMediaFolder(),
          },
          icon(FolderPlus, 15)
        )
      : tab === "edits"
        ? h(
            "button",
            {
              class: "icon-btn sm",
              "data-tip": "New category",
              onclick: () => newCategory(),
            },
            icon(FolderPlus, 15)
          )
        : h(
            "button",
            {
              class: "icon-btn sm",
              "data-tip": "Add pictures to keep them handy",
              onclick: () => addPoolImages(),
            },
            icon(ImagePlus, 15)
          );

  const clipCount =
    store.recents.length + poolVideos().filter(f => !isImage(f.path)).length;

  // templates only do something with a clip open, so they get their own shelf then
  const shelfOpen = !ui.collapsed.includes("templates");
  const shelf = opts.addTemplate
    ? h(
        "div",
        { class: `tpl-shelf${shelfOpen ? "" : " collapsed"}` },
        h(
          "div",
          {
            class: "media-group-head tpl-shelf-head",
            role: "button",
            "aria-expanded": String(shelfOpen),
            onclick: () => toggleCollapsed("templates"),
          },
          h("span", { class: "chev" }, icon(ChevronRight, 14)),
          h("span", { class: "media-group-title" }, "Templates"),
          h("span", { class: "media-count" }, "at the playhead")
        ),
        h("div", { class: "tpl-shelf-body" }, templateGrid(opts.addTemplate))
      )
    : null;

  return h(
    "div",
    { class: "media-pool" },
    h(
      "div",
      { class: "media-head" },
      h(
        "div",
        { class: "pool-tabs", role: "tablist" },
        tabBtn("clips", "Clips", clipCount),
        tabBtn("edits", "Edits", lib?.clips.length ?? 0),
        tabBtn("images", "Images", images.length + added.length)
      ),
      action
    ),
    h(
      "div",
      { class: "media-scroll" },
      ...(tab === "edits"
        ? editsTab()
        : tab === "images"
          ? imagesTab()
          : clipsTab())
    ),
    shelf
  );
}
