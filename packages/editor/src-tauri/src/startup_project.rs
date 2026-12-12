use std::{ffi::OsString, path::PathBuf};
use tauri::{Url, WebviewUrl};

pub(crate) fn project_url(
    args: impl Iterator<Item = OsString>,
) -> Result<Option<WebviewUrl>, &'static str> {
    let mut args = args.skip_while(|arg| arg != "--project");
    if args.next().is_none() {
        return Ok(None);
    }
    let manifest = PathBuf::from(
        args.next()
            .ok_or("--project needs an absolute manifest path")?,
    );
    if !manifest.is_absolute() {
        return Err("--project requires an absolute manifest path");
    }
    let path = manifest.to_str().ok_or("manifest path is not Unicode")?;
    let mut url = Url::parse("http://localhost/").expect("constant is a valid base URL");
    url.query_pairs_mut().append_pair("projectManifest", path);
    Ok(Some(WebviewUrl::App(PathBuf::from(format!(
        "index.html?{}",
        url.query().expect("manifest query is present")
    )))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_manifest_as_one_local_query_parameter() {
        let path = if cfg!(windows) {
            r"C:\novels\Café & tea #1\game.json"
        } else {
            "/novels/Café & tea #1/game.json"
        };
        let args = ["--project", path].into_iter().map(OsString::from);
        let Some(WebviewUrl::App(relative)) = project_url(args).unwrap() else {
            panic!("expected a local app URL");
        };
        let url = Url::parse("http://tauri.localhost/")
            .unwrap()
            .join(relative.to_str().unwrap())
            .unwrap();
        assert_eq!(url.path(), "/index.html");
        assert_eq!(
            url.query_pairs().collect::<Vec<_>>(),
            [("projectManifest".into(), path.into())]
        );
    }

    #[test]
    fn rejects_missing_or_relative_manifest() {
        assert!(project_url(std::iter::empty()).unwrap().is_none());
        for args in [vec!["--project"], vec!["--project", "game.json"]] {
            assert!(project_url(args.into_iter().map(OsString::from)).is_err());
        }
    }
}
