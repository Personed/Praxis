//! Rust port of `src/main/local-models/tool-filter-worker.ts`.
//!
//! Speaks the same protocol as the JS worker, over newline-delimited JSON on
//! stdio: one `MainToWorker` message per stdin line, one `WorkerToMain` reply
//! per stdout line. Owns the ONNX Runtime session + tokenizer + embed cache
//! out of the sidecar process, just like the utilityProcess version.

use base64::Engine;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const EMBED_CACHE_FILE: &str = "embeddings.json";
const EMBED_CACHE_VERSION: u32 = 2;
const EMBED_CACHE_MAX_ENTRIES: usize = 2_000;
const DEFAULT_QUERY_MAX_LENGTH: usize = 160;
const DEFAULT_DOC_MAX_LENGTH: usize = 192;

#[derive(Deserialize)]
struct WorkerDoc {
    name: String,
    doc: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
enum Req {
    #[serde(rename = "probe")]
    Probe { id: i64 },
    #[serde(rename = "load")]
    Load {
        id: i64,
        dir: String,
        #[serde(default)]
        cache_dir: Option<String>,
        #[serde(default)]
        cache_identity: Option<String>,
        #[serde(default)]
        doc_max_length: Option<usize>,
        #[serde(default)]
        query_max_length: Option<usize>,
    },
    #[serde(rename = "warm")]
    Warm { id: i64, docs: Vec<WorkerDoc> },
    #[serde(rename = "memory")]
    Memory {
        id: i64,
        texts: Vec<String>,
        query: bool,
    },
    #[serde(rename = "select")]
    Select {
        id: i64,
        query: String,
        docs: Vec<WorkerDoc>,
        k: usize,
        budget_ms: f64,
    },
    #[serde(rename = "ping")]
    Ping { id: i64 },
    #[serde(rename = "stats")]
    Stats { id: i64 },
}

struct LocalModelError {
    code: &'static str,
    message: String,
}

impl LocalModelError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

fn rss_bytes() -> u64 {
    #[cfg(unix)]
    unsafe {
        let mut usage: libc::rusage = std::mem::zeroed();
        if libc::getrusage(libc::RUSAGE_SELF, &mut usage) == 0 {
            let kb = usage.ru_maxrss as u64;
            #[cfg(target_os = "macos")]
            return kb; // macOS reports bytes already
            #[cfg(not(target_os = "macos"))]
            return kb * 1024;
        }
    }
    #[cfg(not(unix))]
    return 0;
    #[cfg(unix)]
    0
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn sha256_hex(text: &str) -> String {
    let mut h = Sha256::new();
    h.update(text.as_bytes());
    format!("{:x}", h.finalize())
}

// ---- embed cache (same on-disk format as embed-cache.ts) ----

struct EmbedCache {
    path: PathBuf,
    identity: String,
    dim: usize,
    entries: HashMap<String, (Vec<f32>, u64)>,
    dirty: bool,
}

impl EmbedCache {
    fn load(dir: &Path, identity: &str, dim: usize) -> (Self, usize) {
        let mut cache = Self {
            path: dir.join(EMBED_CACHE_FILE),
            identity: identity.to_string(),
            dim,
            entries: HashMap::new(),
            dirty: false,
        };
        let raw = match fs::read_to_string(&cache.path) {
            Ok(raw) => raw,
            Err(_) => return (cache, 0),
        };
        let parsed: serde_json::Value = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(_) => {
                let _ = fs::remove_file(&cache.path);
                cache.dirty = true;
                return (cache, 0);
            }
        };
        let discard = parsed["version"].as_u64() != Some(EMBED_CACHE_VERSION as u64)
            || parsed["identity"].as_str() != Some(identity)
            || parsed["dim"].as_u64() != Some(dim as u64);
        if discard {
            let _ = fs::remove_file(&cache.path);
            cache.dirty = true;
            return (cache, 0);
        }
        if let Some(entries) = parsed["entries"].as_array() {
            let prefix = format!("{identity}:");
            for entry in entries {
                let (Some(key), Some(seen), Some(vector)) = (
                    entry["key"].as_str(),
                    entry["seenAt"].as_u64(),
                    entry["vector"].as_str(),
                ) else {
                    cache.dirty = true;
                    continue;
                };
                if !key.starts_with(&prefix) {
                    cache.dirty = true;
                    continue;
                }
                let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(vector) else {
                    cache.dirty = true;
                    continue;
                };
                if bytes.len() != dim * 4 || bytes.len() % 4 != 0 {
                    cache.dirty = true;
                    continue;
                }
                let mut vec = Vec::with_capacity(dim);
                for chunk in bytes.chunks_exact(4) {
                    vec.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
                }
                if vec.iter().any(|v| !v.is_finite()) {
                    cache.dirty = true;
                    continue;
                }
                cache.entries.insert(key.to_string(), (vec, seen));
            }
        }
        let count = cache.entries.len();
        (cache, count)
    }

    fn get(&mut self, text: &str) -> Option<Vec<f32>> {
        let key = format!("{}:{}", self.identity, sha256_hex(text));
        let entry = self.entries.get_mut(&key)?;
        let seen = now_ms();
        if seen - entry.1 > 3_600_000 {
            self.dirty = true;
        }
        entry.1 = seen;
        Some(entry.0.clone())
    }

    fn set(&mut self, text: &str, vector: &[f32]) {
        if vector.len() != self.dim {
            return;
        }
        let key = format!("{}:{}", self.identity, sha256_hex(text));
        self.entries.insert(key, (vector.to_vec(), now_ms()));
        self.dirty = true;
    }

    fn flush(&mut self) {
        if !self.dirty {
            return;
        }
        if self.entries.len() > EMBED_CACHE_MAX_ENTRIES {
            let mut keys: Vec<(String, u64)> =
                self.entries.iter().map(|(k, (_, s))| (k.clone(), *s)).collect();
            keys.sort_by_key(|(_, s)| *s);
            for (key, _) in keys.into_iter().take(self.entries.len() - EMBED_CACHE_MAX_ENTRIES) {
                self.entries.remove(&key);
            }
        }
        let b64 = base64::engine::general_purpose::STANDARD;
        let entries: Vec<serde_json::Value> = self
            .entries
            .iter()
            .map(|(key, (vec, seen))| {
                let mut bytes = Vec::with_capacity(vec.len() * 4);
                for v in vec {
                    bytes.extend_from_slice(&v.to_le_bytes());
                }
                json!({ "key": key, "seenAt": seen, "vector": b64.encode(&bytes) })
            })
            .collect();
        let body = json!({
            "version": EMBED_CACHE_VERSION,
            "identity": self.identity,
            "dim": self.dim,
            "entries": entries,
        });
        let tmp = self.path.with_extension(format!("{}.tmp", std::process::id()));
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&tmp, body.to_string()).is_ok() && fs::rename(&tmp, &self.path).is_ok() {
            self.dirty = false;
        } else {
            let _ = fs::remove_file(&tmp);
        }
    }
}

