use crate::atomic_file::{atomic_write_bytes, atomic_write_string};
use crate::frontmatter::{derive_title_from_body, parse_note_file, serialize_note_file};
use crate::models::{NoteDocument, NoteDraft, NoteFrontmatter, NotePatch, NoteSummary, NotesConfig, NotesEvent, SCHEMA_VERSION};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs;
use tokio::sync::Mutex;

const ATTACHMENTS_DIR: &str = "attachments";
const TRASH_DIR: &str = ".islandbridge-trash";

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn slugify(title: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in title.chars().flat_map(|c| c.to_lowercase()) {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "note".to_string()
    } else {
        trimmed
    }
}

fn make_file_name(title: &str, id: &str) -> String {
    let short_id: String = id.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect();
    let short_id = if short_id.is_empty() { "00000000" } else { &short_id };
    format!("{}-{short_id}.md", slugify(title))
}

fn make_excerpt(body: &str) -> String {
    body.replace('\r', "")
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect()
}

fn mime_to_ext(mime: &str) -> &'static str {
    let clean = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match clean.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        _ => "bin",
    }
}

fn ext_to_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "application/octet-stream",
    }
}

#[derive(Clone)]
struct CachedNote {
    doc: NoteDocument,
    raw_hash: String,
    external_file_name: Option<String>,
}

struct Inner {
    internal_dir: PathBuf,
    external_dir: Option<PathBuf>,
    external_available: bool,
    last_sync_at: Option<String>,
    conflict_count: usize,
    notes: HashMap<String, CachedNote>,
    trashed: HashMap<String, NoteDocument>,
    watcher: Option<RecommendedWatcher>,
}

type EventCb = Arc<dyn Fn(NotesEvent) + Send + Sync>;

#[derive(Clone)]
pub struct NotesStore {
    inner: Arc<Mutex<Inner>>,
    on_event: Arc<Mutex<Option<EventCb>>>,
}

