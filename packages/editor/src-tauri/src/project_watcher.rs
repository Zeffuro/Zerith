mod delivery;

use crate::native_fs::is_atomic_write_temp_path;
use delivery::{Changes, MAX_CHANGED_PATHS};
use notify::event::{CreateKind, ModifyKind, RemoveKind, RenameMode};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectFileWatcherPayload {
    path: String,
    generation: u64,
    changed_paths: Option<Vec<String>>,
}

const MAX_CHANGED_PATH_BYTES: usize = 4096;

#[derive(Default)]
pub(crate) struct ProjectFileWatcherState {
    sessions: Mutex<HashMap<String, WatcherSession>>,
}

#[derive(Default)]
struct WatcherSession {
    latest_generation: u64,
    close_listener_registered: bool,
    watcher: Option<ProjectFileWatcher>,
}

struct ProjectFileWatcher {
    generation: u64,
    stop_tx: Sender<()>,
    worker_handle: Option<JoinHandle<()>>,
    _watcher: RecommendedWatcher,
}

impl ProjectFileWatcher {
    fn stop(mut self) {
        let _ = self.stop_tx.send(());
        if let Some(worker_handle) = self.worker_handle.take() {
            let _ = worker_handle.join();
        }
    }
}

#[tauri::command]
pub(crate) fn start_project_file_watcher(
    app_handle: AppHandle,
    window: WebviewWindow,
    state: State<'_, ProjectFileWatcherState>,
    project_path: String,
    generation: u64,
) -> Result<(), String> {
    let normalized_project_path = PathBuf::from(project_path)
        .canonicalize()
        .map_err(|error| format!("Failed to resolve project path: {error}"))?;
    if !normalized_project_path.is_dir() {
        return Err("Project path is not a directory.".to_owned());
    }
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|error| format!("Project watcher lock poisoned: {error}"))?;
    let window_label = window.label().to_owned();
    let session = sessions.entry(window_label.clone()).or_default();
    if !session.close_listener_registered {
        let close_app = app_handle.clone();
        let close_label = window_label.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let state = close_app.state::<ProjectFileWatcherState>();
                if let Ok(mut sessions) = state.sessions.lock() {
                    if let Some(mut session) = sessions.remove(&close_label) {
                        if let Some(watcher) = session.watcher.take() {
                            watcher.stop();
                        }
                    }
                };
            }
        });
        session.close_listener_registered = true;
    }
    if !session.accept_start(generation) {
        return Ok(());
    }

    let (event_tx, event_rx) = mpsc::sync_channel(delivery::CHANNEL_CAPACITY);
    let overflow = Arc::new(AtomicBool::new(false));
    let overflow_for_callback = Arc::clone(&overflow);
    let callback_path = normalized_project_path.clone();
    let mut watcher = RecommendedWatcher::new(
        move |event: notify::Result<Event>| match event {
            Ok(event) => {
                if let Some(changes) = project_event_changes(&callback_path, &event) {
                    if event_tx.try_send(changes).is_err() {
                        overflow_for_callback.store(true, Ordering::Release);
                    }
                }
            }
            Err(error) => {
                eprintln!("Project watcher error: {error}");
                overflow_for_callback.store(true, Ordering::Release);
            }
        },
        notify::Config::default(),
    )
    .map_err(|error| format!("Failed to create file watcher: {error}"))?;
    watcher
        .watch(&normalized_project_path, RecursiveMode::Recursive)
        .map_err(|error| format!("Failed to watch project: {error}"))?;

    if let Some(existing) = session.watcher.take() {
        existing.stop();
    }
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let worker_handle = std::thread::spawn(move || {
        delivery::process_events(event_rx, stop_rx, overflow, |changed_paths| {
            emit_project_invalidation(
                &app_handle,
                &window_label,
                &normalized_project_path,
                generation,
                changed_paths,
            );
        });
    });
    session.watcher = Some(ProjectFileWatcher {
        generation,
        stop_tx,
        worker_handle: Some(worker_handle),
        _watcher: watcher,
    });
    Ok(())
}

#[tauri::command]
pub(crate) fn stop_project_file_watcher(
    window: WebviewWindow,
    state: State<'_, ProjectFileWatcherState>,
    generation: u64,
) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|error| format!("Project watcher lock poisoned: {error}"))?;
    let session = sessions.entry(window.label().to_owned()).or_default();
    let active_generation = session.watcher.as_ref().map(|watcher| watcher.generation);
    if session.accept_stop(generation, active_generation) {
        if let Some(existing) = session.watcher.take() {
            existing.stop();
        }
    }
    Ok(())
}