// ---- model ----

struct Embedder {
    session: Session,
    tokenizer: tokenizers::Tokenizer,
}

impl Embedder {
    fn load(env: &ort::environment::Environment, dir: &Path) -> Result<Self, LocalModelError> {
        let tokenizer = tokenizers::Tokenizer::from_file(dir.join("tokenizer.json"))
            .map_err(|e| LocalModelError::new("load-failed", format!("tokenizer.json: {e}")))?;
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .saturating_sub(1)
            .clamp(1, 4);
        let mut builder = Session::builder(env)
            .map_err(|e| LocalModelError::new("load-failed", format!("session: {e}")))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .and_then(|b| b.with_intra_threads(threads))
            .and_then(|b| b.with_inter_threads(1))
            .map_err(|e| LocalModelError::new("load-failed", format!("session options: {e}")))?;
        let session = builder
            .commit_from_file(dir.join("model.onnx"))
            .map_err(|e| LocalModelError::new("load-failed", format!("model.onnx: {e}")))?;
        Ok(Self { session, tokenizer })
    }

    /// CLS pooling of last_hidden_state + L2 normalisation (mirrors embedder.ts).
    fn embed(&mut self, text: &str, max_length: usize) -> Result<Vec<f32>, LocalModelError> {
        let encoding = self
            .tokenizer
            .encode(text, true)
            .map_err(|e| LocalModelError::new("inference-failed", format!("tokenize: {e}")))?;
        let mut ids: Vec<i64> = encoding.get_ids().iter().map(|&i| i as i64).collect();
        ids.truncate(max_length);
        let len = ids.len();
        let mask = vec![1i64; len];
        let outputs = self
            .session
            .run(ort::inputs! {
                "input_ids" => Tensor::from_array(([1usize, len], ids))
                    .map_err(|e| LocalModelError::new("inference-failed", format!("input_ids: {e}")))?,
                "attention_mask" => Tensor::from_array(([1usize, len], mask))
                    .map_err(|e| LocalModelError::new("inference-failed", format!("mask: {e}")))?,
            })
            .map_err(|e| LocalModelError::new("inference-failed", format!("run: {e}")))?;
        let (shape, data) = outputs["last_hidden_state"]
            .try_extract_tensor::<f32>()
            .map_err(|e| LocalModelError::new("inference-failed", format!("output: {e}")))?;
        let width = *shape.get(2).ok_or_else(|| {
            LocalModelError::new("inference-failed", "last_hidden_state has no width dim")
        })? as usize;
        let mut vector: Vec<f32> = data.iter().take(width).copied().collect();
        let norm = vector.iter().map(|v| v * v).sum::<f32>().sqrt().max(f32::MIN_POSITIVE);
        for v in vector.iter_mut() {
            *v /= norm;
        }
        Ok(vector)
    }
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

// ---- probe model (port of tinyAddModel in worker-protocol.ts) ----

fn tiny_add_model() -> Vec<u8> {
    fn varint(mut v: u64, out: &mut Vec<u8>) {
        while v > 127 {
            out.push((v & 127) as u8 | 128);
            v >>= 7;
        }
        out.push(v as u8);
    }
    fn bytes(field: u64, data: &[u8], out: &mut Vec<u8>) {
        out.push(((field << 3) | 2) as u8);
        varint(data.len() as u64, out);
        out.extend_from_slice(data);
    }
    fn strf(field: u64, text: &str, out: &mut Vec<u8>) {
        bytes(field, text.as_bytes(), out);
    }
    fn intf(field: u64, value: u64, out: &mut Vec<u8>) {
        out.push((field << 3) as u8);
        varint(value, out);
    }
    fn dim(value: u64) -> Vec<u8> {
        let mut i = Vec::new();
        intf(1, value, &mut i);
        let mut out = Vec::new();
        bytes(1, &i, &mut out);
        out
    }
    fn value_info(name: &str) -> Vec<u8> {
        let mut shape_inner = Vec::new();
        intf(1, 1, &mut shape_inner); // elem_type float
        let mut dims = Vec::new();
        dims.extend_from_slice(&dim(1));
        dims.extend_from_slice(&dim(2));
        bytes(2, &dims, &mut shape_inner);
        let mut tensor = Vec::new();
        bytes(1, &shape_inner, &mut tensor);
        let mut out = Vec::new();
        strf(1, name, &mut out);
        bytes(2, &tensor, &mut out);
        out
    }
    let mut node = Vec::new();
    strf(1, "x", &mut node);
    strf(1, "x", &mut node);
    strf(2, "y", &mut node);
    strf(4, "Add", &mut node);
    let mut graph = Vec::new();
    bytes(1, &node, &mut graph);
    strf(2, "g", &mut graph);
    bytes(11, &value_info("x"), &mut graph);
    bytes(12, &value_info("y"), &mut graph);
    let mut opset = Vec::new();
    strf(1, "", &mut opset);
    intf(2, 13, &mut opset);
    let mut model = Vec::new();
    intf(1, 7, &mut model);
    strf(2, "modus-probe", &mut model);
    bytes(7, &graph, &mut model);
    bytes(8, &opset, &mut model);
    model
}

fn probe(env: &ort::environment::Environment) -> Result<(), LocalModelError> {
    let mut builder = Session::builder(env)
        .map_err(|e| LocalModelError::new("load-failed", format!("probe session: {e}")))?;
    let mut session = builder
        .commit_from_memory(&tiny_add_model())
        .map_err(|e| LocalModelError::new("load-failed", format!("probe session: {e}")))?;
    let outputs = session
        .run(ort::inputs! {
            "x" => Tensor::from_array(([1usize, 2], vec![1.5f32, -2.0]))
                .map_err(|e| LocalModelError::new("load-failed", format!("tensor: {e}")))?,
        })
        .map_err(|e| LocalModelError::new("load-failed", format!("probe run: {e}")))?;
    let (_, y) = outputs["y"]
        .try_extract_tensor::<f32>()
        .map_err(|e| LocalModelError::new("load-failed", format!("probe output: {e}")))?;
    if y.len() != 2 || y[0] != 3.0 || y[1] != -4.0 {
        return Err(LocalModelError::new("load-failed", format!("probe graph returned {y:?}")));
    }
    Ok(())
}

// ---- handler ----

enum DispatchOutcome {
    Reply(serde_json::Value),
    ColdSelect { reply: serde_json::Value, missing: Vec<WorkerDoc> },
}

fn cold_select_reply(
    id: i64,
    in_process_ms: f64,
    cache_hits: usize,
    cache_misses: usize,
) -> serde_json::Value {
    json!({
        "type": "select",
        "id": id,
        "status": "not-ready",
        "inProcessMs": in_process_ms,
        "rssBytes": rss_bytes(),
        "cacheState": "cold",
        "cacheHits": cache_hits,
        "cacheMisses": cache_misses,
    })
}

fn write_then_flush_and_defer(
    out: &mut impl Write,
    reply: &serde_json::Value,
    deferred: impl FnOnce(),
) {
    let _ = writeln!(out, "{reply}");
    let _ = out.flush();
    deferred();
}

struct State<'a> {
    env: &'a ort::environment::Environment,
    embedder: Option<Embedder>,
    cache: Option<EmbedCache>,
    doc_vectors: HashMap<String, Vec<f32>>,
    doc_max_length: usize,
    query_max_length: usize,
}

