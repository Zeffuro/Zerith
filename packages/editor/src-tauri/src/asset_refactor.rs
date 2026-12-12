#[path = "asset_refactor_journal.rs"]
mod journal;
#[path = "asset_refactor_paths.rs"]
mod paths;

use crate::native_fs::WRITE_LOCK;
use journal::{digest_bytes, digest_file, FileChange, Journal, Stage, Workspace, ACTIVE};
use paths::{absent, component_key, existing, io_at, regular, scoped, sync_dir, Identity};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::Path;

const VERSION: u32 = 1;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RefactorRequest {
    project_path: String,
    source: String,
    source_sha256: Option<String>,
    destination: String,
    files: Vec<Patch>,
    inputs: Vec<Input>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    path: String,
    before: String,
    after: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    path: String,
    content: String,
}

#[derive(Deserialize, PartialEq, Serialize)]
pub(crate) struct RefactorStatus {
    source: String,
    destination: String,
    committed: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Boundary {
    Published,
    TargetLinked,
    PatchDisplaced,
    PatchLinked,
    SourceDisplaced,
    Committed,
}

#[tauri::command]
pub(crate) async fn apply_asset_refactor(request: RefactorRequest) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || apply(&request, |_| {}))
        .await
        .map_err(|error| format!("Asset move task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn asset_refactor_status(
    project_path: String,
) -> Result<Option<RefactorStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || status(Path::new(&project_path)))
        .await
        .map_err(|error| format!("Asset move status task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn recover_asset_refactor(
    project_path: String,
    expected: RefactorStatus,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || recover(Path::new(&project_path), Some(&expected)))
        .await
        .map_err(|error| format!("Asset move recovery task failed: {error}"))?
}

pub(crate) fn ensure_no_pending_asset_refactor(project_path: &Path) -> Result<(), String> {
    let control = project_path.join(paths::PRIVATE);
    if let Some(metadata) = paths::metadata(&control)? {
        if !metadata.is_dir() || paths::metadata(&control.join(ACTIVE))?.is_some() {
            return Err("Resolve the pending asset move before using saved project files.".into());
        }
    }
    Ok(())
}

fn status(root: &Path) -> Result<Option<RefactorStatus>, String> {
    let Some(workspace) = Workspace::open(root, false)? else {
        return Ok(None);
    };
    workspace
        .active()?
        .map(|active| {
            let journal = checked_journal(&active)?;
            Ok(RefactorStatus {
                source: journal.source,
                destination: journal.destination,
                committed: active.committed()?,
            })
        })
        .transpose()
}

fn recover(root: &Path, expected: Option<&RefactorStatus>) -> Result<Vec<String>, String> {
    let _writes = WRITE_LOCK.lock().map_err(|_| "File write lock failed.")?;
    let Some(workspace) = Workspace::open(root, false)? else {
        return no_active_move(expected);
    };
    workspace.clean_inactive()?;
    if let Some(active) = workspace.active()? {
        return finish(&workspace, active, expected);
    }
    no_active_move(expected)
}

fn no_active_move(expected: Option<&RefactorStatus>) -> Result<Vec<String>, String> {
    if expected.is_some() {
        return Err("The pending asset move changed. Check the project again.".into());
    }
    Ok(Vec::new())
}

fn apply(request: &RefactorRequest, observe: impl Fn(Boundary)) -> Result<(), String> {
    check_paths(
        &request.source,
        &request.destination,
        request.files.iter().map(|file| file.path.as_str()),
    )?;
    let _writes = WRITE_LOCK.lock().map_err(|_| "File write lock failed.")?;
    let workspace = Workspace::open(Path::new(&request.project_path), true)?
        .ok_or("Asset move workspace unavailable.")?;
    if workspace.active()?.is_some() {
        return Err("Resolve the pending asset move before applying another.".into());
    }
    workspace.clean_inactive()?;
    let snapshots = snapshots(request)?;
    check_snapshots(&workspace.root, &snapshots)?;
    let source = scoped(&workspace.root, &request.source)?;
    let target = scoped(&workspace.root, &request.destination)?;
    absent(&target)?;
    let stage = workspace.stage()?;
    let journal = match prepare(request, &workspace.root, &source, &stage) {
        Ok(journal) => journal,
        Err(error) => {
            return match workspace.clean_inactive() {
                Ok(()) => Err(error),
                Err(cleanup) => Err(format!("{error} Asset journal cleanup failed: {cleanup}")),
            }
        }
    };
    let active = workspace.publish(stage)?;
    observe(Boundary::Published);
    if let Err(error) = install(
        request,
        &workspace.root,
        &snapshots,
        &active,
        &journal,
        &observe,
    ) {
        match active.committed() {
            Ok(true) => {
                return Err(format!(
                    "Asset move committed. Journal finalization remains pending: {error}"
                ));
            }
            Err(status) => {
                return Err(format!(
                    "{error} Asset move commit status could not be verified. Journal remains pending: {status}"
                ));
            }
            Ok(false) => (),
        }
        return match finish(&workspace, active, None) {
            Ok(_) => Err(error),
            Err(recovery) => Err(format!(
                "{error} Asset move recovery remains pending: {recovery}"
            )),
        };
    }
    workspace
        .retire(active)
        .map_err(|error| format!("Asset move committed. Journal finalization failed: {error}"))
}

