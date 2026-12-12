use icu_normalizer::ComposingNormalizer;
use std::collections::HashSet;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io;
use std::path::{Component, Path, PathBuf};

pub(super) const PRIVATE: &str = ".zerith-asset-refactor";

pub(super) fn io_at<T>(path: &Path, result: io::Result<T>) -> Result<T, String> {
    result.map_err(|error| format!("{}: {error}", path.display()))
}

pub(super) fn project(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute()
        || path.parent().is_none()
        || path.components().any(|part| part == Component::ParentDir)
    {
        return Err("Choose an absolute project directory without path aliases.".into());
    }
    for ancestor in path.ancestors() {
        dir(ancestor)?;
    }
    io_at(path, fs::canonicalize(path))
}

pub(super) fn component_key(name: &str) -> String {
    ComposingNormalizer::new_nfc()
        .normalize(name)
        .to_lowercase()
}

fn excluded(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        PRIVATE | ".git" | ".dev_docs" | "node_modules"
    )
}

pub(super) fn validate_relative(relative: &str) -> Result<(), String> {
    for name in relative.split('/') {
        let stem = name
            .split('.')
            .next()
            .unwrap()
            .trim_end()
            .to_ascii_uppercase();
        let reserved = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
            || ["COM", "LPT"].iter().any(|prefix| {
                stem.strip_prefix(prefix)
                    .is_some_and(|n| n.chars().count() == 1 && "123456789¹²³".contains(n))
            });
        if name.is_empty()
            || name == "."
            || name == ".."
            || name.ends_with(['.', ' '])
            || name.contains(['\\', ':', '<', '>', '"', '|', '?', '*'])
            || name.chars().any(char::is_control)
            || excluded(name)
            || reserved
        {
            return Err(format!("Invalid project path: {relative}"));
        }
    }
    Ok(())
}

pub(super) fn extension(path: &str) -> String {
    path.rsplit('/')
        .next()
        .and_then(|name| name.rsplit_once('.'))
        .map_or_else(String::new, |(_, suffix)| suffix.to_ascii_lowercase())
}

pub(super) fn source_text(path: &str) -> bool {
    matches!(extension(path).as_str(), "json" | "zerith")
}

pub(super) fn scoped(root: &Path, relative: &str) -> Result<PathBuf, String> {
    validate_relative(relative)?;
    let mut path = root.to_owned();
    let components = relative.split('/');
    let last = components.clone().count() - 1;
    for (index, name) in components.enumerate() {
        path = unique_child(&path, name)?;
        if index != last {
            dir(&path)?;
        }
    }
    regular(&path)?;
    Ok(path)
}

pub(super) fn unique_child(parent: &Path, name: &str) -> Result<PathBuf, String> {
    dir(parent)?;
    let wanted = component_key(name);
    let path = parent.join(name);
    let mut found = false;
    for entry in io_at(parent, fs::read_dir(parent))? {
        let entry = io_at(parent, entry)?;
        let actual = entry.file_name();
        if component_key(&actual.to_string_lossy()) == wanted {
            if actual != name || found {
                return Err(format!("Ambiguous path spelling: {}", path.display()));
            }
            found = true;
        }
    }
    if !found && metadata(&path)?.is_some() {
        return Err(format!("Path is a filesystem alias: {}", path.display()));
    }
    Ok(path)
}

pub(super) fn text_inventory(root: &Path) -> Result<HashSet<String>, String> {
    fn collect(path: &Path, prefix: &str, files: &mut HashSet<String>) -> Result<(), String> {
        dir(path)?;
        for entry in io_at(path, fs::read_dir(path))? {
            let entry = io_at(path, entry)?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| format!("Invalid Unicode name under {}", path.display()))?;
            if excluded(&name) {
                continue;
            }
            let relative = format!("{prefix}{name}");
            let child = entry.path();
            let data = metadata(&child)?.ok_or("Project inventory changed.")?;
            if data.is_dir() {
                collect(&child, &format!("{relative}/"), files)?;
            } else if data.is_file() && source_text(&relative) {
                files.insert(relative);
            }
        }
        Ok(())
    }
    let mut files = HashSet::new();
    collect(root, "", &mut files)?;
    Ok(files)
}

pub(super) fn metadata(path: &Path) -> Result<Option<Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(data) if is_link(&data) => Err(format!(
            "Symlinks and reparse points are unsupported: {}",
            path.display()
        )),
        Ok(data) => Ok(Some(data)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => io_at(path, Err(error)),
    }
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub(super) fn dir(path: &Path) -> Result<(), String> {
    if metadata(path)?.is_some_and(|data| data.is_dir()) {
        Ok(())
    } else {
        Err(format!("Directory is missing: {}", path.display()))
    }
}

pub(super) fn regular(path: &Path) -> Result<Option<Metadata>, String> {
    let data = metadata(path)?;
    if data.as_ref().is_some_and(|data| !data.is_file()) {
        return Err(format!("Expected a regular file: {}", path.display()));
    }
    Ok(data)
}

pub(super) fn existing(path: &Path) -> Result<Metadata, String> {
    regular(path)?.ok_or_else(|| format!("File is missing: {}", path.display()))
}

pub(super) fn open_regular(path: &Path, write: bool) -> Result<File, String> {
    existing(path)?;
    let mut options = OpenOptions::new();
    options.read(true).write(write);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = io_at(path, options.open(path))?;
    let data = io_at(path, file.metadata())?;
    if !data.is_file() || is_link(&data) {
        return Err(format!("Expected a regular file: {}", path.display()));
    }
    Ok(file)
}

#[derive(Debug)]
pub(super) struct Identity {
    key: (u64, u128),
    _file: File,
}

impl PartialEq for Identity {
    fn eq(&self, other: &Self) -> bool {
        self.key == other.key
    }
}

impl Identity {
    pub fn from_path(path: &Path) -> Result<Self, String> {
        Self::from_file(path, open_regular(path, false)?)
    }

    pub fn from_file(path: &Path, file: File) -> Result<Self, String> {
        #[cfg(windows)]
        let key = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO,
            };
            let mut id = FILE_ID_INFO::default();
            // The borrowed file handle and FILE_ID_INFO buffer stay valid for the call.
            let result = unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileIdInfo,
                    (&mut id as *mut FILE_ID_INFO).cast(),
                    std::mem::size_of::<FILE_ID_INFO>() as u32,
                )
            };
            if result == 0 || id.FileId.Identifier == [0; 16] {
                return Err(format!(
                    "Filesystem cannot identify files at {}.",
                    path.display()
                ));
            }
            (
                id.VolumeSerialNumber,
                u128::from_le_bytes(id.FileId.Identifier),
            )
        };
        #[cfg(unix)]
        let key = {
            use std::os::unix::fs::MetadataExt;
            let data = io_at(path, file.metadata())?;
            if data.ino() == 0 {
                return Err(format!(
                    "Filesystem cannot identify files at {}.",
                    path.display()
                ));
            }
            (data.dev(), u128::from(data.ino()))
        };
        Ok(Self { key, _file: file })
    }
}

pub(super) fn absent(path: &Path) -> Result<(), String> {
    if regular(path)?.is_some() {
        Err(format!("Destination already exists: {}", path.display()))
    } else {
        Ok(())
    }
}

pub(super) fn sync_file(file: &File, path: &Path) -> Result<(), String> {
    io_at(path, file.sync_all())
}

pub(super) fn sync_dir(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    sync_file(&io_at(path, File::open(path))?, path)?;
    #[cfg(not(unix))]
    dir(path)?;
    Ok(())
}