impl State<'_> {
    fn new(env: &ort::environment::Environment) -> State<'_> {
        State {
            env,
            embedder: None,
            cache: None,
            doc_vectors: HashMap::new(),
            doc_max_length: DEFAULT_DOC_MAX_LENGTH,
            query_max_length: DEFAULT_QUERY_MAX_LENGTH,
        }
    }

    fn embed_docs(&mut self, docs: &[WorkerDoc]) -> Result<usize, LocalModelError> {
        let mut added = 0;
        for doc in docs {
            if self.doc_vectors.contains_key(&doc.doc) {
                continue;
            }
            if let Some(cached) = self.cache.as_mut().and_then(|c| c.get(&doc.doc)) {
                self.doc_vectors.insert(doc.doc.clone(), cached);
                continue;
            }
            let vector = {
                let embedder = self
                    .embedder
                    .as_mut()
                    .ok_or_else(|| LocalModelError::new("not-ready", "Model not loaded"))?;
                embedder.embed(&doc.doc, self.doc_max_length)?
            };
            if let Some(cache) = self.cache.as_mut() {
                cache.set(&doc.doc, &vector);
            }
            self.doc_vectors.insert(doc.doc.clone(), vector);
            added += 1;
        }
        if let Some(cache) = self.cache.as_mut() {
            cache.flush();
        }
        Ok(added)
    }

    fn handle(&mut self, req: Req, out: &mut impl Write) {
        match self.dispatch(req) {
            Ok(DispatchOutcome::Reply(reply)) => {
                let _ = writeln!(out, "{reply}");
            }
            Ok(DispatchOutcome::ColdSelect { reply, missing }) => {
                write_then_flush_and_defer(out, &reply, || {
                    // Embed after the caller receives not-ready; model inference must
                    // not sit between the selection deadline and its response. Errors
                    // are intentionally ignored here, as in the JS worker.
                    let _ = self.embed_docs(&missing);
                });
                return;
            }
            Err((id, error)) => {
                let _ = writeln!(
                    out,
                    "{}",
                    json!({ "type": "error", "id": id, "code": error.code, "message": error.message })
                );
            }
        }
        let _ = out.flush();
    }

    fn dispatch(&mut self, req: Req) -> Result<DispatchOutcome, (i64, LocalModelError)> {
        match req {
            Req::Ping { id } => Ok(DispatchOutcome::Reply(json!({ "type": "pong", "id": id }))),
            Req::Stats { id } => Ok(DispatchOutcome::Reply(json!({ "type": "ok", "id": id, "rssBytes": rss_bytes() }))),
            Req::Probe { id } => probe(self.env)
                .map_err(|e| (id, e))
                .map(|_| DispatchOutcome::Reply(json!({ "type": "ok", "id": id, "rssBytes": rss_bytes() }))),
            Req::Load {
                id,
                dir,
                cache_dir,
                cache_identity,
                doc_max_length,
                query_max_length,
            } => {
                self.doc_max_length = doc_max_length.unwrap_or(DEFAULT_DOC_MAX_LENGTH);
                self.query_max_length = query_max_length.unwrap_or(DEFAULT_QUERY_MAX_LENGTH);
                let started = Instant::now();
                let mut cached_on_load = 0usize;
                if self.embedder.is_none() {
                    let mut embedder =
                        Embedder::load(self.env, Path::new(&dir)).map_err(|e| (id, e))?;
                    let probe = embedder
                        .embed("warm-up: list the files in src", self.query_max_length)
                        .map_err(|e| (id, e))?;
                    self.embedder = Some(embedder);
                    if let (Some(cache_dir), Some(identity)) = (cache_dir, cache_identity) {
                        let (cache, entries) =
                            EmbedCache::load(Path::new(&cache_dir), &identity, probe.len());
                        cached_on_load = entries;
                        self.cache = Some(cache);
                    }
                }
                Ok(DispatchOutcome::Reply(json!({
                    "type": "ok",
                    "id": id,
                    "rssBytes": rss_bytes(),
                    "loadMs": started.elapsed().as_millis() as u64,
                    "cachedDocs": cached_on_load,
                    "memoryEmbedding": true,
                })))
            }
            Req::Memory { id, texts, query } => {
                if !valid_memory_batch(&texts, query) {
                    return Err((
                        id,
                        LocalModelError::new("inference-failed", "Invalid memory batch"),
                    ));
                }
                let limit = if query {
                    self.query_max_length
                } else {
                    self.doc_max_length
                };
                let model = self
                    .embedder
                    .as_mut()
                    .ok_or_else(|| (id, LocalModelError::new("not-ready", "Model not loaded")))?;
                // Memory documents and user queries must never populate the tool catalog cache.
                let mut vectors = Vec::with_capacity(texts.len());
                for text in texts {
                    vectors.push(model.embed(&text, limit).map_err(|e| (id, e))?);
                }
                Ok(DispatchOutcome::Reply(
                    json!({ "type":"memory", "id":id, "vectors":vectors }),
                ))
            }
            Req::Warm { id, docs } => {
                let embedded = self.embed_docs(&docs).map_err(|e| (id, e))?;
                Ok(DispatchOutcome::Reply(json!({
                    "type": "ok",
                    "id": id,
                    "rssBytes": rss_bytes(),
                    "embeddedDocs": embedded,
                    "cachedDocs": docs.len() - embedded,
                })))
            }
            Req::Select { id, query, docs, k, budget_ms } => {
                let started = Instant::now();
                if self.embedder.is_none() {
                    return Err((id, LocalModelError::new("not-ready", "Model not loaded")));
                }
                let mut missing: Vec<WorkerDoc> = Vec::new();
                let mut cache_hits = 0usize;
                for d in &docs {
                    if self.doc_vectors.contains_key(&d.doc) {
                        continue;
                    }
                    match self.cache.as_mut().and_then(|c| c.get(&d.doc)) {
                        Some(cached) => {
                            self.doc_vectors.insert(d.doc.clone(), cached);
                            cache_hits += 1;
                        }
                        None => missing.push(WorkerDoc { name: d.name.clone(), doc: d.doc.clone() }),
                    }
                }
                let cache_misses = missing.len();
                if !missing.is_empty() {
                    let reply = cold_select_reply(
                        id,
                        started.elapsed().as_secs_f64() * 1000.0,
                        cache_hits,
                        cache_misses,
                    );
                    return Ok(DispatchOutcome::ColdSelect { reply, missing });
                }
                let embedder = self.embedder.as_mut().unwrap();
                let query_vec = embedder
                    .embed(&query, self.query_max_length)
                    .map_err(|e| (id, e))?;
                let mut ranked: Vec<(String, usize, f32)> = docs_rank(&query_vec, &self.doc_vectors, docs);
                ranked.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal).then(a.1.cmp(&b.1)));
                let names: Vec<&String> = ranked.iter().take(k).map(|(n, _, _)| n).collect();
                let in_process_ms = started.elapsed().as_secs_f64() * 1000.0;
                if in_process_ms > budget_ms {
                    Ok(DispatchOutcome::Reply(json!({
                        "type": "select",
                        "id": id,
                        "status": "timeout",
                        "inProcessMs": in_process_ms,
                        "rssBytes": rss_bytes(),
                        "cacheState": "warm",
                        "cacheHits": cache_hits,
                        "cacheMisses": cache_misses,
                    })))
                } else {
                    Ok(DispatchOutcome::Reply(json!({
                        "type": "select",
                        "id": id,
                        "status": "ok",
                        "names": names,
                        "inProcessMs": in_process_ms,
                        "rssBytes": rss_bytes(),
                        "cacheState": "warm",
                        "cacheHits": cache_hits,
                        "cacheMisses": cache_misses,
                    })))
                }
            }
        }
    }
}

