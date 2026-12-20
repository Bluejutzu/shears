import {
  Copy,
  Ellipsis,
  FileMusic,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  Image as ImageIcon,
  ImagePlus,
  Images,
  Inbox,
  Pencil,
  Play,
  RefreshCw,
  Scissors,
  Search,
  Shapes,
  Tag,
  X,
  type IconNode,
} from "lucide";

import {
  imageCategories,
  imagePath,
  imageThumb,
  libraryImages,
  type ImageItem,
} from "../images";
import { api, fileUrl } from "../shared/api";
import { saveSettings, store } from "../shared/settings";
import {
  ago,
  basename,
  fmtSize,
  h,
  icon,
  join,
  menu,
  modal,
  select,
  swapIn,
  type MenuItem,
} from "../shared/ui";
import { editImageInEditor } from "./chrome";
import { addAudioTrack, addImage, addTemplate } from "./editor";
import { openFile, recents } from "./home";
import {
  addMediaFolder,
  addPoolImages,
  clipLibrary,
  folderListing,
  forgetImage,
  infoKey,
  isImage,
  libraryClipActions,
  moveClip,
  newCategory,
  onMediaChange,
  refreshMedia,
  removeCategory,
  removeFolder,
  renameCategory,
  templateGrid,
  watchInfo,
  needClip,
} from "./media";
import { session } from "./state";

// ---- the library window: everything the sidebar only has room for a few of

type Kind = "clip" | "edit" | "image" | "picture";

/** One thing in the library, whatever section it's in. */
type Entry = {
  kind: Kind;
  path: string;
  name: string;
  /** where it sits, e.g. "edits:Highlights" */
  section: string;
  where: string;
  size: number;
  time: number;
  key: string;
  category?: string;
  image?: ImageItem;
  /** removes it from a list (recents, added pictures), not from disk */
  forget?: () => void;
};

type Sort = "new" | "name" | "size";
let sort: Sort = "new";

const CATEGORY_NEW = "\u0000new";

/** replaceChildren, skipping the parts that aren't there */
const fill = (el: HTMLElement, ...kids: (Node | null | false | undefined)[]) =>
  el.replaceChildren(...(kids.filter(Boolean) as Node[]));

function entries(): Entry[] {
  const out: Entry[] = [];
  const lib = clipLibrary();
  for (const c of lib?.clips ?? [])
    out.push({
      kind: "edit",
      path: c.path,
      name: c.name,
      section: `edits:${c.category}`,
      where: c.category || "Edits",
      size: c.size,
      time: c.modified,
      key: infoKey(c.path, c.modified),
      category: c.category,
    });
  for (const r of store.recents)
    out.push({
      kind: "clip",
      path: r.path,
      name: basename(r.path),
      section: "recent",
      where: "Recent",
      size: 0,
      time: r.at,
      key: infoKey(r.path),
      forget: () => recents.remove(r.path),
    });
  for (const dir of store.settings.mediaFolders) {
    const l = folderListing(dir);
    for (const f of Array.isArray(l) ? l : [])
      out.push({
        kind: isImage(f.path) ? "picture" : "clip",
        path: f.path,
        name: f.name,
        section: `folder:${dir}`,
        where: basename(dir) || dir,
        size: f.size,
        time: f.modified,
        key: infoKey(f.path, f.modified),
      });
  }
  for (const i of libraryImages())
    out.push({
      kind: "image",
      path: imagePath(i.id),
      name: i.name,
      section: `images:${i.category}`,
      where: i.category || "Image library",
      size: i.w * i.h,
      time: i.updated,
      key: i.id,
      image: i,
    });
  for (const p of store.settings.mediaImages)
    out.push({
      kind: "picture",
      path: p,
      name: basename(p),
      section: "added",
      where: "Added",
      size: 0,
      time: 0,
      key: p,
      forget: () => forgetImage(p),
    });
  return out;
}

