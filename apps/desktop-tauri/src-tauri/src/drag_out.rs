use crate::models::DragOutResult;
use std::path::Path;

/// Initiates a copy-safe native Windows OLE drag-out (`DROPEFFECT_COPY`) for `file_path`.
/// Never moves or deletes the source file when the drag finishes so asynchronous drop
/// targets (Explorer, Chrome, Discord) always read intact data.
pub fn start_copy_safe_drag_out(file_path: &str) -> DragOutResult {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return DragOutResult {
            ok: false,
            error: Some("File path must not be empty".to_string()),
        };
    }

    let path = Path::new(trimmed);
    if !path.exists() {
        return DragOutResult {
            ok: false,
            error: Some(format!("File does not exist: {trimmed}")),
        };
    }

    #[cfg(windows)]
    {
        match win_ole::do_copy_drag(path) {
            Ok(()) => DragOutResult {
                ok: true,
                error: None,
            },
            Err(err) => DragOutResult {
                ok: false,
                error: Some(err),
            },
        }
    }

    #[cfg(not(windows))]
    {
        DragOutResult {
            ok: false,
            error: Some("Native OLE drag-out is only supported on Windows".to_string()),
        }
    }
}

#[cfg(windows)]
mod win_ole {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows::core::{implement, Result as WinResult, PCWSTR};
    use windows::Win32::Foundation::{BOOL, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, S_OK};
    use windows::Win32::System::Com::{CoTaskMemFree, IDataObject};
    use windows::Win32::System::Ole::{
        DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize,
        DROPEFFECT, DROPEFFECT_COPY,
    };
    use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{ILClone, ILCreateFromPathW, ILFindLastID, ILRemoveLastID, SHCreateDataObject};

    #[implement(IDropSource)]
    struct CopyOnlyDropSource;

    impl IDropSource_Impl for CopyOnlyDropSource_Impl {
        fn QueryContinueDrag(&self, escape_pressed: BOOL, key_state: MODIFIERKEYS_FLAGS) -> windows::core::HRESULT {
            if escape_pressed.as_bool() {
                return DRAGDROP_S_CANCEL;
            }
            // MK_LBUTTON = 0x0001
            if (key_state.0 & 0x0001) == 0 {
                return DRAGDROP_S_DROP;
            }
            S_OK
        }

        fn GiveFeedback(&self, _effect: DROPEFFECT) -> windows::core::HRESULT {
            DRAGDROP_S_USEDEFAULTCURSORS
        }
    }

    pub fn do_copy_drag(path: &Path) -> Result<(), String> {
        let wide: Vec<u16> = OsStr::new(path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        unsafe {
            let ole_init = OleInitialize(None);
            let should_uninit = ole_init.is_ok();

            let result: Result<(), String> = (|| {
                let full_pidl = ILCreateFromPathW(PCWSTR::from_raw(wide.as_ptr()));
                if full_pidl.is_null() {
                    return Err("Failed to resolve shell item ID list".to_string());
                }

                let parent_pidl = ILClone(full_pidl);
                if parent_pidl.is_null() {
                    CoTaskMemFree(Some(full_pidl as *const _));
                    return Err("Failed to clone shell item ID list".to_string());
                }

                let removed = ILRemoveLastID(Some(parent_pidl));
                let child_ptr = ILFindLastID(full_pidl);
                if !removed.as_bool() || child_ptr.is_null() {
                    CoTaskMemFree(Some(parent_pidl as *const _));
                    CoTaskMemFree(Some(full_pidl as *const _));
                    return Err("Cannot drag root drive path".to_string());
                }

                let children: [*const ITEMIDLIST; 1] = [child_ptr as *const ITEMIDLIST];
                let data_obj: WinResult<IDataObject> =
                    SHCreateDataObject(Some(parent_pidl), Some(&children), None);

                let cleanup = || {
                    CoTaskMemFree(Some(parent_pidl as *const _));
                    CoTaskMemFree(Some(full_pidl as *const _));
                };

                let data_obj = match data_obj {
                    Ok(obj) => obj,
                    Err(e) => {
                        cleanup();
                        return Err(format!("SHCreateDataObject failed: {e}"));
                    }
                };

                let drop_source: IDropSource = CopyOnlyDropSource.into();
                let mut effect = DROPEFFECT::default();
                let hr = DoDragDrop(&data_obj, &drop_source, DROPEFFECT_COPY, &mut effect);
                cleanup();

                if hr == DRAGDROP_S_DROP || hr == DRAGDROP_S_CANCEL || hr == S_OK {
                    Ok(())
                } else {
                    Err(format!("DoDragDrop failed: 0x{:08X}", hr.0 as u32))
                }
            })();

            if should_uninit {
                OleUninitialize();
            }
            result
        }
    }
}