fn valid_memory_batch(texts: &[String], query: bool) -> bool {
    !texts.is_empty()
        && texts.len() <= if query { 1 } else { 4 }
        && texts
            .iter()
            .all(|text| !text.trim().is_empty() && text.encode_utf16().count() <= 2048)
}

fn docs_rank(
    query_vec: &[f32],
    doc_vectors: &HashMap<String, Vec<f32>>,
    docs: Vec<WorkerDoc>,
) -> Vec<(String, usize, f32)> {
    docs.into_iter()
        .enumerate()
        .map(|(index, d)| {
            let score = doc_vectors.get(&d.doc).map(|v| cosine(query_vec, v)).unwrap_or(0.0);
            (d.name, index, score)
        })
        .collect()
}

fn macos_onnx_version_parts(name: &str) -> Option<Vec<u64>> {
    let version = name.strip_prefix("libonnxruntime.")?.strip_suffix(".dylib")?;
    if version.is_empty() {
        return None;
    }
    version
        .split('.')
        .map(|part| {
            if part.is_empty() || !part.chars().all(|c| c.is_ascii_digit()) {
                None
            } else {
                part.parse::<u64>().ok()
            }
        })
        .collect()
}

fn compare_onnx_library_matches(
    rank_a: &(u8, Vec<u64>),
    path_a: &Path,
    rank_b: &(u8, Vec<u64>),
    path_b: &Path,
) -> std::cmp::Ordering {
    rank_a
        .0
        .cmp(&rank_b.0)
        .then_with(|| {
            if rank_a.0 == 2 && rank_b.0 == 2 {
                rank_b.1.cmp(&rank_a.1)
            } else {
                rank_a.1.cmp(&rank_b.1)
            }
        })
        .then_with(|| path_b.cmp(path_a))
}

