use super::paths::{
    self, absent, dir, io_at, regular, sync_dir, sync_file, unique_child, Identity,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

const LOCK: &str = "owner-v1";
const OWNER: &str = "owner";
const JOURNAL: &str = "journal";
const COMMITTED: &str = "committed";
const ASSET: &str = "asset";
const MOVED_SOURCE: &str = "source-displaced";
const UNDONE_TARGET: &str = "target-displaced";
const STAGING: &str = "staging";
const RETIRED: &str = "retired";
pub(super) const ACTIVE: &str = "active";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Journal {
    pub version: u32,
    pub source: String,
    pub destination: String,
    pub asset_digest: String,
    pub files: Vec<FileChange>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FileChange {
    pub path: String,
    pub before_digest: String,
    pub after_digest: String,
}

pub(super) struct Workspace {
    pub root: PathBuf,
    control: PathBuf,
    lock_path: PathBuf,
    lock: File,
}

impl Drop for Workspace {
    fn drop(&mut self) {
        // A concurrent fork can briefly retain the open file until exec closes it.
        let _ = self.lock.unlock();
    }
}

impl Workspace {
    pub fn open(project: &Path, create: bool) -> Result<Option<Self>, String> {
        let root = paths::project(project)?;
        let control = unique_child(&root, paths::PRIVATE)?;
        if paths::metadata(&control)?.is_none() {
            if !create {
                return Ok(None);
            }
            match create_private_dir(&control) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
                Err(error) => return io_at(&control, Err(error)),
            }
        }
        dir(&control)?;
        let lock = unique_child(&control, LOCK)?;
        let file = if regular(&lock)?.is_some() {
            paths::open_regular(&lock, true)?
        } else {
            if io_at(&control, fs::read_dir(&control))?.next().is_some() {
                return Err(unowned(&control));
            }
            if !create {
                return Ok(None);
            }
            // Exclusive creation publishes the ownership marker without a second write.
            let file = io_at(
                &lock,
                OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create_new(true)
                    .open(&lock),
            )?;
            sync_file(&file, &lock)?;
            sync_dir(&control)?;
            sync_dir(&root)?;
            file
        };
        file.try_lock()
            .map_err(|error| format!("Cannot lock the asset move journal: {error}"))?;
        if io_at(&lock, file.metadata())?.len() != 0 {
            return Err(unowned(&control));
        }
        Ok(Some(Self {
            root,
            control,
            lock_path: lock,
            lock: file,
        }))
    }

    pub fn active(&self) -> Result<Option<Stage>, String> {
        let path = unique_child(&self.control, ACTIVE)?;
        if paths::metadata(&path)?.is_none() {
            return Ok(None);
        }
        dir(&path)?;
        check_owner(&path, &self.lock_path)?;
        Ok(Some(Stage(path)))
    }

    pub fn clean_inactive(&self) -> Result<(), String> {
        for name in [STAGING, RETIRED] {
            let path = unique_child(&self.control, name)?;
            if paths::metadata(&path)?.is_some() {
                clean_stage(&path, &self.lock_path, false)?;
            }
        }
        Ok(())
    }

    pub fn stage(&self) -> Result<Stage, String> {
        let path = unique_child(&self.control, STAGING)?;
        io_at(&path, create_private_dir(&path))?;
        let witness = path.join(OWNER);
        io_at(&witness, fs::hard_link(&self.lock_path, &witness))?;
        Ok(Stage(path))
    }

    pub fn publish(&self, stage: Stage) -> Result<Stage, String> {
        sync_dir(&stage.0)?;
        let active = unique_child(&self.control, ACTIVE)?;
        absent(&active)?;
        io_at(&active, fs::rename(&stage.0, &active))?;
        sync_dir(&self.control)?;
        Ok(Stage(active))
    }

    pub fn retire(&self, active: Stage) -> Result<(), String> {
        let retired = unique_child(&self.control, RETIRED)?;
        absent(&retired)?;
        io_at(&retired, fs::rename(&active.0, &retired))?;
        sync_dir(&self.control)?;
        clean_stage(&retired, &self.lock_path, true)
    }
}

fn create_private_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)
    }
    #[cfg(not(unix))]
    fs::create_dir(path)
}

pub(super) struct Stage(PathBuf);

impl Stage {
    pub fn read(&self) -> Result<Journal, String> {
        let path = self.path(JOURNAL)?;
        let file = paths::open_regular(&path, false)?;
        serde_json::from_reader(file)
            .map_err(|error| format!("Cannot read the asset move journal: {error}"))
    }

