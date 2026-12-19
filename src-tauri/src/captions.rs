//! Auto captions. The speech engine (whisper.cpp) and its models are downloaded only when the
//! user asks for them, checked against the hashes below, and run on this computer. The audio
//! never leaves it: the only network use is fetching the files listed here.

use crate::ffmpeg::{self, AudioSource, Jobs};
use crate::store;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

/// A file we're willing to download, pinned to its exact size and sha256.
struct Pinned {
    id: &'static str,
    name: &'static str,
    size: u64,
    sha256: &'static str,
}

// whisper.cpp's own Windows builds, from their GitHub releases
const ENGINE_RELEASE: &str = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907";
const ENGINES: &[Pinned] = &[
    Pinned {
        id: "cpu",
        name: "whisper-bin-x64.zip",
        size: 9_168_428,
        sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
    },
    Pinned {
        id: "cuda",
        name: "whisper-bin-win-cuda-12.4.0-x64.zip",
        size: 735_571_214,
        sha256: "34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039",
    },
];

// the official Whisper models converted for whisper.cpp (MIT licensed), from Hugging Face
const MODEL_REPO: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
const MODELS: &[Pinned] = &[
    Pinned {
        id: "large-v3-turbo-q5_0",
        name: "ggml-large-v3-turbo-q5_0.bin",
        size: 574_041_195,
        sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
    },
    Pinned {
        id: "large-v3-turbo",
        name: "ggml-large-v3-turbo.bin",
        size: 1_624_555_275,
        sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69",
    },
    Pinned {
        id: "large-v3-q5_0",
        name: "ggml-large-v3-q5_0.bin",
        size: 1_081_140_203,
        sha256: "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1",
    },
    Pinned {
        id: "medium-q5_0",
        name: "ggml-medium-q5_0.bin",
        size: 539_212_467,
        sha256: "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f",
    },
    Pinned {
        id: "medium.en-q5_0",
        name: "ggml-medium.en-q5_0.bin",
        size: 539_225_533,
        sha256: "76733e26ad8fe1c7a5bf7531a9d41917b2adc0f20f2e4f5531688a8c6cd88eb0",
    },
    Pinned {
        id: "small-q5_1",
        name: "ggml-small-q5_1.bin",
        size: 190_085_487,
        sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    },
    Pinned {
        id: "small.en-q5_1",
        name: "ggml-small.en-q5_1.bin",
        size: 190_098_681,
        sha256: "bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30",
    },
    Pinned {
        id: "base-q5_1",
        name: "ggml-base-q5_1.bin",
        size: 59_707_625,
        sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
    },
    Pinned {
        id: "base.en-q5_1",
        name: "ggml-base.en-q5_1.bin",
        size: 59_721_011,
        sha256: "4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f",
    },
    Pinned {
        id: "tiny-q5_1",
        name: "ggml-tiny-q5_1.bin",
        size: 32_152_673,
        sha256: "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
    },
    Pinned {
        id: "tiny.en-q5_1",
        name: "ggml-tiny.en-q5_1.bin",
        size: 32_166_155,
        sha256: "c77c5766f1cef09b6b7d47f21b546cbddd4157886b3b5d6d4f709e91e66c7c2b",
    },
];

/// Downloads running right now, and the ones asked to stop.
#[derive(Default)]
pub struct Downloads {
    active: Mutex<HashSet<String>>,
    cancelled: Mutex<HashSet<String>>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    // models are big, so they go in the local (not roaming) app data
    let dir = app.path().app_local_data_dir().map_err(err)?.join("captions");
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

fn models_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(root(app)?.join("models"))
}

fn engines_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(root(app)?.join("engine"))
}

fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() {
            if let Some(f) = find_file(&p, name) {
                return Some(f);
            }
        } else if p.file_name().is_some_and(|n| n.eq_ignore_ascii_case(name)) {
            return Some(p);
        }
    }
    None
}

const CLI: &str = if cfg!(windows) { "whisper-cli.exe" } else { "whisper-cli" };