impl WatcherSession {
    fn accept_start(&mut self, generation: u64) -> bool {
        if generation <= self.latest_generation {
            return false;
        }
        self.latest_generation = generation;
        true
    }

    fn accept_stop(&mut self, generation: u64, active_generation: Option<u64>) -> bool {
        self.latest_generation = self.latest_generation.max(generation);
        active_generation == Some(generation)
    }
}

fn project_event_changes(root: &Path, event: &Event) -> Option<Changes> {
    if event.need_rescan() {
        return Some(Changes::Unknown);
    }
    if matches!(event.kind, EventKind::Access(_)) {
        return None;
    }
    if !event.paths.is_empty()
        && event
            .paths
            .iter()
            .all(|path| path.is_absolute() && !path.starts_with(root))
    {
        return None;
    }
    if event.paths.is_empty()
        || matches!(event.kind, EventKind::Any | EventKind::Other)
        || matches!(
            event.kind,
            EventKind::Modify(ModifyKind::Name(RenameMode::Both))
        ) && event.paths.len() != 2
    {
        return Some(Changes::Unknown);
    }
    let mut paths = BTreeSet::new();
    for (index, path) in event.paths.iter().enumerate() {
        if !path.is_absolute() {
            return Some(Changes::Unknown);
        }
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        let Some(relative_path) = portable_relative_path(relative) else {
            return Some(Changes::Unknown);
        };
        let is_destination_or_folder = match event.kind {
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => index == 1,
            EventKind::Modify(ModifyKind::Name(RenameMode::To))
            | EventKind::Create(CreateKind::Folder)
            | EventKind::Remove(RemoveKind::Folder) => true,
            _ => false,
        };
        if !is_destination_or_folder && is_atomic_write_temp_path(path) {
            continue;
        }
        // Windows reports parent directory metadata alongside the changed file.
        if cfg!(windows)
            && matches!(event.kind, EventKind::Modify(ModifyKind::Any))
            && std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir())
            && path
                .canonicalize()
                .is_ok_and(|canonical| canonical == *path)
        {
            continue;
        }
        paths.insert(relative_path);
        if paths.len() > MAX_CHANGED_PATHS {
            return Some(Changes::Unknown);
        }
    }
    (!paths.is_empty()).then_some(Changes::Paths(paths))
}

fn portable_relative_path(path: &Path) -> Option<String> {
    if path.as_os_str().is_empty() || path.as_os_str().len() > MAX_CHANGED_PATH_BYTES {
        return None;
    }
    let parts: Option<Vec<&str>> = path
        .components()
        .map(|component| {
            let Component::Normal(part) = component else {
                return None;
            };
            let part = part.to_str()?;
            (!part.contains(['\\', ':']) && !part.chars().any(char::is_control)).then_some(part)
        })
        .collect();
    Some(parts?.join("/"))
}

fn path_has_canonical_ancestor(root: &Path, relative: &str) -> bool {
    let mut path = root.to_path_buf();
    path.extend(relative.split('/'));
    for ancestor in path
        .ancestors()
        .take_while(|ancestor| ancestor.starts_with(root))
    {
        match ancestor.canonicalize() {
            Ok(canonical) => return canonical == ancestor,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                if !matches!(ancestor.symlink_metadata(), Err(error) if error.kind() == ErrorKind::NotFound)
                {
                    return false;
                }
            }
            Err(_) => return false,
        }
    }
    false
}

