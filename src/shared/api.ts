import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export type AudioStream = {
  codec: string;
  channels: number;
  title: string | null;
};

export type Probe = {
  duration: number;
  width: number;
  height: number;
  fps: number;
  vcodec: string;
  acodec: string | null;
  audioTracks: number;
  audio: AudioStream[];
  rotation: number;
  size: number;
  container: string;
};

export type Tools = { ffmpeg: string | null; encoder: string };

export type AudioSource = {
  path: string | null;
  track: number;
  offset: number;
  gainDb: number;
};

export type ExportJob = {
  input: string;
  output: string;
  segments: [number, number][];
  copy: boolean;
  encoder: string;
  audio: "mix" | "separate" | "none";
  sources: AudioSource[];
  height: number | null;
  targetMb: number | null;
  rotate: number;
  flip: boolean;
  sourceRotation: number;
  overlays: {
    path: string;
    start: number;
    end: number;
    x: number;
    y: number;
    scale: number;
    opacity: number;
    /** left, top, right, bottom */
    crop: [number, number, number, number];
    rotate: number;
    flip: boolean;
  }[];
  frame: ExportFrame | null;
  metadata: MetaEdit;
  /** burned-in caption stills, back to back on the exported video's timeline */
  captions: { path: string; dur: number }[];
  /** captions for a subtitle track, in source seconds */
  subtitles: { start: number; end: number; text: string }[];
};

export type CaptionStatus = {
  /** "cpu", "cuda", "system" (whisper-cli found on PATH) or null */
  engine: string | null;
  models: string[];
  dir: string;
  canDownloadEngine: boolean;
};

export type TranscribeJob = {
  input: string;
  segments: [number, number][];
  sources: AudioSource[];
  /** a model id, or the path of a model file */
  model: string;
  language: string;
  translate: boolean;
  prompt: string;
};

export type Transcript = {
  words: { w: string; s: number; e: number }[];
  language: string;
};

/** A cropped or reshaped output frame, in pixels of the video after rotation. */
export type ExportFrame = {
  /** x, y, width, height of the part that's kept */
  crop: [number, number, number, number];
  size: [number, number];
  canvas: [number, number];
  at: [number, number];
  bg: string;
};

/** Tag changes on top of a file's own: a string sets a tag, null removes it. */
export type MetaEdit = { strip: boolean; tags: [string, string | null][] };

/** Payload of the "job-progress" event. */
export type JobProgress = { p: number; fps: number; speed: number };

export type MediaFile = {
  path: string;
  name: string;
  size: number;
  modified: number;
};

/** A clip in Shears' own library folder. `category` is its subfolder, "" for none. */
export type LibraryClip = MediaFile & { category: string };

export type ClipLibrary = {
  dir: string;
  categories: string[];
  clips: LibraryClip[];
};

export type AppInfo = {
  name: string;
  version: string;
  /** "release" updates from GitHub; "dev" is a local build */
  channel: "release" | "dev";
};

export type Paths = {
  settings: string;
  data: string;
  cache: string;
  defaultCache: string;
  /** where exports land by default, one subfolder per category */
  clips: string;
};