impl NotesStore {
    pub fn new(internal_dir: PathBuf) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner {
                internal_dir,
                external_dir: None,
                external_available: false,
                last_sync_at: None,
                conflict_count: 0,
                notes: HashMap::new(),
                trashed: HashMap::new(),
                watcher: None,
            })),
            on_event: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn set_event_listener(&self, cb: EventCb) {
        *self.on_event.lock().await = Some(cb);
    }

    async fn emit(&self, event: NotesEvent) {
        let cb = self.on_event.lock().await.clone();
        if let Some(f) = cb {
            f(event);
        }
    }

    pub async fn init(&self, external_dir: Option<PathBuf>) -> Result<(), String> {
        let internal_dir = self.inner.lock().await.internal_dir.clone();
        fs::create_dir_all(&internal_dir)
            .await
            .map_err(|e| format!("Failed to create internal notes dir: {e}"))?;
        let _ = fs::create_dir_all(internal_dir.join(ATTACHMENTS_DIR)).await;
        let _ = fs::create_dir_all(internal_dir.join(TRASH_DIR)).await;

        self.load_dir_into_internal(&internal_dir).await?;
        self.load_trash(&internal_dir).await;

        if let Some(ext) = external_dir {
            let _ = self.apply_external_folder(ext).await;
        }
        Ok(())
    }

    async fn load_dir_into_internal(&self, dir: &Path) -> Result<(), String> {
        let mut entries = fs::read_dir(dir)
            .await
            .map_err(|e| format!("Failed to read notes dir: {e}"))?;
        let mut loaded = HashMap::new();
        let mut conflicts = 0usize;

        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
                continue;
            };
            if !file_name.to_ascii_lowercase().ends_with(".md") {
                continue;
            }
            if file_name.contains(".conflict-") {
                conflicts += 1;
            }
            let Ok(raw) = fs::read_to_string(&path).await else {
                continue;
            };
            let parsed = parse_note_file(&raw, None, None);
            let doc = NoteDocument {
                id: parsed.meta.id.clone(),
                title: parsed.meta.title,
                excerpt: make_excerpt(&parsed.body),
                pinned: parsed.meta.pinned,
                created_at: parsed.meta.created_at,
                updated_at: parsed.meta.updated_at,
                file_name: file_name.clone(),
                trashed: None,
                has_conflict: if file_name.contains(".conflict-") {
                    Some(true)
                } else {
                    None
                },
                body: parsed.body,
                extra_frontmatter: parsed.extra_frontmatter,
            };
            loaded.insert(
                doc.id.clone(),
                CachedNote {
                    doc,
                    raw_hash: sha256_hex(raw.as_bytes()),
                    external_file_name: None,
                },
            );
        }

        let mut inner = self.inner.lock().await;
        inner.notes = loaded;
        inner.conflict_count = conflicts;
        Ok(())
    }

    async fn load_trash(&self, internal_dir: &Path) {
        let trash_dir = internal_dir.join(TRASH_DIR);
        let Ok(mut entries) = fs::read_dir(&trash_dir).await else {
            return;
        };
        let mut trashed = HashMap::new();
        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
                continue;
            };
            if !file_name.to_ascii_lowercase().ends_with(".md") {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path).await else {
                continue;
            };
            let parsed = parse_note_file(&raw, None, None);
            trashed.insert(
                parsed.meta.id.clone(),
                NoteDocument {
                    id: parsed.meta.id,
                    title: parsed.meta.title,
                    excerpt: make_excerpt(&parsed.body),
                    pinned: parsed.meta.pinned,
                    created_at: parsed.meta.created_at,
                    updated_at: parsed.meta.updated_at,
                    file_name,
                    trashed: Some(true),
                    has_conflict: None,
                    body: parsed.body,
                    extra_frontmatter: parsed.extra_frontmatter,
                },
            );
        }
        self.inner.lock().await.trashed = trashed;
    }

    pub async fn apply_external_folder(&self, ext_dir: PathBuf) -> Result<NotesConfig, String> {
        let available = fs::create_dir_all(&ext_dir).await.is_ok();
        {
            let mut inner = self.inner.lock().await;
            inner.external_dir = Some(ext_dir.clone());
            inner.external_available = available;
            inner.watcher = None;
        }

        if available {
            let _ = fs::create_dir_all(ext_dir.join(ATTACHMENTS_DIR)).await;
            self.reconcile_external(&ext_dir).await;
            self.start_watcher(&ext_dir).await;
        }

        self.emit(NotesEvent::ExternalStatus {
            external_available: available,
            external_dir: Some(ext_dir.to_string_lossy().to_string()),
        })
        .await;

        Ok(self.get_config().await)
    }

    async fn start_watcher(&self, ext_dir: &Path) {
        let store = self.clone();
        let ext_clone = ext_dir.to_path_buf();
        let watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            if let Ok(event) = res {
                let touches_md = event.paths.iter().any(|p| {
                    p.extension()
                        .and_then(|e| e.to_str())
                        .map_or(false, |e| e.eq_ignore_ascii_case("md"))
                });
                if touches_md {
                    let s = store.clone();
                    let d = ext_clone.clone();
                    tauri::async_runtime::spawn(async move {
                        s.reconcile_external(&d).await;
                    });
                }
            }
        });

        if let Ok(mut w) = watcher {
            if w.watch(ext_dir, RecursiveMode::NonRecursive).is_ok() {
                self.inner.lock().await.watcher = Some(w);
            }
        }
    }

    async fn reconcile_external(&self, ext_dir: &Path) {
        let Ok(mut entries) = fs::read_dir(ext_dir).await else {
            let mut inner = self.inner.lock().await;
            inner.external_available = false;
            return;
        };

        let internal_dir = self.inner.lock().await.internal_dir.clone();
        let mut ext_files: HashMap<String, (String, String)> = HashMap::new();
        let mut conflicts = 0usize;

        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
                continue;
            };
            if !file_name.to_ascii_lowercase().ends_with(".md") {
                continue;
            }
            if file_name.contains(".conflict-") {
                conflicts += 1;
            }
            if let Ok(raw) = fs::read_to_string(&path).await {
                let parsed = parse_note_file(&raw, None, None);
                ext_files.insert(parsed.meta.id, (file_name, raw));
            }
        }

        // Pull in external-only or newer external notes.
        let mut updates_to_emit = Vec::new();
        for (id, (file_name, raw)) in ext_files.clone() {
            let ext_hash = sha256_hex(raw.as_bytes());
            let parsed = parse_note_file(&raw, Some(&id), None);
            let existing = self.inner.lock().await.notes.get(&id).cloned();

            match existing {
                None => {
                    let target_internal = internal_dir.join(&file_name);
                    let _ = atomic_write_string(&target_internal, &raw).await;
                    let doc = NoteDocument {
                        id: parsed.meta.id.clone(),
                        title: parsed.meta.title,
                        excerpt: make_excerpt(&parsed.body),
                        pinned: parsed.meta.pinned,
                        created_at: parsed.meta.created_at,
                        updated_at: parsed.meta.updated_at,
                        file_name: file_name.clone(),
                        trashed: None,
                        has_conflict: if file_name.contains(".conflict-") {
                            Some(true)
                        } else {
                            None
                        },
                        body: parsed.body,
                        extra_frontmatter: parsed.extra_frontmatter,
                    };
                    let summary = to_summary(&doc);
                    self.inner.lock().await.notes.insert(
                        id,
                        CachedNote {
                            doc,
                            raw_hash: ext_hash,
                            external_file_name: Some(file_name),
                        },
                    );
                    updates_to_emit.push(NotesEvent::Updated { note: summary });
                }
                Some(cached) if cached.raw_hash != ext_hash => {
                    if parsed.meta.updated_at >= cached.doc.updated_at {
                        let _ = atomic_write_string(&internal_dir.join(&cached.doc.file_name), &raw).await;
                        let doc = NoteDocument {
                            id: parsed.meta.id.clone(),
                            title: parsed.meta.title,
                            excerpt: make_excerpt(&parsed.body),
                            pinned: parsed.meta.pinned,
                            created_at: parsed.meta.created_at,
                            updated_at: parsed.meta.updated_at,
                            file_name: cached.doc.file_name.clone(),
                            trashed: None,
                            has_conflict: cached.doc.has_conflict,
                            body: parsed.body,
                            extra_frontmatter: parsed.extra_frontmatter,
                        };
                        let summary = to_summary(&doc);
                        self.inner.lock().await.notes.insert(
                            id,
                            CachedNote {
                                doc,
                                raw_hash: ext_hash,
                                external_file_name: Some(file_name),
                            },
                        );
                        updates_to_emit.push(NotesEvent::Updated { note: summary });
                    } else {
                        // Save conflict copy instead of silently overwriting.
                        let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S");
                        let stem = file_name.trim_end_matches(".md");
                        let conflict_name = format!("{stem}.conflict-{stamp}.md");
                        let _ = atomic_write_string(&ext_dir.join(&conflict_name), &raw).await;
                        let _ = atomic_write_string(&internal_dir.join(&conflict_name), &raw).await;
                        conflicts += 1;
                        updates_to_emit.push(NotesEvent::Conflict {
                            note_id: id,
                            conflict_file_name: conflict_name,
                        });
                    }
                }
                Some(_) => {}
            }
        }

        // Push internal-only notes out to external folder (mirror on connect / reinstall recovery).
        let internal_only: Vec<CachedNote> = {
            let inner = self.inner.lock().await;
            inner
                .notes
                .iter()
                .filter(|(id, _)| !ext_files.contains_key(*id))
                .map(|(_, c)| c.clone())
                .collect()
        };
        for cached in internal_only {
            let meta = NoteFrontmatter {
                id: cached.doc.id.clone(),
                title: cached.doc.title.clone(),
                created_at: cached.doc.created_at.clone(),
                updated_at: cached.doc.updated_at.clone(),
                pinned: cached.doc.pinned,
                schema_version: SCHEMA_VERSION,
            };
            let raw = serialize_note_file(&meta, &cached.doc.body, &cached.doc.extra_frontmatter);
            if atomic_write_string(&ext_dir.join(&cached.doc.file_name), &raw)
                .await
                .is_ok()
            {
                if let Some(entry) = self.inner.lock().await.notes.get_mut(&cached.doc.id) {
                    entry.external_file_name = Some(cached.doc.file_name.clone());
                }
            }
        }

        // Copy external attachments missing from internal store.
        let ext_att = ext_dir.join(ATTACHMENTS_DIR);
        let int_att = internal_dir.join(ATTACHMENTS_DIR);
        if let Ok(mut att_entries) = fs::read_dir(&ext_att).await {
            while let Ok(Some(e)) = att_entries.next_entry().await {
                let p = e.path();
                if p.is_file() {
                    if let Some(name) = p.file_name() {
                        let dst = int_att.join(name);
                        if !dst.exists() {
                            let _ = fs::copy(&p, &dst).await;
                        }
                    }
                }
            }
        }

        {
            let mut inner = self.inner.lock().await;
            inner.external_available = true;
            inner.last_sync_at = Some(chrono::Utc::now().to_rfc3339());
            inner.conflict_count = conflicts;
        }

        for ev in updates_to_emit {
            self.emit(ev).await;
        }
    }

    pub async fn get_config(&self) -> NotesConfig {
        let inner = self.inner.lock().await;
        NotesConfig {
            internal_dir: inner.internal_dir.to_string_lossy().to_string(),
            external_dir: inner
                .external_dir
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            external_available: inner.external_available,
            last_sync_at: inner.last_sync_at.clone(),
            conflict_count: inner.conflict_count,
            trash_count: inner.trashed.len(),
        }
    }

    pub async fn list_notes(&self) -> Vec<NoteSummary> {
        let inner = self.inner.lock().await;
        let mut list: Vec<NoteSummary> = inner.notes.values().map(|c| to_summary(&c.doc)).collect();
        list.sort_by(|a, b| match (a.pinned, b.pinned) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => b.updated_at.cmp(&a.updated_at),
        });
        list
    }

    pub async fn get_note(&self, id: &str) -> Option<NoteDocument> {
        self.inner.lock().await.notes.get(id).map(|c| c.doc.clone())
    }

    pub async fn create_note(&self, draft: NoteDraft) -> Result<NoteDocument, String> {
        let now = chrono::Utc::now().to_rfc3339();
        let id = uuid::Uuid::new_v4().to_string();
        let title = draft
            .title
            .unwrap_or_else(|| derive_title_from_body(&draft.body));
        let title = if title.trim().is_empty() {
            "Untitled note".to_string()
        } else {
            title
        };
        let file_name = make_file_name(&title, &id);
        let meta = NoteFrontmatter {
            id: id.clone(),
            title: title.clone(),
            created_at: now.clone(),
            updated_at: now.clone(),
            pinned: draft.pinned.unwrap_or(false),
            schema_version: SCHEMA_VERSION,
        };
        let raw = serialize_note_file(&meta, &draft.body, &HashMap::new());
        let raw_hash = sha256_hex(raw.as_bytes());

        let (internal_dir, ext_dir) = {
            let inner = self.inner.lock().await;
            (inner.internal_dir.clone(), inner.external_dir.clone())
        };

        atomic_write_string(&internal_dir.join(&file_name), &raw)
            .await
            .map_err(|e| format!("Failed to save note: {e}"))?;

        let mut ext_file_name = None;
        if let Some(ext) = ext_dir {
            if atomic_write_string(&ext.join(&file_name), &raw)
                .await
                .is_ok()
            {
                ext_file_name = Some(file_name.clone());
            }
        }

        let doc = NoteDocument {
            id: id.clone(),
            title,
            excerpt: make_excerpt(&draft.body),
            pinned: meta.pinned,
            created_at: meta.created_at,
            updated_at: meta.updated_at,
            file_name,
            trashed: None,
            has_conflict: None,
            body: draft.body,
            extra_frontmatter: HashMap::new(),
        };

        {
            let mut inner = self.inner.lock().await;
            inner.notes.insert(
                id,
                CachedNote {
                    doc: doc.clone(),
                    raw_hash,
                    external_file_name: ext_file_name,
                },
            );
            inner.last_sync_at = Some(now);
        }

        self.emit(NotesEvent::Updated {
            note: to_summary(&doc),
        })
        .await;
        Ok(doc)
    }

    pub async fn update_note(&self, id: &str, patch: NotePatch) -> Result<NoteDocument, String> {
        let (cached, internal_dir, ext_dir) = {
            let inner = self.inner.lock().await;
            let c = inner
                .notes
                .get(id)
                .cloned()
                .ok_or_else(|| format!("Note not found: {id}"))?;
            (c, inner.internal_dir.clone(), inner.external_dir.clone())
        };

        let now = chrono::Utc::now().to_rfc3339();
        let next_title = patch.title.unwrap_or_else(|| cached.doc.title.clone());
        let next_body = patch.body.unwrap_or_else(|| cached.doc.body.clone());
        let next_pinned = patch.pinned.unwrap_or(cached.doc.pinned);
        let meta = NoteFrontmatter {
            id: cached.doc.id.clone(),
            title: next_title.clone(),
            created_at: cached.doc.created_at.clone(),
            updated_at: now.clone(),
            pinned: next_pinned,
            schema_version: SCHEMA_VERSION,
        };
        let raw = serialize_note_file(&meta, &next_body, &cached.doc.extra_frontmatter);
        let raw_hash = sha256_hex(raw.as_bytes());

        atomic_write_string(&internal_dir.join(&cached.doc.file_name), &raw)
            .await
            .map_err(|e| format!("Failed to update note: {e}"))?;

        let mut ext_file_name = cached.external_file_name.clone();
        if let Some(ext) = ext_dir {
            let target_name = cached
                .external_file_name
                .clone()
                .unwrap_or_else(|| cached.doc.file_name.clone());
            if atomic_write_string(&ext.join(&target_name), &raw)
                .await
                .is_ok()
            {
                ext_file_name = Some(target_name);
            }
        }

        let doc = NoteDocument {
            id: cached.doc.id.clone(),
            title: next_title,
            excerpt: make_excerpt(&next_body),
            pinned: next_pinned,
            created_at: cached.doc.created_at,
            updated_at: now.clone(),
            file_name: cached.doc.file_name,
            trashed: None,
            has_conflict: cached.doc.has_conflict,
            body: next_body,
            extra_frontmatter: cached.doc.extra_frontmatter,
        };

        {
            let mut inner = self.inner.lock().await;
            inner.notes.insert(
                doc.id.clone(),
                CachedNote {
                    doc: doc.clone(),
                    raw_hash,
                    external_file_name: ext_file_name,
                },
            );
            inner.last_sync_at = Some(now);
        }

        self.emit(NotesEvent::Updated {
            note: to_summary(&doc),
        })
        .await;
        Ok(doc)
    }

    pub async fn delete_note(&self, id: &str) -> Result<(), String> {
        let (cached, internal_dir, ext_dir) = {
            let mut inner = self.inner.lock().await;
            let Some(c) = inner.notes.remove(id) else {
                return Ok(());
            };
            (c, inner.internal_dir.clone(), inner.external_dir.clone())
        };

        let src = internal_dir.join(&cached.doc.file_name);
        let trash_dst = internal_dir.join(TRASH_DIR).join(&cached.doc.file_name);
        let _ = fs::create_dir_all(internal_dir.join(TRASH_DIR)).await;
        if let Ok(bytes) = fs::read(&src).await {
            let _ = atomic_write_bytes(&trash_dst, &bytes).await;
            let _ = fs::remove_file(&src).await;
        }
        if let Some(ext) = ext_dir {
            let target = cached
                .external_file_name
                .as_deref()
                .unwrap_or(&cached.doc.file_name);
            let _ = fs::remove_file(ext.join(target)).await;
        }

        let mut trashed_doc = cached.doc;
        trashed_doc.trashed = Some(true);
        self.inner
            .lock()
            .await
            .trashed
            .insert(id.to_string(), trashed_doc);

        self.emit(NotesEvent::Deleted {
            note_id: id.to_string(),
        })
        .await;
        Ok(())
    }

    pub async fn restore_note(&self, id: &str) -> Result<Option<NoteDocument>, String> {
        let (trashed_doc, internal_dir, ext_dir) = {
            let mut inner = self.inner.lock().await;
            let Some(d) = inner.trashed.remove(id) else {
                return Ok(None);
            };
            (d, inner.internal_dir.clone(), inner.external_dir.clone())
        };

        let trash_path = internal_dir.join(TRASH_DIR).join(&trashed_doc.file_name);
        let raw = fs::read_to_string(&trash_path).await.unwrap_or_else(|_| {
            let meta = NoteFrontmatter {
                id: trashed_doc.id.clone(),
                title: trashed_doc.title.clone(),
                created_at: trashed_doc.created_at.clone(),
                updated_at: trashed_doc.updated_at.clone(),
                pinned: trashed_doc.pinned,
                schema_version: SCHEMA_VERSION,
            };
            serialize_note_file(&meta, &trashed_doc.body, &trashed_doc.extra_frontmatter)
        });
        let raw_hash = sha256_hex(raw.as_bytes());
        atomic_write_string(&internal_dir.join(&trashed_doc.file_name), &raw)
            .await
            .map_err(|e| format!("Failed to restore note: {e}"))?;
        let _ = fs::remove_file(&trash_path).await;

        let mut ext_file_name = None;
        if let Some(ext) = ext_dir {
            if atomic_write_string(&ext.join(&trashed_doc.file_name), &raw)
                .await
                .is_ok()
            {
                ext_file_name = Some(trashed_doc.file_name.clone());
            }
        }

        let mut restored = trashed_doc;
        restored.trashed = None;
        self.inner.lock().await.notes.insert(
            restored.id.clone(),
            CachedNote {
                doc: restored.clone(),
                raw_hash,
                external_file_name: ext_file_name,
            },
        );
        self.emit(NotesEvent::Restored {
            note: to_summary(&restored),
        })
        .await;
        Ok(Some(restored))
    }

    pub async fn empty_trash(&self) -> Result<(), String> {
        let internal_dir = {
            let mut inner = self.inner.lock().await;
            inner.trashed.clear();
            inner.internal_dir.clone()
        };
        let trash_dir = internal_dir.join(TRASH_DIR);
        if let Ok(mut entries) = fs::read_dir(&trash_dir).await {
            while let Ok(Some(e)) = entries.next_entry().await {
                if e.path().is_file() {
                    let _ = fs::remove_file(e.path()).await;
                }
            }
        }
        Ok(())
    }

    pub async fn save_attachment(
        &self,
        note_id: &str,
        mime_type: &str,
        bytes_base64: &str,
    ) -> Result<String, String> {
        let bytes = BASE64_STD
            .decode(bytes_base64.trim())
            .map_err(|e| format!("Invalid base64 attachment: {e}"))?;
        let digest = sha256_hex(&bytes);
        let short_hash = &digest[..12];
        let safe_id: String = note_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(32)
            .collect();
        let file_name = format!("{safe_id}-{short_hash}.{}", mime_to_ext(mime_type));
        let rel_path = format!("{ATTACHMENTS_DIR}/{file_name}");

        let (internal_dir, ext_dir) = {
            let inner = self.inner.lock().await;
            (inner.internal_dir.clone(), inner.external_dir.clone())
        };
        atomic_write_bytes(&internal_dir.join(&rel_path), &bytes)
            .await
            .map_err(|e| format!("Failed to save attachment: {e}"))?;
        if let Some(ext) = ext_dir {
            let _ = atomic_write_bytes(&ext.join(&rel_path), &bytes).await;
        }
        Ok(rel_path)
    }

    pub async fn read_attachment_data_url(&self, rel_path: &str) -> Result<Option<String>, String> {
        if rel_path.contains("..") || rel_path.starts_with('/') || rel_path.starts_with('\\') {
            return Err("Invalid attachment path".to_string());
        }
        let (internal_dir, ext_dir) = {
            let inner = self.inner.lock().await;
            (inner.internal_dir.clone(), inner.external_dir.clone())
        };
        let p = internal_dir.join(rel_path);
        let bytes = match fs::read(&p).await {
            Ok(b) => b,
            Err(_) => {
                if let Some(ext) = ext_dir {
                    match fs::read(ext.join(rel_path)).await {
                        Ok(b) => b,
                        Err(_) => return Ok(None),
                    }
                } else {
                    return Ok(None);
                }
            }
        };
        let mime = ext_to_mime(&p);
        Ok(Some(format!("data:{mime};base64,{}", BASE64_STD.encode(bytes))))
    }
}

fn to_summary(doc: &NoteDocument) -> NoteSummary {
    NoteSummary {
        id: doc.id.clone(),
        title: doc.title.clone(),
        excerpt: doc.excerpt.clone(),
        pinned: doc.pinned,
        created_at: doc.created_at.clone(),
        updated_at: doc.updated_at.clone(),
        file_name: doc.file_name.clone(),
        trashed: doc.trashed,
        has_conflict: doc.has_conflict,
    }
}