fn prepare(
    request: &RefactorRequest,
    root: &Path,
    source: &Path,
    stage: &Stage,
) -> Result<Journal, String> {
    let asset = stage.asset()?;
    anchor(source, &asset)?;
    let asset_digest = digest_file(&asset)?;
    if request
        .source_sha256
        .as_deref()
        .is_some_and(|expected| expected != asset_digest)
    {
        return Err("The asset bytes changed. Preview the move again.".into());
    }
    let mut journal = Journal {
        version: VERSION,
        source: request.source.clone(),
        destination: request.destination.clone(),
        asset_digest,
        files: Vec::new(),
    };
    for (index, patch) in request.files.iter().enumerate() {
        let path = scoped(root, &patch.path)?;
        let before = stage.patch(index, "before")?;
        let permissions = anchor(&path, &before)?;
        check_text(&before, &patch.before)?;
        journal::stage_bytes(
            &stage.patch(index, "after")?,
            patch.after.as_bytes(),
            permissions,
        )?;
        journal.files.push(FileChange {
            path: patch.path.clone(),
            before_digest: digest_bytes(patch.before.as_bytes()),
            after_digest: digest_bytes(patch.after.as_bytes()),
        });
    }
    stage.write(&journal)?;
    Ok(journal)
}

fn anchor(source: &Path, backup: &Path) -> Result<fs::Permissions, String> {
    let permissions = existing(source)?.permissions();
    if permissions.readonly() {
        return Err(format!("File is read-only: {}", source.display()));
    }
    let file = paths::open_regular(source, true)?;
    paths::sync_file(&file, source)?;
    let identity = Identity::from_file(source, file)?;
    link(source, backup)?;
    if Identity::from_path(backup)? != identity {
        return Err(format!(
            "File changed while being staged: {}",
            source.display()
        ));
    }
    Ok(permissions)
}

fn install(
    request: &RefactorRequest,
    root: &Path,
    snapshots: &HashMap<&str, &str>,
    active: &Stage,
    journal: &Journal,
    observe: &impl Fn(Boundary),
) -> Result<(), String> {
    check_snapshots(root, snapshots)?;
    let asset = active.asset()?;
    let source = scoped(root, &journal.source)?;
    require_owned(&source, &asset, &journal.asset_digest)?;
    let target = scoped(root, &journal.destination)?;
    link(&asset, &target)?;
    observe(Boundary::TargetLinked);
    for (index, patch) in journal.files.iter().enumerate() {
        let path = scoped(root, &patch.path)?;
        let before = active.patch(index, "before")?;
        let after = active.patch(index, "after")?;
        check_digest(&after, &patch.after_digest)?;
        displace(
            &path,
            &before,
            &patch.before_digest,
            &active.patch(index, "displaced")?,
        )?;
        observe(Boundary::PatchDisplaced);
        link(&after, &scoped(root, &patch.path)?)?;
        observe(Boundary::PatchLinked);
    }
    require_owned(
        &scoped(root, &journal.destination)?,
        &asset,
        &journal.asset_digest,
    )?;
    displace(
        &scoped(root, &journal.source)?,
        &asset,
        &journal.asset_digest,
        &active.moved_source()?,
    )?;
    observe(Boundary::SourceDisplaced);
    let mut installed = snapshots.clone();
    if let Some(content) = installed.remove(journal.source.as_str()) {
        installed.insert(journal.destination.as_str(), content);
    }
    for patch in &request.files {
        installed.insert(patch.path.as_str(), patch.after.as_str());
    }
    check_snapshots(root, &installed)?;
    absent(&scoped(root, &journal.source)?)?;
    require_owned(
        &scoped(root, &journal.destination)?,
        &asset,
        &journal.asset_digest,
    )?;
    for (index, patch) in journal.files.iter().enumerate() {
        require_owned(
            &scoped(root, &patch.path)?,
            &active.patch(index, "after")?,
            &patch.after_digest,
        )?;
    }
    active.commit()?;
    observe(Boundary::Committed);
    Ok(())
}

