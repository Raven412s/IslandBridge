use std::sync::{Arc, Mutex};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;

pub struct TrayCallbacks {
    pub is_visible: Arc<dyn Fn() -> bool + Send + Sync>,
    pub is_fullscreen_hide_paused: Arc<dyn Fn() -> bool + Send + Sync>,
    pub on_toggle_visible: Arc<dyn Fn() + Send + Sync>,
    pub on_toggle_pause_fullscreen: Arc<dyn Fn(bool) + Send + Sync>,
    pub on_open_notes_folder: Arc<dyn Fn() + Send + Sync>,
    pub on_rotate_pin: Arc<dyn Fn() + Send + Sync>,
    pub on_quit: Arc<dyn Fn() + Send + Sync>,
}

#[derive(Clone)]
pub struct TrayManager {
    toggle_item: Arc<Mutex<Option<MenuItem<tauri::Wry>>>>,
    pause_item: Arc<Mutex<Option<CheckMenuItem<tauri::Wry>>>>,
    callbacks: Arc<TrayCallbacks>,
}

impl TrayManager {
    pub fn create(app: &AppHandle, callbacks: TrayCallbacks) -> Result<Self, String> {
        let callbacks = Arc::new(callbacks);
        let initial_label = if (callbacks.is_visible)() {
            "Hide Island"
        } else {
            "Show Island"
        };
        let toggle_item =
            MenuItem::with_id(app, "toggle_island", initial_label, true, None::<&str>)
                .map_err(|e| format!("Failed to create tray toggle item: {e}"))?;
        let pause_item = CheckMenuItem::with_id(
            app,
            "pause_fullscreen_hide",
            "Pause Fullscreen Auto-Hide",
            true,
            (callbacks.is_fullscreen_hide_paused)(),
            None::<&str>,
        )
        .map_err(|e| format!("Failed to create tray pause item: {e}"))?;
        let sep1 = PredefinedMenuItem::separator(app)
            .map_err(|e| format!("Failed to create tray separator: {e}"))?;
        let notes_item =
            MenuItem::with_id(app, "open_notes", "Open Notes Folder", true, None::<&str>)
                .map_err(|e| format!("Failed to create tray notes item: {e}"))?;
        let rotate_item =
            MenuItem::with_id(app, "rotate_pin", "Rotate Pairing PIN", true, None::<&str>)
                .map_err(|e| format!("Failed to create tray rotate item: {e}"))?;
        let sep2 = PredefinedMenuItem::separator(app)
            .map_err(|e| format!("Failed to create tray separator: {e}"))?;
        let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)
            .map_err(|e| format!("Failed to create tray quit item: {e}"))?;

        let menu = Menu::with_items(
            app,
            &[
                &toggle_item,
                &pause_item,
                &sep1,
                &notes_item,
                &rotate_item,
                &sep2,
                &quit_item,
            ],
        )
        .map_err(|e| format!("Failed to build tray menu: {e}"))?;

        let mgr = Self {
            toggle_item: Arc::new(Mutex::new(Some(toggle_item))),
            pause_item: Arc::new(Mutex::new(Some(pause_item))),
            callbacks: callbacks.clone(),
        };

        let mgr_menu = mgr.clone();
        let mgr_click = mgr.clone();
        let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))
            .map_err(|e| format!("Failed to decode tray icon: {e}"))?;

        TrayIconBuilder::with_id("islandbridge-tray")
            .icon(icon)
            .tooltip("IslandBridge")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(move |_app, event| {
                match event.id().as_ref() {
                    "toggle_island" => {
                        (mgr_menu.callbacks.on_toggle_visible)();
                        mgr_menu.refresh();
                    }
                    "pause_fullscreen_hide" => {
                        let next_paused = !(mgr_menu.callbacks.is_fullscreen_hide_paused)();
                        (mgr_menu.callbacks.on_toggle_pause_fullscreen)(next_paused);
                        mgr_menu.refresh();
                    }
                    "open_notes" => (mgr_menu.callbacks.on_open_notes_folder)(),
                    "rotate_pin" => (mgr_menu.callbacks.on_rotate_pin)(),
                    "quit" => (mgr_menu.callbacks.on_quit)(),
                    _ => {}
                }
            })
            .on_tray_icon_event(move |_tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    (mgr_click.callbacks.on_toggle_visible)();
                    mgr_click.refresh();
                }
            })
            .build(app)
            .map_err(|e| format!("Failed to build tray icon: {e}"))?;

        Ok(mgr)
    }

    pub fn refresh(&self) {
        if let Some(item) = self.toggle_item.lock().unwrap().as_ref() {
            let label = if (self.callbacks.is_visible)() {
                "Hide Island"
            } else {
                "Show Island"
            };
            let _ = item.set_text(label);
        }
        if let Some(item) = self.pause_item.lock().unwrap().as_ref() {
            let _ = item.set_checked((self.callbacks.is_fullscreen_hide_paused)());
        }
    }
}