function inSection(e: Entry, section: string) {
  if (section === "edits") return e.kind === "edit";
  if (section === "images") return e.kind === "image";
  return e.section === section;
}

function sorted(list: Entry[]) {
  const out = [...list];
  if (sort === "name") out.sort((a, b) => a.name.localeCompare(b.name));
  else if (sort === "size") out.sort((a, b) => b.size - a.size);
  // recents and added pictures keep their own order (newest first already)
  else out.sort((a, b) => b.time - a.time);
  return out;
}

const SORTS: { label: string; value: Sort }[] = [
  { label: "Newest first", value: "new" },
  { label: "Name", value: "name" },
  { label: "Size", value: "size" },
];

export function openLibrary(section?: string) {
  let current = section ?? store.settings.ui.librarySection ?? "edits";
  let query = "";
  const nav = h("div", { class: "settings-nav-list lib-nav-list" });
  const pane = h("div", { class: "lib-pane" });
  const search = h("input", {
    class: "input",
    placeholder: "Search everything",
    spellcheck: "false",
    oninput: (e: Event) => {
      query = (e.target as HTMLInputElement).value;
      render();
      pane.scrollTop = 0;
    },
  }) as HTMLInputElement;
  const body = h(
    "div",
    { class: "settings library" },
    h(
      "div",
      { class: "settings-nav lib-nav" },
      h("label", { class: "settings-search" }, icon(Search, 15), search),
      nav
    ),
    pane
  );

  const go = (s: string) => {
    current = s;
    query = search.value = "";
    store.settings.ui.librarySection = s;
    saveSettings();
    render();
    pane.scrollTop = 0;
    swapIn(pane);
  };

  // ---- what each kind of entry does

  const primary = (e: Entry) => {
    if (e.kind === "clip" || e.kind === "edit") {
      close();
      openFile(e.path);
    } else if (!session) {
      if (e.image) {
        close();
        editImageInEditor(e.image.id);
      } else needClip();
    } else {
      close();
      addImage(undefined, e.path, e.image ? { name: e.image.name } : undefined);
    }
  };

  const actions = (e: Entry): MenuItem[] => {
    const video = e.kind === "clip" || e.kind === "edit";
    const isOpen = session?.path === e.path;
    return [
      video
        ? { label: "Open", icon: Play, disabled: isOpen, run: () => primary(e) }
        : {
            label: "Add to the clip",
            icon: ImagePlus,
            disabled: !session,
            run: () => primary(e),
          },
      video &&
        !!session &&
        !isOpen && {
          label: "Add its audio as a track",
          icon: FileMusic,
          run: () => {
            close();
            addAudioTrack(undefined, e.path);
          },
        },
      !!e.image && {
        label: "Edit in the image editor",
        icon: Pencil,
        run: () => {
          close();
          editImageInEditor(e.image!.id);
        },
      },
      {
        label: "Copy path",
        icon: Copy,
        run: () => navigator.clipboard?.writeText(e.path),
      },
      "sep",
      ...(e.kind === "edit"
        ? libraryClipActions(e.path, e.category ?? "")
        : [
            {
              label: "Show in folder",
              icon: FolderOpen,
              run: () => api.reveal(e.path),
            } as MenuItem,
            e.forget
              ? {
                  label:
                    e.kind === "clip"
                      ? "Remove from recents"
                      : "Remove from media pool",
                  icon: X,
                  danger: true,
                  run: e.forget,
                }
              : null,
          ]),
    ];
  };

  // ---- dragging an edit onto a category in the list moves it there

  let dragged = false;
  const dragToCategory = (card: HTMLElement, e: Entry) => {
    card.addEventListener("pointerdown", down => {
      if (down.button !== 0 || (down.target as HTMLElement).closest(".more"))
        return;
      const sx = down.clientX;
      const sy = down.clientY;
      let ghost: HTMLElement | null = null;
      let over: HTMLElement | null = null;
      const move = (m: PointerEvent) => {
        if (!ghost) {
          if (Math.hypot(m.clientX - sx, m.clientY - sy) < 6) return;
          const thumb = card.querySelector("img")?.cloneNode() as
            | HTMLElement
            | undefined;
          ghost = h(
            "div",
            { class: "lib-ghost" },
            h(
              "div",
              { class: "lib-ghost-thumb" },
              thumb ?? icon(Film, 16, 1.5)
            ),
            h("span", {}, e.name)
          );
          document.body.append(ghost);
          body.classList.add("lib-dragging");
          card.classList.add("lifted");
        }
        ghost.style.transform = `translate(${m.clientX + 14}px, ${m.clientY + 12}px)`;
        const hit =
          document
            .elementFromPoint(m.clientX, m.clientY)
            ?.closest<HTMLElement>("[data-drop]") ?? null;
        if (hit !== over) {
          over?.classList.remove("drop-over");
          over = hit;
          over?.classList.add("drop-over");
        }
      };
      const up = async () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        if (!ghost) return;
        dragged = true;
        setTimeout(() => (dragged = false), 0);
        ghost.remove();
        body.classList.remove("lib-dragging");
        card.classList.remove("lifted");
        over?.classList.remove("drop-over");
        const to = over?.dataset.drop;
        if (to == null) return;
        if (to === CATEGORY_NEW) {
          const made = await newCategory();
          if (made) moveClip(e.path, made);
        } else if (to !== (e.category ?? "")) moveClip(e.path, to);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    });
  };

  const card = (e: Entry, showWhere: boolean) => {
    const video = e.kind === "clip" || e.kind === "edit";
    const isOpen = session?.path === e.path;
    const thumbSrc = e.image
      ? imageThumb(e.image)
      : !video
        ? fileUrl(e.path)
        : null;
    const more = h(
      "button",
      {
        class: "icon-btn sm more",
        "aria-label": "More",
        onclick: (ev: MouseEvent) => {
          ev.stopPropagation();
          menu(more, actions(e), { align: "end" });
        },
      },
      icon(Ellipsis, 15)
    );
    const meta = [
      showWhere ? e.where : null,
      e.image ? `${e.image.w} × ${e.image.h}` : e.size ? fmtSize(e.size) : null,
      e.time ? ago(e.time) : null,
    ].filter(Boolean);
    const el = h(
      "div",
      {
        class: `lib-card${isOpen ? " current" : ""}${video ? "" : " picture"}`,
        role: "button",
        tabindex: "0",
        title: e.path,
        onclick: () => !dragged && primary(e),
        onkeydown: (ev: KeyboardEvent) => {
          if (ev.key === "Enter") primary(e);
        },
        oncontextmenu: (ev: MouseEvent) => {
          ev.preventDefault();
          menu({ x: ev.clientX, y: ev.clientY }, actions(e));
        },
      },
      h(
        "div",
        { class: "lib-thumb-wrap" },
        h(
          "div",
          { class: `media-thumb lib-thumb${video ? "" : " image"}` },
          thumbSrc
            ? h("img", {
                src: thumbSrc,
                alt: "",
                draggable: "false",
                loading: "lazy",
                onerror: (ev: Event) =>
                  (ev.target as HTMLElement).replaceWith(
                    icon(ImageIcon, 22, 1.5)
                  ),
              })
            : icon(Film, 22, 1.5)
        ),
        video ? h("span", { class: "media-dur lib-dur" }) : null,
        isOpen ? h("span", { class: "lib-badge" }, "Open") : null
      ),
      h(
        "div",
        { class: "lib-card-text" },
        h("div", { class: "lib-card-name" }, e.name),
        h("div", { class: "lib-card-meta" }, meta.join(" · "))
      ),
      more
    );
    if (video) watchInfo(el, e.path, e.key);
    if (e.kind === "edit") dragToCategory(el, e);
    return el;
  };

  // ---- the list on the left

  const navBtn = (
    id: string,
    ic: IconNode,
    label: string,
    count: number | null,
    drop?: string
  ) =>
    h(
      "button",
      {
        class: `settings-tab lib-tab${!query && current === id ? " active" : ""}`,
        "data-drop": drop ?? null,
        title: label,
        onclick: () => go(id),
      },
      icon(ic, 18),
      h("span", { class: "lib-tab-label" }, label),
      count != null ? h("span", { class: "media-count" }, String(count)) : null
    );

  const addBtn = (label: string, run: () => void, drop?: string) =>
    h(
      "button",
      {
        class: "settings-tab lib-tab lib-add",
        "data-drop": drop ?? null,
        onclick: run,
      },
      icon(FolderPlus, 18),
      h("span", { class: "lib-tab-label" }, label)
    );

  function drawNav(all: Entry[]) {
    const lib = clipLibrary();
    const count = (s: string) => all.filter(e => inSection(e, s)).length;
    const cats = lib?.categories ?? [];
    fill(
      nav,
      h("div", { class: "settings-group" }, "Edits"),
      navBtn("edits", Scissors, "All edits", count("edits")),
      cats.length || count("edits:")
        ? navBtn("edits:", Inbox, "No category", count("edits:"), "")
        : null,
      ...cats.map(c => navBtn(`edits:${c}`, Folder, c, count(`edits:${c}`), c)),
      addBtn(
        "New category",
        async () => {
          const c = await newCategory();
          if (c) go(`edits:${c}`);
        },
        CATEGORY_NEW
      ),
      h("div", { class: "settings-group" }, "Clips"),
      navBtn("recent", History, "Recent", count("recent")),
      ...store.settings.mediaFolders.map(d =>
        navBtn(`folder:${d}`, Folder, basename(d) || d, count(`folder:${d}`))
      ),
      addBtn("Add a folder", () => addMediaFolder()),
      h("div", { class: "settings-group" }, "Images"),
      navBtn("images", Images, "Image library", count("images")),
      ...imageCategories().map(([c, n]) => navBtn(`images:${c}`, Tag, c, n)),
      navBtn("added", ImagePlus, "Added", count("added")),
      h("div", { class: "settings-group" }, "Overlays"),
      navBtn("templates", Shapes, "Templates", null)
    );
  }

  // ---- the section on the right

  const titleOf = (s: string) => {
    if (s === "edits") return "All edits";
    if (s === "edits:") return "No category";
    if (s.startsWith("edits:")) return s.slice(6);
    if (s === "recent") return "Recent";
    if (s.startsWith("folder:")) return basename(s.slice(7)) || s.slice(7);
    if (s === "images") return "Image library";
    if (s === "images:") return "Unsorted images";
    if (s.startsWith("images:")) return s.slice(7);
    if (s === "added") return "Added pictures";
    return "Templates";
  };

  const headActions = (s: string): Node[] => {
    const lib = clipLibrary();
    const btn = (
      ic: IconNode,
      label: string,
      run: () => void,
      cls = "btn-ghost"
    ) =>
      h(
        "button",
        { class: `btn ${cls} btn-sm`, onclick: run },
        icon(ic, 14),
        label
      );
    if (s === "edits" || s === "edits:")
      return [
        btn(FolderPlus, "New category", async () => {
          const c = await newCategory();
          if (c) go(`edits:${c}`);
        }),
        btn(FolderOpen, "Open folder", () =>
          api.openFolder(lib?.dir ?? store.paths.clips)
        ),
      ];
    if (s.startsWith("edits:")) {
      const cat = s.slice(6);
      const dir = join(lib?.dir ?? store.paths.clips, cat);
      const more = h(
        "button",
        {
          class: "icon-btn sm",
          "aria-label": "More",
          onclick: () =>
            menu(
              more,
              [
                {
                  label: "Rename…",
                  icon: Pencil,
                  run: async () => {
                    const to = await renameCategory(cat);
                    if (to) go(`edits:${to}`);
                  },
                },
                "sep",
                {
                  label: "Remove category",
                  hint: "keeps the clips",
                  icon: X,
                  danger: true,
                  run: async () => {
                    await removeCategory(cat);
                    go("edits");
                  },
                },
              ],
              { align: "end" }
            ),
        },
        icon(Ellipsis, 15)
      );
      return [btn(FolderOpen, "Open folder", () => api.openFolder(dir)), more];
    }
    if (s.startsWith("folder:")) {
      const dir = s.slice(7);
      return [
        btn(RefreshCw, "Refresh", () => refreshMedia()),
        btn(FolderOpen, "Open folder", () => api.openFolder(dir)),
        btn(X, "Remove", () => {
          removeFolder(dir);
          go("recent");
        }),
      ];
    }
    if (s === "added")
      return [btn(ImagePlus, "Add pictures", () => addPoolImages())];
    return [];
  };

  const empty = (s: string) => {
    const text =
      s === "edits"
        ? "Nothing exported yet. Export a clip (Ctrl E) and it lands here."
        : s.startsWith("edits:")
          ? "Nothing in here yet. Pick this category when exporting, or drag clips onto it from All edits."
          : s === "recent"
            ? "Clips you open show up here."
            : s.startsWith("folder:")
              ? "No videos or pictures in this folder yet."
              : s.startsWith("images")
                ? "Pictures you save in the image editor, and frames you save from a clip, show up here."
                : "Drop pictures onto the window or add some, and they stay around for every clip.";
    return h("div", { class: "lib-empty" }, text);
  };

  function drawPane(all: Entry[]) {
    const top = pane.scrollTop;
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const searching = words.length > 0;
    const sortPick = select(SORTS, sort, v => {
      sort = v;
      render();
    });

    if (!searching && current === "templates") {
      pane.replaceChildren(
        h(
          "div",
          { class: "lib-head" },
          h("div", { class: "lib-title" }, "Templates")
        ),
        session
          ? h(
              "div",
              { class: "lib-hint" },
              "Click one to put it on the clip at the playhead."
            )
          : h(
              "div",
              { class: "lib-hint" },
              "Open a video first, then pick one to put it on the clip."
            ),
        templateGrid(
          session
            ? id => {
                close();
                addTemplate(id);
              }
            : undefined,
          "lib-tpls"
        )
      );
      return;
    }

    const list = sorted(
      searching
        ? all.filter(e => {
            const text =
              `${e.name} ${e.where} ${e.image?.tags.join(" ") ?? ""}`.toLowerCase();
            return words.every(w => text.includes(w));
          })
        : all.filter(e => inSection(e, current))
    );
    const title = searching
      ? `Results for “${query.trim()}”`
      : titleOf(current);
    fill(
      pane,
      h(
        "div",
        { class: "lib-head" },
        h("div", { class: "lib-title" }, title),
        h("span", { class: "media-count" }, String(list.length)),
        h("div", { class: "spacer" }),
        ...(searching ? [] : headActions(current)),
        list.length > 1 ? sortPick : null
      ),
      !searching &&
        current.startsWith("edits") &&
        (clipLibrary()?.categories.length ?? 0) > 0 &&
        list.length
        ? h(
            "div",
            { class: "lib-hint" },
            "Drag a clip onto a category on the left to move it there."
          )
        : null,
      list.length
        ? h(
            "div",
            { class: "lib-grid" },
            ...list.map(e =>
              card(e, searching || current === "edits" || current === "images")
            )
          )
        : searching
          ? h("div", { class: "lib-empty" }, "Nothing matches that.")
          : empty(current)
    );
    pane.scrollTop = top;
  }

  function render() {
    const all = entries();
    drawNav(all);
    drawPane(all);
  }

  render();
  const stop = onMediaChange(() => body.isConnected && render());
  const { close, card: frame } = modal("Library", body, {
    wide: true,
    onClose: () => stop(),
  });
  frame.classList.add("settings-modal", "library-modal");
  requestAnimationFrame(() => search.focus());
  body.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      search.focus();
      search.select();
    }
  });
  refreshMedia();
}
