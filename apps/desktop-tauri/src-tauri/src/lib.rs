mod atomic_file;
mod config_store;
mod discovery;
mod drag_out;
mod frontmatter;
mod lan_server;
mod media_bridge;
mod models;
mod network_diag;
mod notes_store;
mod path_sanitize;
mod paths;
mod tls_manager;
mod transfer_mgr;
mod tray_mgr;
mod window_mgr;

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use config_store::ConfigStore;
use discovery::DiscoveryService;
use image::Luma;
use lan_server::{start_lan_server, LanServerState};
use media_bridge::MediaBridge;
use models::{
    ConflictPolicy, DeviceEdge, DeviceEvent, DisplayInfo, DragOutResult, InteractiveRect,
    MediaState, NetworkDiagnostics, NoteDocument, NoteDraft, NotePatch, NotesConfig, NoteSummary,
    PairedDevice, PairingInfo, SaveAttachmentResult, TransferRecord,
};
use notes_store::NotesStore;
use paths::AppPaths;
use qrcode::QrCode;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use transfer_mgr::{get_drive_free_space, TransferManager};
use tray_mgr::{TrayCallbacks, TrayManager};
use window_mgr::WindowManager;

const EVENT_TRANSFER: &str = "islandbridge://transfer";
const EVENT_DEVICE: &str = "islandbridge://device";
const EVENT_MEDIA: &str = "islandbridge://media";
const EVENT_NOTES: &str = "islandbridge://notes";

struct AppState {
    laptop_name: String,
    port: u16,
    cert_fingerprint_sha256: String,
    config_store: ConfigStore,
    transfer_mgr: TransferManager,
    notes_store: NotesStore,
    lan_state: LanServerState,
    media_bridge: MediaBridge,
    window_mgr: WindowManager,
    _discovery: Mutex<Option<DiscoveryService>>,
    _server_handle: Mutex<Option<axum_server::Handle>>,
}