fn emit_project_invalidation(
    app_handle: &AppHandle,
    window_label: &str,
    project_path: &Path,
    generation: u64,
    changed_paths: Option<Vec<String>>,
) {
    let payload = ProjectFileWatcherPayload {
        path: project_path.to_string_lossy().to_string(),
        generation,
        changed_paths: changed_paths.filter(|paths| {
            paths
                .iter()
                .all(|path| path_has_canonical_ancestor(project_path, path))
        }),
    };
    if let Err(error) = app_handle.emit_to(window_label, "project:file-changed", payload) {
        eprintln!("Failed to emit project invalidation: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_fs::write_atomic_bytes;
    use notify::event::{DataChange, Flag};
    use std::time::{Duration, Instant};

    fn paths(paths: &[&str]) -> Option<Changes> {
        Some(Changes::Paths(
            paths.iter().copied().map(str::to_owned).collect(),
        ))
    }

    #[test]
    fn reports_project_relative_paths_and_keeps_unregistered_temp_like_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        let event = Event::new(EventKind::Create(CreateKind::Any))
            .add_path(root.join("scenes").join("one.zerith"))
            .add_path(root.join("scenes").join("one.zerith"))
            .add_path(root.join("scenes").join(".zerith-write-1234567890ab.tmp"))
            .add_path(dir.path().join("outside.zerith"));
        assert_eq!(
            project_event_changes(&root, &event),
            paths(&["scenes/.zerith-write-1234567890ab.tmp", "scenes/one.zerith"])
        );
        let event = Event::new(EventKind::Remove(RemoveKind::File))
            .add_path(dir.path().join("outside.zerith"));
        assert_eq!(project_event_changes(&root, &event), None);
    }

    #[test]
    fn loss_and_unsafe_paths_require_a_full_project_invalidation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let modify = EventKind::Modify(ModifyKind::Data(DataChange::Any));
        for event in [
            Event::new(EventKind::Other).set_flag(Flag::Rescan),
            Event::new(modify),
            Event::new(modify).add_path(root.to_path_buf()),
            Event::new(modify).add_path(root.join("../outside.zerith")),
            Event::new(modify).add_path(PathBuf::from("relative.zerith")),
        ] {
            assert_eq!(project_event_changes(root, &event), Some(Changes::Unknown));
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_non_unicode_paths_and_preserves_alias_fallback_after_deletion() {
        use std::os::unix::{ffi::OsStrExt, fs::symlink};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let invalid_name = std::ffi::OsStr::from_bytes(b"scene-\xff.zerith");
        let event =
            Event::new(EventKind::Create(CreateKind::File)).add_path(root.join(invalid_name));
        assert_eq!(project_event_changes(&root, &event), Some(Changes::Unknown));
        std::fs::create_dir(root.join("scenes")).unwrap();
        symlink(root.join("scenes"), root.join("alias")).unwrap();
        assert!(path_has_canonical_ancestor(&root, "scenes/deleted.zerith"));
        assert!(!path_has_canonical_ancestor(&root, "alias/deleted.zerith"));
    }

    #[test]
    fn native_atomic_save_reports_only_the_destination() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let scenes = root.join("scenes");
        std::fs::create_dir(&scenes).unwrap();
        let destination = scenes.join("scene.zerith");
        std::fs::write(&destination, "original").unwrap();
        let (tx, rx) = mpsc::channel();
        let callback_root = root.clone();
        let mut watcher = RecommendedWatcher::new(
            move |event: notify::Result<Event>| {
                let changes = match &event {
                    Ok(event) => project_event_changes(&callback_root, event),
                    Err(_) => Some(Changes::Unknown),
                };
                if changes == Some(Changes::Unknown) {
                    eprintln!("Full invalidation from watcher: {event:?}");
                }
                if let Some(changes) = changes {
                    let _ = tx.send(changes);
                }
            },
            notify::Config::default(),
        )
        .unwrap();
        watcher.watch(&root, RecursiveMode::Recursive).unwrap();
        // FSEvents can still deliver fixture creation events after watch() returns.
        let quiet_window = Duration::from_millis(250);
        let deadline = Instant::now() + Duration::from_secs(5);
        std::fs::write(scenes.join("ready.zerith"), "ready").unwrap();
        let mut ready = false;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                remaining >= quiet_window,
                "Watcher did not settle after setup"
            );
            match rx.recv_timeout(quiet_window) {
                Ok(changes) => ready |= Some(changes) == paths(&["scenes/ready.zerith"]),
                Err(mpsc::RecvTimeoutError::Timeout) if ready => break,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(error) => panic!("Watcher stopped during setup: {error}"),
            }
        }
        write_atomic_bytes(&destination, b"updated", Some("original"), false).unwrap();
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).ok(),
            paths(&["scenes/scene.zerith"])
        );
        let start = Instant::now();
        while let Ok(changes) = rx.recv_timeout(quiet_window.saturating_sub(start.elapsed())) {
            assert_eq!(Some(changes), paths(&["scenes/scene.zerith"]));
        }
        assert!(path_has_canonical_ancestor(&root, "scenes/scene.zerith"));
    }

    #[test]
    fn stale_start_cannot_replace_a_newer_session() {
        let mut session = WatcherSession::default();
        assert!(session.accept_start(10));
        assert!(session.accept_start(12));
        assert!(!session.accept_start(11));
        assert!(!session.accept_start(12));
        assert!(!session.accept_stop(10, Some(12)));
        assert!(session.accept_stop(12, Some(12)));
        assert!(!session.accept_start(12));
    }

    #[test]
    fn cleanup_before_start_cancels_that_pending_generation() {
        let mut session = WatcherSession::default();
        assert!(!session.accept_stop(10, None));
        assert!(!session.accept_start(10));
        assert!(session.accept_start(11));
    }
}