fn select_onnx_library_match(paths: Vec<PathBuf>, lib_name: &str) -> Option<PathBuf> {
    let mut matching = paths
        .into_iter()
        .filter_map(|path| {
            let name = path.file_name()?.to_str()?;
            let rank = onnx_library_rank(name, lib_name)?;
            Some((rank, path))
        })
        .collect::<Vec<_>>();
    matching.sort_by(|(rank_a, path_a), (rank_b, path_b)| {
        compare_onnx_library_matches(rank_a, path_a, rank_b, path_b)
    });
    matching.into_iter().next().map(|(_, path)| path)
}

fn onnx_library_rank(name: &str, lib_name: &str) -> Option<(u8, Vec<u64>)> {
    if name == lib_name {
        return Some((0, Vec::new()));
    }
    if lib_name == "libonnxruntime.dylib" {
        let parts = macos_onnx_version_parts(name)?;
        if parts.first() != Some(&1) {
            return None;
        }
        return if parts.len() == 1 { Some((1, parts)) } else { Some((2, parts)) };
    }
    if lib_name == "libonnxruntime.so" && name.starts_with(lib_name) {
        return Some((1, Vec::new()));
    }
    None
}

/// libonnxruntime lives next to the binary (bundled) or in the staged
/// onnxruntime-node package (resources/sidecar/node_modules, dev node_modules).
fn find_onnx_dylib() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("MODUS_ONNX_DYLIB").or_else(|_| std::env::var("ORT_DYLIB_PATH")) {
        return Some(PathBuf::from(path));
    }
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        o => o,
    };
    // onnxruntime-node's napi-v6 layout uses npm arch names.
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        a => a,
    };
    let lib_name = match std::env::consts::OS {
        "windows" => "onnxruntime.dll",
        "macos" => "libonnxruntime.dylib",
        _ => "libonnxruntime.so",
    };
    let candidates = [
        exe_dir.join(lib_name),
        exe_dir
            .join("../sidecar/node_modules/onnxruntime-node/bin")
            .join(format!("napi-v6/{platform}/{arch}")),
        // Dev: target/release/modus-tool-filter -> repo-root node_modules.
        exe_dir
            .join("../../node_modules/onnxruntime-node/bin")
            .join(format!("napi-v6/{platform}/{arch}")),
    ];
    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate);
        }
        if candidate.is_dir() {
            if let Ok(entries) = candidate.read_dir() {
                let paths = entries
                    .filter_map(|entry| entry.ok())
                    .map(|entry| entry.path())
                    .collect::<Vec<_>>();
                if let Some(found) = select_onnx_library_match(paths, lib_name) {
                    return Some(found);
                }
            }
        }
    }
    None
}