/// The installed engine: one we downloaded, or a whisper-cli the user has on PATH.
fn engine<R: Runtime>(app: &AppHandle<R>) -> Option<(String, PathBuf)> {
    let dir = engines_dir(app).ok()?;
    for e in ENGINES {
        if let Some(cli) = find_file(&dir.join(e.id), CLI) {
            return Some((e.id.into(), cli));
        }
    }
    ffmpeg::find_bin("whisper-cli").map(|p| ("system".into(), p))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// "cpu", "cuda", "system" (found on PATH) or none
    engine: Option<String>,
    /// ids of the downloaded models
    models: Vec<String>,
    dir: String,
    /// whether the engine can be downloaded here (only Windows builds exist)
    can_download_engine: bool,
}

#[tauri::command]
pub async fn captions_status(app: AppHandle) -> Result<Status, String> {
    ffmpeg::blocking(move || {
        let dir = models_dir(&app)?;
        let models = MODELS.iter().filter(|m| dir.join(m.name).is_file()).map(|m| m.id.to_string()).collect();
        Ok(Status {
            engine: engine(&app).map(|e| e.0),
            models,
            dir: root(&app)?.to_string_lossy().into(),
            can_download_engine: cfg!(windows),
        })
    })
    .await
}

#[derive(Serialize, Clone)]
struct DownloadProgress {
    id: String,
    got: u64,
    total: u64,
}

/// Downloads an engine build ("engine") or a model ("model") from the pinned list.
#[tauri::command]
pub async fn captions_download(app: AppHandle, downloads: State<'_, Downloads>, kind: String, id: String) -> Result<(), String> {
    let list = if kind == "engine" { ENGINES } else { MODELS };
    let file = list.iter().find(|f| f.id == id).ok_or("Unknown download")?;
    if kind == "engine" && !cfg!(windows) {
        return Err("Install whisper.cpp yourself (for example: brew install whisper-cpp) and Shears will find it.".into());
    }
    let key = format!("{kind}:{id}");
    if !downloads.active.lock().unwrap().insert(key.clone()) {
        return Err("Already downloading".into());
    }
    downloads.cancelled.lock().unwrap().remove(&key);
    let result = download(&app, &downloads, &key, &kind, file).await;
    downloads.active.lock().unwrap().remove(&key);
    result
}

async fn download(app: &AppHandle, downloads: &Downloads, key: &str, kind: &str, file: &Pinned) -> Result<(), String> {
    let url = if kind == "engine" { format!("{ENGINE_RELEASE}/{}", file.name) } else { format!("{MODEL_REPO}/{}", file.name) };
    let dir = if kind == "engine" { engines_dir(app)? } else { models_dir(app)? };
    std::fs::create_dir_all(&dir).map_err(err)?;
    let part = dir.join(format!("{}.part", file.name));

    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder().user_agent("Shears").build().map_err(err)?;
    let fetched = async {
        let mut res = client.get(&url).send().await.map_err(err)?.error_for_status().map_err(err)?;
        let mut out = std::fs::File::create(&part).map_err(err)?;
        let mut hash = Sha256::new();
        let mut got = 0u64;
        let mut told = 0u64;
        while let Some(chunk) = res.chunk().await.map_err(err)? {
            if downloads.cancelled.lock().unwrap().contains(key) {
                return Err("Cancelled".to_string());
            }
            out.write_all(&chunk).map_err(err)?;
            hash.update(&chunk);
            got += chunk.len() as u64;
            if got > file.size {
                return Err("The download is bigger than it should be".to_string());
            }
            if got - told >= 512 * 1024 || got == file.size {
                told = got;
                let _ = app.emit("caption-download", DownloadProgress { id: key.into(), got, total: file.size });
            }
        }
        out.flush().map_err(err)?;
        let sum: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if got != file.size || sum != file.sha256 {
            return Err("The download didn't match what was expected, so it wasn't used. Try again.".to_string());
        }
        Ok(())
    }
    .await;
    if let Err(e) = fetched {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }

    if kind == "model" {
        return std::fs::rename(&part, dir.join(file.name)).map_err(err);
    }
    // an engine: unpack it next to the others, then keep only this one
    let id = file.id.to_string();
    ffmpeg::blocking(move || {
        let tmp = dir.join(format!("{id}.unpacking"));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).map_err(err)?;
        // Windows' own tar reads zip files
        let tar = std::env::var_os("SystemRoot").map(|r| PathBuf::from(r).join("System32").join("tar.exe")).unwrap_or_else(|| "tar".into());
        let ok = ffmpeg::command(&tar).arg("-xf").arg(&part).arg("-C").arg(&tmp).status().is_ok_and(|s| s.success());
        let _ = std::fs::remove_file(&part);
        if !ok || find_file(&tmp, CLI).is_none() {
            let _ = std::fs::remove_dir_all(&tmp);
            return Err("Couldn't unpack the speech engine".to_string());
        }
        for e in ENGINES {
            let _ = std::fs::remove_dir_all(dir.join(e.id));
        }
        std::fs::rename(&tmp, dir.join(&id)).map_err(err)
    })
    .await
}