export const api = {
  tools: () => invoke<Tools>("tools"),
  probe: (path: string) => invoke<Probe>("probe", { path }),
  probeAudio: (path: string) => invoke<Probe>("probe_audio", { path }),
  waveform: async (path: string, track: number) =>
    new Uint8Array(await invoke<ArrayBuffer>("waveform", { path, track })),
  extractAudio: (path: string, track: number, codec: string) =>
    invoke<string>("extract_audio", { path, track, codec }),
  thumbnail: (path: string, at: number) =>
    invoke<string>("thumbnail", { path, at }),
  listMedia: (dir: string) => invoke<MediaFile[]>("list_media", { dir }),
  mediaInfo: (path: string) =>
    invoke<{ duration: number; thumb: string | null }>("media_info", { path }),
  saveFrame: (
    input: string,
    time: number,
    output: string,
    rotate: number,
    flip: boolean
  ) => invoke<void>("save_frame", { input, time, output, rotate, flip }),
  makePreview: (input: string, duration: number, transcode: boolean) =>
    invoke<string>("make_preview", { input, duration, transcode }),
  export: (job: ExportJob) => invoke<number>("export", { job }),
  writeTemp: (name: string, data: Uint8Array) =>
    invoke<string>("write_temp", data, { headers: { "x-name": name } }),
  cancel: () => invoke<void>("cancel"),
  initialFile: () => invoke<string | null>("initial_file"),
  appInfo: () => invoke<AppInfo>("app_info"),
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  reveal: (path: string) => invoke<void>("reveal", { path }),
  openFolder: (path: string) => invoke<void>("open_folder", { path }),
  uniquePath: (path: string) => invoke<string>("unique_path", { path }),
  loadState: () =>
    invoke<{
      settings: Record<string, unknown>;
      recents: unknown;
      paths: Paths;
      /** saved files that couldn't be read and were set aside */
      broken?: string[];
    }>("load_state"),
  saveSettings: (settings: unknown) =>
    invoke<string>("save_settings", { settings }),
  saveRecents: (recents: unknown) => invoke<void>("save_recents", { recents }),
  loadEdit: (path: string) => invoke<unknown | null>("load_edit", { path }),
  saveEdit: (path: string, edit: unknown | null) =>
    invoke<void>("save_edit", { path, edit }),
  forgetEdits: () => invoke<void>("forget_edits"),
  readTags: (path: string) =>
    invoke<Record<string, string>>("read_tags", { path }),
  writeMetadata: (input: string, output: string | null, edit: MetaEdit) =>
    invoke<void>("write_metadata", { input, output, edit }),
  imagesLoad: () =>
    invoke<{ dir: string; index: Record<string, unknown> }>("images_load"),
  imagesSaveIndex: (index: unknown) =>
    invoke<void>("images_save_index", { index }),
  imageWrite: (id: string, png: Uint8Array) =>
    invoke<string>("image_write", png, { headers: { "x-id": id } }),
  imageDocRead: (id: string) =>
    invoke<unknown | null>("image_doc_read", { id }),
  imageDocWrite: (id: string, doc: unknown) =>
    invoke<void>("image_doc_write", { id, doc }),
  imageDelete: (id: string) => invoke<void>("image_delete", { id }),
  fileWrite: (path: string, bytes: Uint8Array) =>
    invoke<void>("file_write", bytes, {
      headers: { "x-path": encodeURIComponent(path) },
    }),
  imageTagsRead: (path: string) =>
    invoke<Record<string, string>>("image_tags_read", { path }),
  imageTagsWrite: (path: string, edit: MetaEdit) =>
    invoke<void>("image_tags_write", { path, edit }),
  copyFile: (from: string, to: string) =>
    invoke<void>("copy_file", { from, to }),
  libraryList: () => invoke<ClipLibrary>("library_list"),
  libraryAddCategory: (name: string) =>
    invoke<string>("library_add_category", { name }),
  libraryRenameCategory: (from: string, to: string) =>
    invoke<string>("library_rename_category", { from, to }),
  libraryRemoveCategory: (name: string) =>
    invoke<void>("library_remove_category", { name }),
  libraryMove: (path: string, category: string) =>
    invoke<string>("library_move", { path, category }),
  libraryRename: (path: string, name: string) =>
    invoke<string>("library_rename", { path, name }),
  libraryTrash: (path: string) => invoke<void>("library_trash", { path }),
  captionStatus: () => invoke<CaptionStatus>("captions_status"),
  captionDownload: (kind: "engine" | "model", id: string) =>
    invoke<void>("captions_download", { kind, id }),
  captionCancelDownload: (kind: "engine" | "model", id: string) =>
    invoke<void>("captions_cancel_download", { kind, id }),
  captionRemove: (kind: "engine" | "model", id: string) =>
    invoke<void>("captions_remove", { kind, id }),
  transcribe: (job: TranscribeJob) =>
    invoke<Transcript>("captions_transcribe", { job }),
  cacheSize: () => invoke<number>("cache_size"),
  clearCache: () => invoke<void>("clear_cache"),
};

export const REPO = "https://github.com/Bluejutzu/shears";

export const fileUrl = (path: string) => convertFileSrc(path);

export const encoderLabel = (enc: string) =>
  ({ h264_nvenc: "NVENC", h264_qsv: "Quick Sync", h264_amf: "AMF" })[enc] ??
  "x264";