fn generate_qr_data_url(payload: &str) -> Option<String> {
    let code = QrCode::with_error_correction_level(payload.as_bytes(), qrcode::EcLevel::M).ok()?;
    let img = code
        .render::<Luma<u8>>()
        .quiet_zone(true)
        .min_dimensions(512, 512)
        .build();
    let mut png_bytes = Vec::new();
    let mut cursor = Cursor::new(&mut png_bytes);
    img.write_to(&mut cursor, image::ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", BASE64_STD.encode(png_bytes)))
}

fn open_path_in_os(target: &Path, select_file: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::process::Command;
        if select_file {
            Command::new("explorer.exe")
                .arg(format!("/select,{}", target.display()))
                .spawn()
                .map_err(|e| format!("Failed to reveal file in Explorer: {e}"))?;
        } else {
            Command::new("explorer.exe")
                .arg(target)
                .spawn()
                .map_err(|e| format!("Failed to open folder in Explorer: {e}"))?;
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = select_file;
        let _ = target;
        Err("Explorer reveal is only supported on Windows".to_string())
    }
}

// --- Window & Hit-testing ---

#[tauri::command]
fn window_set_interactive_rects(state: State<'_, Arc<AppState>>, rects: Vec<InteractiveRect>) {
    state.window_mgr.set_interactive_rects(rects);
}

#[tauri::command]
fn window_set_focusable(state: State<'_, Arc<AppState>>, focusable: bool) {
    state.window_mgr.set_focusable(focusable);
}

#[tauri::command]
async fn window_set_fullscreen_hide(
    state: State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<(), String> {
    state.config_store.set_fullscreen_hide(enabled).await?;
    state.window_mgr.set_fullscreen_hide(enabled);
    Ok(())
}

#[tauri::command]
fn window_get_display_info(state: State<'_, Arc<AppState>>) -> DisplayInfo {
    state.window_mgr.get_display_info()
}

#[tauri::command]
fn window_move_by(state: State<'_, Arc<AppState>>, delta_x: f64, delta_y: f64) {
    state.window_mgr.move_by(delta_x, delta_y);
}

#[tauri::command]
fn window_reset_position(state: State<'_, Arc<AppState>>) {
    state.window_mgr.reset_position();
}

// --- Transfers & Drops ---

#[tauri::command]
async fn transfers_list(state: State<'_, Arc<AppState>>) -> Result<Vec<TransferRecord>, String> {
    Ok(state.transfer_mgr.list_transfers().await)
}

#[tauri::command]
async fn transfers_pick_destination_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    default_dir: Option<String>,
) -> Result<Option<String>, String> {
    let app_clone = app.clone();
    state
        .window_mgr
        .with_dialog_overlay_suspended(async move {
            tauri::async_runtime::spawn_blocking(move || {
                let mut builder = app_clone
                    .dialog()
                    .file()
                    .set_title("Choose destination folder");
                if let Some(dir) = default_dir.as_deref() {
                    let trimmed = dir.trim();
                    if !trimmed.is_empty() {
                        builder = builder.set_directory(trimmed);
                    }
                }
                builder
                    .blocking_pick_folder()
                    .map(|p| p.to_string())
            })
            .await
            .map_err(|e| format!("Folder dialog failed: {e}"))
        })
        .await
}

#[tauri::command]
async fn transfers_accept(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
    dest_dir: String,
    conflict_policy: ConflictPolicy,
) -> Result<TransferRecord, String> {
    state
        .transfer_mgr
        .accept_transfer(&transfer_id, &dest_dir, conflict_policy)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn transfers_cancel(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
) -> Result<(), String> {
    state.transfer_mgr.cancel_transfer(&transfer_id).await
}

#[tauri::command]
async fn transfers_pause(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
) -> Result<(), String> {
    state.transfer_mgr.pause_transfer(&transfer_id).await
}

#[tauri::command]
async fn transfers_resume(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
) -> Result<TransferRecord, String> {
    state.transfer_mgr.resume_transfer(&transfer_id).await
}

#[tauri::command]
fn transfers_open_in_explorer(target_path: String) -> Result<(), String> {
    let trimmed = target_path.trim();
    if trimmed.is_empty() {
        return Err("Target path must not be empty".to_string());
    }
    let path = PathBuf::from(trimmed);
    let meta = std::fs::metadata(&path).map_err(|e| format!("Path not accessible: {e}"))?;
    open_path_in_os(&path, !meta.is_dir())
}

#[tauri::command]
fn transfers_start_drag_out(file_path: String) -> DragOutResult {
    drag_out::start_copy_safe_drag_out(&file_path)
}

#[tauri::command]
async fn transfers_dismiss(
    state: State<'_, Arc<AppState>>,
    transfer_id: String,
) -> Result<(), String> {
    state.transfer_mgr.dismiss_transfer(&transfer_id).await;
    Ok(())
}

#[tauri::command]
fn transfers_get_free_space(target_path: String) -> Result<u64, String> {
    let trimmed = target_path.trim();
    if trimmed.is_empty() {
        return Err("Target path must not be empty".to_string());
    }
    get_drive_free_space(Path::new(trimmed))
}

#[tauri::command]
async fn transfers_list_favorite_folders(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<String>, String> {
    Ok(state.config_store.get_config().await.favorite_folders)
}

#[tauri::command]
async fn transfers_set_favorite_folders(
    state: State<'_, Arc<AppState>>,
    dirs: Vec<String>,
) -> Result<Vec<String>, String> {
    state.config_store.set_favorite_folders(dirs).await
}

// --- Devices, Network & Pairing ---

#[tauri::command]
async fn devices_get_pairing_info(state: State<'_, Arc<AppState>>) -> Result<PairingInfo, String> {
    let diag = network_diag::get_network_diagnostics(state.port);
    let pairing_pin = state.config_store.get_pairing_pin().await;
    let payload_obj = serde_json::json!({
        "hostCandidates": diag.host_candidates,
        "port": state.port,
        "pairingPin": pairing_pin,
        "certFingerprintSha256": state.cert_fingerprint_sha256,
        "laptopName": state.laptop_name,
    });
    let qr_payload = payload_obj.to_string();
    let qr_data_url = generate_qr_data_url(&qr_payload);
    let send_url = diag
        .host_candidates
        .first()
        .map(|h| format!("https://{h}:{}/send", state.port));

    Ok(PairingInfo {
        laptop_name: state.laptop_name.clone(),
        port: state.port,
        host_candidates: diag.host_candidates,
        pairing_pin,
        cert_fingerprint_sha256: state.cert_fingerprint_sha256.clone(),
        qr_payload,
        qr_data_url,
        send_url,
    })
}

#[tauri::command]
async fn devices_list(state: State<'_, Arc<AppState>>) -> Result<Vec<PairedDevice>, String> {
    Ok(state.config_store.get_config().await.paired_devices)
}

#[tauri::command]
async fn devices_update_edge(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    device_id: String,
    edge: DeviceEdge,
) -> Result<PairedDevice, String> {
    let device = state
        .config_store
        .update_device_edge(&device_id, edge)
        .await?;
    let _ = app.emit(
        EVENT_DEVICE,
        DeviceEvent::Updated {
            device: device.clone(),
        },
    );
    state
        .lan_state
        .send_event_to_device(
            &device_id,
            serde_json::json!({
                "type": "device:edge-updated",
                "edge": edge,
            }),
        )
        .await;
    Ok(device)
}

#[tauri::command]
async fn devices_unpair(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    device_id: String,
) -> Result<(), String> {
    let removed = state.config_store.unpair_device(&device_id).await?;
    if removed {
        state.lan_state.disconnect_device(&device_id).await;
        let _ = app.emit(EVENT_DEVICE, DeviceEvent::Unpaired { device_id });
    }
    Ok(())
}

#[tauri::command]
async fn devices_rotate_pin(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let pairing_pin = state.config_store.rotate_pairing_pin().await;
    let _ = app.emit(
        EVENT_DEVICE,
        DeviceEvent::PinRotated {
            pairing_pin: pairing_pin.clone(),
        },
    );
    Ok(pairing_pin)
}

#[tauri::command]
fn devices_get_network_diagnostics(state: State<'_, Arc<AppState>>) -> NetworkDiagnostics {
    network_diag::get_network_diagnostics(state.port)
}

// --- Media ---

#[tauri::command]
fn media_get_state(state: State<'_, Arc<AppState>>) -> MediaState {
    state.media_bridge.get_state()
}

#[tauri::command]
fn media_command(
    state: State<'_, Arc<AppState>>,
    cmd: String,
    position_ms: Option<f64>,
) -> Result<(), String> {
    let valid = matches!(
        cmd.as_str(),
        "play" | "pause" | "toggle" | "next" | "prev" | "seek"
    );
    if !valid {
        return Err(format!("Unsupported media command: {cmd}"));
    }
    state.media_bridge.send_command(&cmd, position_ms);
    Ok(())
}

// --- Notes ---

#[tauri::command]
async fn notes_list(state: State<'_, Arc<AppState>>) -> Result<Vec<NoteSummary>, String> {
    Ok(state.notes_store.list_notes().await)
}

#[tauri::command]
async fn notes_get(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<Option<NoteDocument>, String> {
    Ok(state.notes_store.get_note(&id).await)
}

#[tauri::command]
async fn notes_create(
    state: State<'_, Arc<AppState>>,
    draft: NoteDraft,
) -> Result<NoteDocument, String> {
    state.notes_store.create_note(draft).await
}

#[tauri::command]
async fn notes_update(
    state: State<'_, Arc<AppState>>,
    id: String,
    patch: NotePatch,
) -> Result<NoteDocument, String> {
    state.notes_store.update_note(&id, patch).await
}

#[tauri::command]
async fn notes_delete(state: State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    state.notes_store.delete_note(&id).await
}

#[tauri::command]
async fn notes_restore(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<Option<NoteDocument>, String> {
    state.notes_store.restore_note(&id).await
}

#[tauri::command]
async fn notes_empty_trash(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    state.notes_store.empty_trash().await
}

#[tauri::command]
async fn notes_save_attachment(
    state: State<'_, Arc<AppState>>,
    note_id: String,
    mime_type: String,
    bytes_base64: String,
) -> Result<SaveAttachmentResult, String> {
    let rel_path = state
        .notes_store
        .save_attachment(&note_id, &mime_type, &bytes_base64)
        .await?;
    Ok(SaveAttachmentResult { rel_path })
}

#[tauri::command]
async fn notes_read_attachment_data_url(
    state: State<'_, Arc<AppState>>,
    rel_path: String,
) -> Result<Option<String>, String> {
    state.notes_store.read_attachment_data_url(&rel_path).await
}

#[tauri::command]
async fn notes_get_config(state: State<'_, Arc<AppState>>) -> Result<NotesConfig, String> {
    Ok(state.notes_store.get_config().await)
}

#[tauri::command]
async fn notes_choose_external_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<Option<NotesConfig>, String> {
    let current = state.notes_store.get_config().await.external_dir;
    let app_clone = app.clone();
    let chosen = state
        .window_mgr
        .with_dialog_overlay_suspended(async move {
            tauri::async_runtime::spawn_blocking(move || {
                let mut builder = app_clone
                    .dialog()
                    .file()
                    .set_title("Choose external Notes folder");
                if let Some(dir) = current.as_deref() {
                    if !dir.trim().is_empty() {
                        builder = builder.set_directory(dir);
                    }
                }
                builder.blocking_pick_folder().map(|p| p.to_string())
            })
            .await
            .map_err(|e| format!("Folder dialog failed: {e}"))
        })
        .await?;

    let Some(dir) = chosen else {
        return Ok(None);
    };
    state
        .config_store
        .set_external_notes_folder(Some(dir.clone()))
        .await?;
    let cfg = state
        .notes_store
        .apply_external_folder(PathBuf::from(dir))
        .await?;
    Ok(Some(cfg))
}

#[tauri::command]
async fn notes_open_folder(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let cfg = state.notes_store.get_config().await;
    let target = match cfg.external_dir {
        Some(ext) if cfg.external_available => ext,
        _ => cfg.internal_dir,
    };
    open_path_in_os(Path::new(&target), false)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let paths = AppPaths::resolve(None);
            let laptop_name = hostname::get()
                .ok()
                .and_then(|s| s.into_string().ok())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "IslandBridge PC".to_string());

            let config_store = ConfigStore::new(paths.config_path.clone());
            let notes_store = NotesStore::new(paths.notes_internal_dir.clone());
            let transfer_mgr = TransferManager::new(paths.transfers_path.clone());

            let (port, fullscreen_hide, external_notes_dir, tls) = tauri::async_runtime::block_on(
                async {
                    config_store.load().await?;
                    let cfg = config_store.get_config().await;
                    let tls = tls_manager::ensure_tls_identity(&paths.tls_dir).await?;
                    let ext_path = cfg.external_notes_folder.map(PathBuf::from);
                    notes_store.init(ext_path.clone()).await?;
                    transfer_mgr.load().await?;
                    Ok::<_, String>((cfg.port, cfg.fullscreen_hide, ext_path, tls))
                },
            )?;
            let _ = external_notes_dir;

            let handle_notes = handle.clone();
            let ns_clone = notes_store.clone();
            tauri::async_runtime::block_on(async move {
                ns_clone
                    .set_event_listener(Arc::new(move |ev| {
                        let _ = handle_notes.emit(EVENT_NOTES, ev);
                    }))
                    .await;
            });

            let handle_pair = handle.clone();
            let lan_state = LanServerState::new(
                config_store.clone(),
                transfer_mgr.clone(),
                laptop_name.clone(),
                port,
                Arc::new(move |device| {
                    let _ = handle_pair.emit(EVENT_DEVICE, DeviceEvent::Paired { device });
                }),
            );

            let handle_tx = handle.clone();
            let lan_tx = lan_state.clone();
            let tm_clone = transfer_mgr.clone();
            tauri::async_runtime::block_on(async move {
                tm_clone
                    .set_event_listener(Arc::new(move |ev| {
                        let _ = handle_tx.emit(EVENT_TRANSFER, ev.clone());
                        let lan = lan_tx.clone();
                        tauri::async_runtime::spawn(async move {
                            lan.forward_transfer_event(ev).await;
                        });
                    }))
                    .await;
            });

            let server_handle = tauri::async_runtime::block_on(async {
                start_lan_server(lan_state.clone(), &tls, port).await
            })
            .ok();

            let discovery = DiscoveryService::start(port, &laptop_name, &tls.fingerprint_sha256);

            let handle_media = handle.clone();
            let media_bridge = MediaBridge::start(Arc::new(move |state| {
                let _ = handle_media.emit(EVENT_MEDIA, state);
            }));

            let window_mgr = WindowManager::new(handle.clone(), fullscreen_hide);
            window_mgr.init_window();

            let wm_tray = window_mgr.clone();
            let ns_tray = notes_store.clone();
            let cs_tray = config_store.clone();
            let handle_pin = handle.clone();
            let handle_quit = handle.clone();
            let mb_quit = media_bridge.clone();

            let tray_mgr = TrayManager::create(
                &handle,
                TrayCallbacks {
                    is_visible: Arc::new({
                        let wm = wm_tray.clone();
                        move || wm.is_visible()
                    }),
                    is_fullscreen_hide_paused: Arc::new({
                        let wm = wm_tray.clone();
                        move || wm.is_fullscreen_hide_paused()
                    }),
                    on_toggle_visible: Arc::new({
                        let wm = wm_tray.clone();
                        move || {
                            wm.toggle_visible();
                        }
                    }),
                    on_toggle_pause_fullscreen: Arc::new({
                        let wm = wm_tray.clone();
                        move |paused| {
                            wm.set_fullscreen_hide_paused(paused);
                        }
                    }),
                    on_open_notes_folder: Arc::new(move || {
                        let ns = ns_tray.clone();
                        tauri::async_runtime::spawn(async move {
                            let cfg = ns.get_config().await;
                            let target = match cfg.external_dir {
                                Some(ext) if cfg.external_available => ext,
                                _ => cfg.internal_dir,
                            };
                            let _ = open_path_in_os(Path::new(&target), false);
                        });
                    }),
                    on_rotate_pin: Arc::new(move || {
                        let cs = cs_tray.clone();
                        let h = handle_pin.clone();
                        tauri::async_runtime::spawn(async move {
                            let pairing_pin = cs.rotate_pairing_pin().await;
                            let _ = h.emit(EVENT_DEVICE, DeviceEvent::PinRotated { pairing_pin });
                        });
                    }),
                    on_quit: Arc::new(move || {
                        mb_quit.stop();
                        handle_quit.exit(0);
                    }),
                },
            )?;

            let tray_vis = tray_mgr.clone();
            window_mgr.set_visibility_listener(Arc::new(move |_visible| {
                tray_vis.refresh();
            }));

            let app_state = Arc::new(AppState {
                laptop_name,
                port,
                cert_fingerprint_sha256: tls.fingerprint_sha256,
                config_store,
                transfer_mgr,
                notes_store,
                lan_state,
                media_bridge,
                window_mgr,
                _discovery: Mutex::new(Some(discovery)),
                _server_handle: Mutex::new(server_handle),
            });

            use tauri::Manager;
            app.manage(app_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window_set_interactive_rects,
            window_set_focusable,
            window_set_fullscreen_hide,
            window_get_display_info,
            window_move_by,
            window_reset_position,
            transfers_list,
            transfers_pick_destination_folder,
            transfers_accept,
            transfers_cancel,
            transfers_pause,
            transfers_resume,
            transfers_open_in_explorer,
            transfers_start_drag_out,
            transfers_dismiss,
            transfers_get_free_space,
            transfers_list_favorite_folders,
            transfers_set_favorite_folders,
            devices_get_pairing_info,
            devices_list,
            devices_update_edge,
            devices_unpair,
            devices_rotate_pin,
            devices_get_network_diagnostics,
            media_get_state,
            media_command,
            notes_list,
            notes_get,
            notes_create,
            notes_update,
            notes_delete,
            notes_restore,
            notes_empty_trash,
            notes_save_attachment,
            notes_read_attachment_data_url,
            notes_get_config,
            notes_choose_external_folder,
            notes_open_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running IslandBridge");
}