#[tauri::command]
pub fn captions_cancel_download(downloads: State<Downloads>, kind: String, id: String) {
    downloads.cancelled.lock().unwrap().insert(format!("{kind}:{id}"));
}

#[tauri::command]
pub async fn captions_remove(app: AppHandle, kind: String, id: String) -> Result<(), String> {
    ffmpeg::blocking(move || {
        if kind == "engine" {
            let e = ENGINES.iter().find(|e| e.id == id).ok_or("Unknown engine")?;
            let _ = std::fs::remove_dir_all(engines_dir(&app)?.join(e.id));
        } else {
            let m = MODELS.iter().find(|m| m.id == id).ok_or("Unknown model")?;
            let _ = std::fs::remove_file(models_dir(&app)?.join(m.name));
        }
        Ok(())
    })
    .await
}

// ---- transcribing

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeJob {
    input: String,
    /// source ranges to listen to, back to back
    segments: Vec<[f64; 2]>,
    sources: Vec<AudioSource>,
    /// a model id from the list, or the path of a model file the user pointed us at
    model: String,
    /// a language code, or "auto"
    language: String,
    translate: bool,
    /// names and words to expect, so they get spelled right
    prompt: String,
}

#[derive(Serialize)]
pub struct Word {
    w: String,
    s: f64,
    e: f64,
}

#[derive(Serialize)]
pub struct Transcript {
    words: Vec<Word>,
    language: String,
}

#[derive(Serialize, Clone)]
struct TranscribeProgress {
    p: f64,
}

fn model_path<R: Runtime>(app: &AppHandle<R>, model: &str) -> Result<PathBuf, String> {
    if let Some(m) = MODELS.iter().find(|m| m.id == model) {
        let p = models_dir(app)?.join(m.name);
        return if p.is_file() { Ok(p) } else { Err("That model isn't downloaded yet".into()) };
    }
    let p = PathBuf::from(model);
    if p.is_file() {
        Ok(p)
    } else {
        Err(format!("Couldn't find the model file {model}"))
    }
}

/// Where a moment of the joined-up audio comes from in the source, and the end of that part.
fn to_source(segs: &[[f64; 2]], t: f64) -> (f64, f64) {
    let mut acc = 0.0;
    for s in segs {
        if t < acc + (s[1] - s[0]) {
            return (s[0] + (t - acc), s[1]);
        }
        acc += s[1] - s[0];
    }
    let last = segs.last().copied().unwrap_or([0.0, 0.0]);
    (last[1], last[1])
}

/// whisper.cpp's JSON with one word per entry (`-ml 1 -sow`), mapped back onto the source.
fn read_words(v: &Value, segs: &[[f64; 2]]) -> Vec<Word> {
    v["transcription"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| {
            let w = x["text"].as_str()?.trim();
            // [BLANK_AUDIO] and friends aren't speech
            if w.is_empty() || (w.starts_with('[') && w.ends_with(']')) {
                return None;
            }
            let from = x["offsets"]["from"].as_f64()? / 1000.0;
            let to = x["offsets"]["to"].as_f64()? / 1000.0;
            let (s, end) = to_source(segs, from);
            // keep the end inside the same part, so a word never spans a cut
            let e = (s + (to - from).max(0.05)).min(end);
            Some(Word { w: w.into(), s: (s * 1000.0).round() / 1000.0, e: (e * 1000.0).round() / 1000.0 })
        })
        .collect()
}