fn finish(
    workspace: &Workspace,
    active: Stage,
    expected: Option<&RefactorStatus>,
) -> Result<Vec<String>, String> {
    let journal = checked_journal(&active)?;
    let committed = active.committed()?;
    if expected.is_some_and(|expected| {
        expected.committed != committed
            || expected.source != journal.source
            || expected.destination != journal.destination
    }) {
        return Err("The pending asset move changed. Check the project again.".into());
    }
    if !committed {
        rollback(&workspace.root, &active, &journal)?;
    }
    workspace.retire(active)?;
    Ok(journal.files.into_iter().map(|file| file.path).collect())
}

fn rollback(root: &Path, active: &Stage, journal: &Journal) -> Result<(), String> {
    let asset = active.asset()?;
    let source = scoped(root, &journal.source)?;
    let target = scoped(root, &journal.destination)?;
    let moved = active.moved_source()?;
    let undone = active.undone_target()?;
    check_digest(&asset, &journal.asset_digest)?;
    let source_present = owned(&source, &asset, &journal.asset_digest)?;
    let source_displaced = owned(&moved, &asset, &journal.asset_digest)?;
    owned(&target, &asset, &journal.asset_digest)?;
    owned(&undone, &asset, &journal.asset_digest)?;
    if !source_present && !source_displaced {
        return Err(format!(
            "Original asset was removed externally: {}",
            source.display()
        ));
    }
    // Check every affected path before changing any part of a conflicted operation.
    for (index, patch) in journal.files.iter().enumerate() {
        patch_state(root, active, index, patch)?;
    }
    if !owned(
        &scoped(root, &journal.source)?,
        &asset,
        &journal.asset_digest,
    )? {
        link(&asset, &scoped(root, &journal.source)?)?;
    }
    for (index, patch) in journal.files.iter().enumerate().rev() {
        let path = scoped(root, &patch.path)?;
        let after = active.patch(index, "after")?;
        let before = active.patch(index, "before")?;
        match patch_state(root, active, index, patch)? {
            PatchState::Before => continue,
            PatchState::After => displace(
                &path,
                &after,
                &patch.after_digest,
                &active.patch(index, "undone")?,
            )?,
            PatchState::Missing => (),
        }
        link(&before, &scoped(root, &patch.path)?)?;
    }
    if owned(
        &scoped(root, &journal.destination)?,
        &asset,
        &journal.asset_digest,
    )? {
        displace(
            &scoped(root, &journal.destination)?,
            &asset,
            &journal.asset_digest,
            &undone,
        )?;
    }
    require_owned(
        &scoped(root, &journal.source)?,
        &asset,
        &journal.asset_digest,
    )?;
    absent(&scoped(root, &journal.destination)?)?;
    for (index, patch) in journal.files.iter().enumerate() {
        require_owned(
            &scoped(root, &patch.path)?,
            &active.patch(index, "before")?,
            &patch.before_digest,
        )?;
    }
    Ok(())
}

enum PatchState {
    Before,
    After,
    Missing,
}

fn patch_state(
    root: &Path,
    active: &Stage,
    index: usize,
    patch: &FileChange,
) -> Result<PatchState, String> {
    let path = scoped(root, &patch.path)?;
    let before = active.patch(index, "before")?;
    let after = active.patch(index, "after")?;
    check_digest(&before, &patch.before_digest)?;
    check_digest(&after, &patch.after_digest)?;
    let displaced = owned(
        &active.patch(index, "displaced")?,
        &before,
        &patch.before_digest,
    )?;
    owned(&active.patch(index, "undone")?, &after, &patch.after_digest)?;
    if regular(&path)?.is_none() {
        if displaced {
            return Ok(PatchState::Missing);
        }
    } else {
        if same(&path, &before)? {
            check_digest(&path, &patch.before_digest)?;
            return Ok(PatchState::Before);
        }
        if same(&path, &after)? {
            check_digest(&path, &patch.after_digest)?;
            return Ok(PatchState::After);
        }
    }
    Err(format!(
        "File changed outside the asset move: {}",
        path.display()
    ))
}

fn displace(path: &Path, anchor: &Path, digest: &str, displaced: &Path) -> Result<(), String> {
    require_owned(path, anchor, digest)?;
    absent(displaced)?;
    io_at(path, fs::rename(path, displaced))?;
    if !same(displaced, anchor)? {
        // A concurrent replacement was moved. Return it exclusively or keep its bytes in the journal.
        link(displaced, path)?;
        if same(displaced, path)? {
            io_at(displaced, fs::remove_file(displaced))?;
        }
        return Err(format!(
            "File changed outside the asset move: {}",
            path.display()
        ));
    }
    sync_dir(displaced.parent().unwrap())?;
    sync_dir(path.parent().unwrap())
}

