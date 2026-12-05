//! `fs.list`: one folder's entries on the engine's machine. The desktop's folder picker
//! uses it for environments the OS dialog can't browse (a WSL distro, an SSH host).

use std::path::{Path, PathBuf};

use genie_protocol::api::config::{FsEntry, FsListParams, FsListResult};
use genie_protocol::{ErrorKind, RpcError};

fn home() -> Option<PathBuf> {
    std::env::home_dir()
}

/// Display form of a path: no Windows `\\?\` verbatim prefix (`\\?\UNC\x` → `\\x`).
fn plain(p: &Path) -> String {
    let s = p.display().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s
    }
}

fn resolve(path: Option<&str>, home: &Path) -> PathBuf {
    match path.map(str::trim).filter(|p| !p.is_empty()) {
        None | Some("~") => home.to_path_buf(),
        Some(p) => match p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
            Some(rest) => home.join(rest),
            None => PathBuf::from(p),
        },
    }
}

pub(crate) fn list(p: &FsListParams) -> Result<FsListResult, RpcError> {
    let home = home()
        .ok_or_else(|| RpcError::new(ErrorKind::InvalidState, "the home folder is not known"))?;
    list_in(p.path.as_deref(), &home)
}

fn list_in(path: Option<&str>, home: &Path) -> Result<FsListResult, RpcError> {
    let wanted = resolve(path, home);
    if !wanted.is_absolute() {
        return Err(RpcError::invalid_params(format!(
            "{} is not an absolute path",
            wanted.display()
        )));
    }
    let dir = std::fs::canonicalize(&wanted).map_err(|_| {
        RpcError::invalid_params(format!("The folder {} doesn't exist.", wanted.display()))
    })?;
    if !dir.is_dir() {
        return Err(RpcError::invalid_params(format!(
            "{} is not a folder.",
            wanted.display()
        )));
    }
    let read = std::fs::read_dir(&dir)
        .map_err(|e| RpcError::invalid_params(format!("Can't open {}: {e}", plain(&dir))))?;
    let mut entries: Vec<FsEntry> = read
        .filter_map(Result::ok)
        .filter_map(|e| {
            // `metadata` follows symlinks, so a link to a folder lists as a folder; a
            // broken link fails here and is skipped.
            let meta = std::fs::metadata(e.path()).ok()?;
            Some(FsEntry {
                name: e.file_name().to_string_lossy().into_owned(),
                dir: meta.is_dir(),
            })
        })
        .collect();
    entries.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    let shown = PathBuf::from(plain(&dir));
    Ok(FsListResult {
        parent: shown.parent().map(plain),
        path: plain(&shown),
        home: plain(home),
        entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_first_then_files_case_insensitive() {
        let t = tempfile::tempdir().unwrap();
        for d in ["beta", "Alpha", ".hidden"] {
            std::fs::create_dir(t.path().join(d)).unwrap();
        }
        for f in ["b.txt", "A.txt", ".env"] {
            std::fs::write(t.path().join(f), "x").unwrap();
        }
        let r = list_in(Some(&t.path().display().to_string()), t.path()).unwrap();
        let names: Vec<(&str, bool)> = r.entries.iter().map(|e| (e.name.as_str(), e.dir)).collect();
        assert_eq!(
            names,
            [
                (".hidden", true),
                ("Alpha", true),
                ("beta", true),
                (".env", false),
                ("A.txt", false),
                ("b.txt", false)
            ]
        );
        assert!(!r.path.starts_with(r"\\?\"));
        assert!(r.parent.is_some());
    }

    #[test]
    fn home_and_tilde() {
        let t = tempfile::tempdir().unwrap();
        std::fs::create_dir(t.path().join("proj")).unwrap();
        let home = std::fs::canonicalize(t.path()).unwrap();
        let none = list_in(None, &home).unwrap();
        assert_eq!(none.path, plain(&home));
        assert_eq!(none.home, plain(&home));
        let tilde = list_in(Some("~/proj"), &home).unwrap();
        assert_eq!(tilde.path, plain(&home.join("proj")));
    }

    #[test]
    fn missing_file_and_relative_paths_are_refused() {
        let t = tempfile::tempdir().unwrap();
        let f = t.path().join("file.txt");
        std::fs::write(&f, "x").unwrap();
        let bad = |p: &str| list_in(Some(p), t.path()).unwrap_err().code;
        let invalid = RpcError::invalid_params("").code;
        assert_eq!(bad(&t.path().join("nope").display().to_string()), invalid);
        assert_eq!(bad(&f.display().to_string()), invalid);
        assert_eq!(bad("relative/dir"), invalid);
    }

    #[test]
    fn verbatim_prefix_is_dropped() {
        assert_eq!(plain(Path::new(r"\\?\C:\x")), r"C:\x");
        assert_eq!(plain(Path::new(r"\\?\UNC\srv\share")), r"\\srv\share");
        assert_eq!(plain(Path::new("/home/a")), "/home/a");
    }
}