#[tauri::command]
pub async fn captions_transcribe(app: AppHandle, job: TranscribeJob) -> Result<Transcript, String> {
    ffmpeg::blocking(move || {
        let jobs = app.state::<Jobs>();
        jobs.cancelled.store(false, Ordering::SeqCst);
        if job.segments.is_empty() {
            return Err("There's nothing to listen to".into());
        }
        let (_, cli) = engine(&app).ok_or("The speech engine isn't installed yet. Get it in Settings → Captions.")?;
        let model = model_path(&app, &job.model)?;
        let dir = store::cache_dir(&app)?.join(format!("captions-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(err)?;
        let result = transcribe(&app, &jobs, &job, &cli, &model, &dir);
        let _ = std::fs::remove_dir_all(&dir);
        result
    })
    .await
}

fn transcribe<R: Runtime>(
    app: &AppHandle<R>,
    jobs: &Jobs,
    job: &TranscribeJob,
    cli: &Path,
    model: &Path,
    dir: &Path,
) -> Result<Transcript, String> {
    let wav = dir.join("speech.wav");
    ffmpeg::speech_wav(app, jobs, &job.input, &job.segments, job.sources.clone(), &wav, 0.08)?;
    if jobs.cancelled.load(Ordering::SeqCst) {
        return Err("Cancelled".into());
    }
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let lang = if job.language.trim().is_empty() { "auto" } else { job.language.trim() };
    let mut cmd = ffmpeg::command(cli);
    // its libraries sit next to it
    if let Some(d) = cli.parent() {
        cmd.current_dir(d);
    }
    cmd.arg("-m").arg(model).arg("-f").arg(&wav).arg("-of").arg(dir.join("out"));
    cmd.args(["-oj", "-ml", "1", "-sow", "-pp", "-l", lang, "-t", &threads.to_string()]);
    if job.translate {
        cmd.arg("-tr");
    }
    if !job.prompt.trim().is_empty() {
        cmd.arg("--prompt").arg(job.prompt.trim());
    }
    let mut child =
        cmd.stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Couldn't start the speech engine: {e}"))?;
    let stderr = child.stderr.take().unwrap();
    *jobs.child.lock().unwrap() = Some(child);

    let mut log = Vec::new();
    for line in BufReader::new(stderr).lines().map_while(Result::ok) {
        if let Some(rest) = line.split("progress =").nth(1) {
            if let Ok(pct) = rest.trim().trim_end_matches('%').trim().parse::<f64>() {
                let _ = app.emit("caption-progress", TranscribeProgress { p: 0.08 + 0.92 * (pct / 100.0).clamp(0.0, 1.0) });
            }
        } else if !line.trim().is_empty() {
            log.push(line);
            if log.len() > 40 {
                log.remove(0);
            }
        }
    }
    let Some(mut child) = jobs.child.lock().unwrap().take() else {
        return Err("Cancelled".into());
    };
    let status = child.wait().map_err(err)?;
    if !status.success() {
        return Err(ffmpeg::last_lines(&log.join("\n")));
    }
    let mut text = String::new();
    std::fs::File::open(dir.join("out.json"))
        .and_then(|mut f| f.read_to_string(&mut text))
        .map_err(|_| "The speech engine didn't write any captions")?;
    let v: Value = serde_json::from_str(&text).map_err(err)?;
    Ok(Transcript { words: read_words(&v, &job.segments), language: v["result"]["language"].as_str().unwrap_or(lang).into() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_map_back_onto_the_source() {
        let v: Value = serde_json::from_str(
            r#"{"result":{"language":"en"},"transcription":[
                {"offsets":{"from":0,"to":400},"text":" Hello,"},
                {"offsets":{"from":400,"to":600},"text":" [BLANK_AUDIO]"},
                {"offsets":{"from":1800,"to":2600},"text":" world."}
            ]}"#,
        )
        .unwrap();
        // two kept parts: 10-12s and 20-25s
        let words = read_words(&v, &[[10.0, 12.0], [20.0, 25.0]]);
        assert_eq!(words.len(), 2);
        assert_eq!((words[0].w.as_str(), words[0].s, words[0].e), ("Hello,", 10.0, 10.4));
        // starts 0.2s before the cut, so it's cut off there instead of running into removed video
        assert_eq!((words[1].s, words[1].e), (11.8, 12.0));
    }
}