fn link(source: &Path, destination: &Path) -> Result<(), String> {
    existing(source)?;
    absent(destination)?;
    io_at(destination, fs::hard_link(source, destination))?;
    sync_dir(destination.parent().unwrap())
}

fn same(path: &Path, anchor: &Path) -> Result<bool, String> {
    Ok(Identity::from_path(path)? == Identity::from_path(anchor)?)
}

fn owned(path: &Path, anchor: &Path, digest: &str) -> Result<bool, String> {
    if regular(path)?.is_none() {
        return Ok(false);
    }
    if !same(path, anchor)? {
        return Err(format!(
            "File changed outside the asset move: {}",
            path.display()
        ));
    }
    check_digest(path, digest)?;
    Ok(true)
}

fn require_owned(path: &Path, anchor: &Path, digest: &str) -> Result<(), String> {
    if owned(path, anchor, digest)? {
        Ok(())
    } else {
        Err(format!("File is missing: {}", path.display()))
    }
}

fn check_digest(path: &Path, digest: &str) -> Result<(), String> {
    if digest_file(path)? == digest {
        Ok(())
    } else {
        Err(format!(
            "File contents changed outside the asset move: {}",
            path.display()
        ))
    }
}

fn check_paths<'a>(
    source: &str,
    destination: &str,
    patches: impl Iterator<Item = &'a str>,
) -> Result<(), String> {
    let mut visited = HashSet::new();
    for path in [source, destination] {
        paths::validate_relative(path)?;
        let key = component_key(path);
        if !path.starts_with("assets/")
            || path.contains(['%', '#'])
            || key == "assets/.zerith-library.json"
            || !visited.insert(key)
        {
            return Err("Choose two distinct asset file paths below assets/.".into());
        }
    }
    if paths::extension(source) != paths::extension(destination) {
        return Err("Keep the original file extension.".into());
    }
    if paths::source_text(source)
        && source.rsplit_once('/').unwrap().0 != destination.rsplit_once('/').unwrap().0
    {
        return Err("Project documents cannot move between directories.".into());
    }
    for path in patches {
        paths::validate_relative(path)?;
        if !paths::source_text(path) || !visited.insert(component_key(path)) {
            return Err(format!("Duplicate or unsupported text patch: {path}"));
        }
    }
    Ok(())
}

fn snapshots(request: &RefactorRequest) -> Result<HashMap<&str, &str>, String> {
    let mut snapshots = HashMap::new();
    let mut keys = HashSet::new();
    for input in &request.inputs {
        paths::validate_relative(&input.path)?;
        if !paths::source_text(&input.path) || !keys.insert(component_key(&input.path)) {
            return Err(format!(
                "Duplicate or unsupported saved input: {}",
                input.path
            ));
        }
        snapshots.insert(input.path.as_str(), input.content.as_str());
    }
    if !snapshots.contains_key("game.json") {
        return Err("Saved game.json is required.".into());
    }
    for patch in &request.files {
        if patch.before == patch.after
            || snapshots.get(patch.path.as_str()) != Some(&patch.before.as_str())
        {
            return Err(format!(
                "Patch does not match the saved input: {}",
                patch.path
            ));
        }
    }
    Ok(snapshots)
}

fn check_snapshots(root: &Path, snapshots: &HashMap<&str, &str>) -> Result<(), String> {
    let inventory = paths::text_inventory(root)?;
    if inventory.len() != snapshots.len()
        || !inventory
            .iter()
            .all(|path| snapshots.contains_key(path.as_str()))
    {
        return Err("Saved project source inventory changed. Refresh the preview.".into());
    }
    for (path, text) in snapshots {
        check_text(&scoped(root, path)?, text)?;
    }
    Ok(())
}

fn check_text(path: &Path, text: &str) -> Result<(), String> {
    let mut file = paths::open_regular(path, false)?;
    let mut content = Vec::new();
    io_at(path, file.read_to_end(&mut content))?;
    if content == text.as_bytes() {
        Ok(())
    } else {
        Err(format!(
            "Saved project text changed. Refresh the preview: {}",
            path.display()
        ))
    }
}

fn checked_journal(active: &Stage) -> Result<Journal, String> {
    let journal = active.read()?;
    if journal.version != VERSION {
        return Err("Unsupported asset move journal version.".into());
    }
    check_paths(
        &journal.source,
        &journal.destination,
        journal.files.iter().map(|file| file.path.as_str()),
    )?;
    Ok(journal)
}

#[cfg(test)]
#[path = "asset_refactor_tests.rs"]
mod tests;