    pub fn write(&self, journal: &Journal) -> Result<(), String> {
        let path = self.path(JOURNAL)?;
        let file = create(&path)?;
        serde_json::to_writer(&file, journal)
            .map_err(|error| format!("Cannot write the asset move journal: {error}"))?;
        sync_file(&file, &path)
    }

    pub fn committed(&self) -> Result<bool, String> {
        Ok(regular(&self.path(COMMITTED)?)?.is_some())
    }

    pub fn commit(&self) -> Result<(), String> {
        let path = self.path(COMMITTED)?;
        sync_file(&create(&path)?, &path)?;
        sync_dir(&self.0)
    }

    pub fn asset(&self) -> Result<PathBuf, String> {
        self.path(ASSET)
    }

    pub fn moved_source(&self) -> Result<PathBuf, String> {
        self.path(MOVED_SOURCE)
    }

    pub fn undone_target(&self) -> Result<PathBuf, String> {
        self.path(UNDONE_TARGET)
    }

    pub fn patch(&self, index: usize, kind: &'static str) -> Result<PathBuf, String> {
        self.path(&format!("patch-{index}-{kind}"))
    }

    fn path(&self, name: &str) -> Result<PathBuf, String> {
        unique_child(&self.0, name)
    }
}

pub(super) fn create(path: &Path) -> Result<File, String> {
    io_at(
        path,
        OpenOptions::new().write(true).create_new(true).open(path),
    )
}

pub(super) fn stage_bytes(
    path: &Path,
    bytes: &[u8],
    permissions: fs::Permissions,
) -> Result<(), String> {
    let mut file = create(path)?;
    io_at(path, file.write_all(bytes))?;
    io_at(path, file.set_permissions(permissions))?;
    sync_file(&file, path)
}

pub(super) fn digest_bytes(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(super) fn digest_file(path: &Path) -> Result<String, String> {
    let mut file = paths::open_regular(path, false)?;
    let mut digest = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let read = io_at(path, file.read(&mut buffer))?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(hex::encode(digest.finalize()))
}

fn unowned(path: &Path) -> String {
    format!(
        "Reserved asset move directory has unrecognized ownership: {}",
        path.display()
    )
}

fn check_owner(path: &Path, lock: &Path) -> Result<PathBuf, String> {
    let owner = unique_child(path, OWNER)?;
    if regular(&owner)?.is_some() && Identity::from_path(&owner)? == Identity::from_path(lock)? {
        Ok(owner)
    } else {
        Err(unowned(path))
    }
}

fn clean_stage(path: &Path, lock: &Path, allow_deferred_cleanup: bool) -> Result<(), String> {
    dir(path)?;
    let mut entries = io_at(path, fs::read_dir(path))?.peekable();
    // An interrupted initialization or cleanup can leave the directory empty.
    if entries.peek().is_none() {
        return io_at(path, fs::remove_dir(path));
    }
    let owner = check_owner(path, lock)?;
    let mut files = Vec::new();
    for entry in entries {
        let entry = io_at(path, entry)?;
        let name = entry.file_name();
        let name = name
            .to_str()
            .ok_or("Invalid asset move journal filename.")?;
        if name == OWNER {
            continue;
        }
        let known = matches!(
            name,
            JOURNAL | COMMITTED | ASSET | MOVED_SOURCE | UNDONE_TARGET
        ) || name
            .strip_prefix("patch-")
            .and_then(|value| value.split_once('-'))
            .is_some_and(|(index, kind)| {
                index.parse::<usize>().is_ok()
                    && matches!(kind, "before" | "after" | "displaced" | "undone")
            });
        if !known {
            return Err(format!("Unexpected file in asset move journal: {name}"));
        }
        let child = entry.path();
        paths::existing(&child)?;
        files.push(child);
    }
    for child in files {
        io_at(&child, fs::remove_file(&child))?;
    }
    io_at(&owner, fs::remove_file(&owner))?;
    match fs::remove_dir(path) {
        Err(error)
            if cfg!(windows)
                && allow_deferred_cleanup
                && matches!(error.raw_os_error(), Some(5 | 32 | 145)) =>
        {
            // Windows can hold the retired directory open until a deleted link's handles close.
            Ok(())
        }
        result => io_at(path, result),
    }
}