fn main() {
    let dylib = match find_onnx_dylib() {
        Some(path) => path,
        None => {
            eprintln!("libonnxruntime not found; set MODUS_ONNX_DYLIB");
            std::process::exit(1);
        }
    };
    let env = ort::init_from(&dylib)
        .map_err(|e| e.to_string())
        .and_then(|builder| builder.build().map_err(|e| e.to_string()))
        .unwrap_or_else(|error: String| {
            eprintln!("onnxruntime init failed ({dylib:?}): {error}");
            std::process::exit(1);
        });
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = BufWriter::new(stdout.lock());
    let mut state = State::new(&env);
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<Req>(&line) {
            Ok(req) => state.handle(req, &mut out),
            Err(error) => {
                let _ = writeln!(
                    out,
                    "{}",
                    json!({ "type": "error", "id": -1, "code": "load-failed", "message": format!("bad request: {error}") })
                );
                let _ = out.flush();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn memory_requests_are_bounded_separately_from_the_catalog() {
        let valid = "test".to_owned();
        assert!(super::valid_memory_batch(&[valid.clone()], true));
        assert!(super::valid_memory_batch(&vec![valid.clone(); 4], false));
        assert!(!super::valid_memory_batch(&vec![valid.clone(); 2], true));
        assert!(!super::valid_memory_batch(&vec![valid; 5], false));
        assert!(!super::valid_memory_batch(&[" ".to_owned()], false));
        assert!(!super::valid_memory_batch(&["🎫".repeat(1025)], true));
    }
    use super::{
        cold_select_reply, onnx_library_rank, select_onnx_library_match, write_then_flush_and_defer,
    };
    use std::cell::{Cell, RefCell};
    use std::io::Write;
    use std::path::PathBuf;
    use std::rc::Rc;

    struct SharedWriter {
        bytes: Rc<RefCell<Vec<u8>>>,
        flushed_len: Rc<Cell<usize>>,
    }

    impl Write for SharedWriter {
        fn write(&mut self, input: &[u8]) -> std::io::Result<usize> {
            self.bytes.borrow_mut().extend_from_slice(input);
            Ok(input.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            self.flushed_len.set(self.bytes.borrow().len());
            Ok(())
        }
    }

    #[test]
    fn cold_select_reply_is_flushed_before_deferred_embedding() {
        let bytes = Rc::new(RefCell::new(Vec::new()));
        let flushed_len = Rc::new(Cell::new(0));
        let observed = Rc::new(Cell::new(false));
        let mut writer = SharedWriter { bytes: bytes.clone(), flushed_len: flushed_len.clone() };
        let reply = cold_select_reply(7, 0.0, 0, 3);
        let observed_in_deferred = observed.clone();
        let bytes_in_deferred = bytes.clone();
        let flushed_len_in_deferred = flushed_len.clone();

        write_then_flush_and_defer(&mut writer, &reply, || {
            let output = bytes_in_deferred.borrow();
            let flushed = flushed_len_in_deferred.get();
            let needle = br#""status":"not-ready""#;
            observed_in_deferred.set(
                flushed == output.len()
                    && output.windows(needle.len()).any(|window| window == needle),
            );
        });

        assert!(observed.get(), "deferred work started before the flushed not-ready reply");
    }

    fn selected_macos_name(names: &[&str]) -> Option<String> {
        select_onnx_library_match(
            names.iter().map(PathBuf::from).collect(),
            "libonnxruntime.dylib",
        )
        .and_then(|path| path.file_name()?.to_str().map(str::to_owned))
    }

    #[test]
    fn macos_onnx_names_prefer_exact_then_major_then_versioned() {
        let exact = onnx_library_rank("libonnxruntime.dylib", "libonnxruntime.dylib").unwrap();
        let major = onnx_library_rank("libonnxruntime.1.dylib", "libonnxruntime.dylib").unwrap();
        let versioned =
            onnx_library_rank("libonnxruntime.1.30.0.dylib", "libonnxruntime.dylib").unwrap();
        assert!(exact < major);
        assert!(major < versioned);
    }

    #[test]
    fn macos_onnx_versions_compare_numerically() {
        let older = onnx_library_rank("libonnxruntime.1.2.0.dylib", "libonnxruntime.dylib").unwrap();
        let newer =
            onnx_library_rank("libonnxruntime.1.10.0.dylib", "libonnxruntime.dylib").unwrap();
        assert!(older < newer);
    }

    #[test]
    fn macos_onnx_selection_prefers_exact_major_then_highest_version() {
        assert_eq!(
            selected_macos_name(&[
                "libonnxruntime.1.30.0.dylib",
                "libonnxruntime.1.dylib",
                "libonnxruntime.dylib",
            ]),
            Some("libonnxruntime.dylib".to_owned()),
        );
        assert_eq!(
            selected_macos_name(&["libonnxruntime.1.30.0.dylib", "libonnxruntime.1.dylib"]),
            Some("libonnxruntime.1.dylib".to_owned()),
        );
        assert_eq!(
            selected_macos_name(&["libonnxruntime.1.2.0.dylib", "libonnxruntime.1.10.0.dylib"]),
            Some("libonnxruntime.1.10.0.dylib".to_owned()),
        );
    }

    #[test]
    fn macos_onnx_names_reject_nonmatching_or_nonnumeric_names() {
        for name in [
            "libonnxruntime.dylib.bak",
            "libonnxruntime..dylib",
            "libonnxruntime.1.x.dylib",
            "libonnxruntime.2.0.dylib",
            "libother.1.dylib",
            "onnxruntime_binding.node",
        ] {
            assert_eq!(onnx_library_rank(name, "libonnxruntime.dylib"), None, "{name}");
        }
    }

    #[test]
    fn linux_and_windows_name_matching_keeps_existing_shape() {
        assert!(onnx_library_rank("libonnxruntime.so", "libonnxruntime.so").is_some());
        assert!(onnx_library_rank("libonnxruntime.so.1", "libonnxruntime.so").is_some());
        assert!(onnx_library_rank("onnxruntime.dll", "onnxruntime.dll").is_some());
        assert_eq!(onnx_library_rank("onnxruntime.1.dll", "onnxruntime.dll"), None);
    }
}
