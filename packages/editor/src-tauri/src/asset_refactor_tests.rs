use super::*;
use std::process::Command;

const BEFORE: &str = "// @id stable-line\r\n@playSound('/assets/first.wav')\r\n";
const AFTER: &str = "// @id stable-line\r\n@playSound('/assets/next/second.wav')\r\n";
const LOCALE_BEFORE: &str = "{ \"voice\": \"/assets/first.wav\" }\n";
const LOCALE_AFTER: &str = "{ \"voice\": \"/assets/next/second.wav\" }\n";
const MANIFEST: &str = "{ \"scenes\": { \"start\": \"scene.zerith\" } }\n";
const ASSET: &[u8] = &[0xff, 0, 52, 17, 0x80];

fn fixture() -> tempfile::TempDir {
    let parent = std::env::temp_dir().canonicalize().unwrap();
    let project = tempfile::tempdir_in(parent).unwrap();
    let root = project.path();
    fs::create_dir_all(root.join("assets/next")).unwrap();
    fs::write(root.join("assets/first.wav"), ASSET).unwrap();
    fs::write(root.join("scene.zerith"), BEFORE).unwrap();
    fs::write(root.join("locale.json"), LOCALE_BEFORE).unwrap();
    fs::write(root.join("game.json"), MANIFEST).unwrap();
    project
}

fn request(root: &Path) -> RefactorRequest {
    RefactorRequest {
        project_path: root.to_str().unwrap().into(),
        source: "assets/first.wav".into(),
        source_sha256: None,
        destination: "assets/next/second.wav".into(),
        files: [
            ("scene.zerith", BEFORE, AFTER),
            ("locale.json", LOCALE_BEFORE, LOCALE_AFTER),
        ]
        .into_iter()
        .map(|(path, before, after)| Patch {
            path: path.into(),
            before: before.into(),
            after: after.into(),
        })
        .collect(),
        inputs: [
            ("game.json", MANIFEST),
            ("scene.zerith", BEFORE),
            ("locale.json", LOCALE_BEFORE),
        ]
        .into_iter()
        .map(|(path, content)| Input {
            path: path.into(),
            content: content.into(),
        })
        .collect(),
    }
}

fn assert_consistent(root: &Path, committed: bool) {
    let (asset, absent_asset, text, locale) = if committed {
        (
            "assets/next/second.wav",
            "assets/first.wav",
            AFTER,
            LOCALE_AFTER,
        )
    } else {
        (
            "assets/first.wav",
            "assets/next/second.wav",
            BEFORE,
            LOCALE_BEFORE,
        )
    };
    assert_eq!(fs::read(root.join(asset)).unwrap(), ASSET);
    assert!(!root.join(absent_asset).exists());
    assert_eq!(
        fs::read(root.join("scene.zerith")).unwrap(),
        text.as_bytes()
    );
    assert_eq!(
        fs::read(root.join("locale.json")).unwrap(),
        locale.as_bytes()
    );
    assert_eq!(
        fs::read(root.join("game.json")).unwrap(),
        MANIFEST.as_bytes()
    );
    assert!(status(root).unwrap().is_none());
    ensure_no_pending_asset_refactor(root).unwrap();
}

#[test]
fn applies_one_move_and_preserves_asset_file_identity_and_exact_document_bytes() {
    let project = fixture();
    let root = project.path();
    let witness = root.join("fixture-identity");
    fs::hard_link(root.join("assets/first.wav"), &witness).unwrap();
    let identity = Identity::from_path(&witness).unwrap();
    apply(&request(root), |_| {}).unwrap();
    assert_consistent(root, true);
    assert_eq!(
        Identity::from_path(&root.join("assets/next/second.wav")).unwrap(),
        identity
    );
}

#[test]
fn refuses_replaced_asset_bytes_before_publishing_the_move() {
    let project = fixture();
    let root = project.path();
    let mut request = request(root);
    request.source_sha256 = Some(digest_bytes(ASSET));
    let file = root.join("assets/first.wav");
    fs::write(&file, b"other artwork").unwrap();
    assert!(apply(&request, |_| {})
        .unwrap_err()
        .contains("asset bytes changed"));
    assert_eq!(fs::read(&file).unwrap(), b"other artwork");
    assert_eq!(
        fs::read_to_string(root.join("scene.zerith")).unwrap(),
        BEFORE
    );
    assert_eq!(
        fs::read_to_string(root.join("game.json")).unwrap(),
        MANIFEST
    );
    assert!(!root.join("assets/next/second.wav").exists());
    assert!(status(root).unwrap().is_none());
}

fn interrupt(root: &Path, boundary: Boundary) {
    let process = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "asset_refactor::tests::exit_at_boundary",
            "--ignored",
            "--nocapture",
        ])
        .env_remove("ZERITH_REFACTOR_TEST_REQUEST")
        .env_remove("ZERITH_REFACTOR_TEST_SKIP")
        .env("ZERITH_REFACTOR_TEST_ROOT", root)
        .env("ZERITH_REFACTOR_TEST_BOUNDARY", format!("{boundary:?}"))
        .output()
        .unwrap();
    assert_eq!(
        process.status.code(),
        Some(77),
        "{}",
        String::from_utf8_lossy(&[process.stdout, process.stderr].concat())
    );
}

#[test]
#[ignore = "subprocess entry point for asset refactor process-exit tests"]
fn exit_at_boundary() {
    let request = match std::env::var_os("ZERITH_REFACTOR_TEST_REQUEST") {
        Some(path) => serde_json::from_slice(&fs::read(path).unwrap()).unwrap(),
        None => request(Path::new(
            &std::env::var_os("ZERITH_REFACTOR_TEST_ROOT").unwrap(),
        )),
    };
    let boundary = std::env::var("ZERITH_REFACTOR_TEST_BOUNDARY").unwrap();
    let skip = std::env::var("ZERITH_REFACTOR_TEST_SKIP")
        .map(|value| value.parse::<usize>().unwrap())
        .unwrap_or(0);
    let matches = std::cell::Cell::new(0);
    apply(&request, |point| {
        if format!("{point:?}") == boundary {
            if matches.get() == skip {
                std::process::exit(77);
            }
            matches.set(matches.get() + 1);
        }
    })
    .unwrap();
    panic!("test process did not reach {boundary}");
}

#[cfg(windows)]
#[test]
fn a_held_original_asset_handle_leaves_only_committed_finalization() {
    let project = fixture();
    let root = project.path();
    let held = Identity::from_path(&root.join("assets/first.wav")).unwrap();
    if let Err(error) = apply(&request(root), |_| {}) {
        assert!(error.contains("Asset move committed"), "{error}");
        assert!(status(root).unwrap().unwrap().committed);
    }
    assert_eq!(
        Identity::from_path(&root.join("assets/next/second.wav")).unwrap(),
        held
    );
    drop(held);
    recover(root, None).unwrap();
    assert_consistent(root, true);
}

#[test]
fn recovers_after_real_process_exit_at_each_mutation_boundary() {
    for boundary in [
        Boundary::Published,
        Boundary::TargetLinked,
        Boundary::PatchDisplaced,
        Boundary::PatchLinked,
        Boundary::SourceDisplaced,
        Boundary::Committed,
    ] {
        let project = fixture();
        let root = project.path();
        interrupt(root, boundary);
        let pending = status(root).unwrap().unwrap();
        let committed = boundary == Boundary::Committed;
        assert_eq!(pending.committed, committed, "{boundary:?}");
        assert_eq!(pending.source, "assets/first.wav");
        assert_eq!(pending.destination, "assets/next/second.wav");
        assert!(ensure_no_pending_asset_refactor(root).is_err());
        let stale = RefactorStatus {
            committed: !pending.committed,
            source: pending.source.clone(),
            destination: pending.destination.clone(),
        };
        assert!(recover(root, Some(&stale)).is_err());
        let recovered =
            recover(root, Some(&pending)).unwrap_or_else(|error| panic!("{boundary:?}: {error}"));
        assert_eq!(recovered, ["scene.zerith", "locale.json"]);
        assert_consistent(root, committed);
        recover(root, None).unwrap();
    }
}

#[test]
fn refuses_stale_text_new_input_and_case_ambiguous_destination() {
    let project = fixture();
    let root = project.path();
    fs::write(root.join("locale.json"), "external").unwrap();
    assert!(apply(&request(root), |_| {})
        .unwrap_err()
        .contains("text changed"));
    assert_eq!(fs::read(root.join("locale.json")).unwrap(), b"external");
    fs::write(root.join("locale.json"), LOCALE_BEFORE).unwrap();
    fs::write(root.join("new.zerith"), "").unwrap();
    assert!(apply(&request(root), |_| {})
        .unwrap_err()
        .contains("inventory changed"));
    fs::remove_file(root.join("new.zerith")).unwrap();
    let foreign = root.join("assets/next/Second.wav");
    fs::write(&foreign, ASSET).unwrap();
    assert!(apply(&request(root), |_| {})
        .unwrap_err()
        .contains("Ambiguous path spelling"));
    assert_eq!(fs::read(&foreign).unwrap(), ASSET);
    fs::remove_file(&foreign).unwrap();
    assert_consistent(root, false);
}

#[test]
fn same_content_foreign_destination_and_authoring_file_are_preserved() {
    let project = fixture();
    let root = project.path();
    interrupt(root, Boundary::SourceDisplaced);
    let target = root.join("assets/next/second.wav");
    fs::remove_file(&target).unwrap();
    fs::write(&target, ASSET).unwrap();
    let identity = Identity::from_path(&target).unwrap();
    assert!(recover(root, None).unwrap_err().contains("changed outside"));
    assert_eq!(identity, Identity::from_path(&target).unwrap());
    assert!(status(root).unwrap().is_some());
    assert!(!root.join("assets/first.wav").exists());
    assert_eq!(
        fs::read(root.join("locale.json")).unwrap(),
        LOCALE_AFTER.as_bytes()
    );
    drop(identity);
    fs::remove_file(&target).unwrap();

    let writer = root.join("scene.zerith");
    fs::remove_file(&writer).unwrap();
    fs::write(&writer, AFTER).unwrap();
    let identity = Identity::from_path(&writer).unwrap();
    assert!(recover(root, None).unwrap_err().contains("changed outside"));
    assert_eq!(identity, Identity::from_path(&writer).unwrap());
    assert_eq!(fs::read(&writer).unwrap(), AFTER.as_bytes());
    assert!(!root.join("assets/first.wav").exists());
}

#[test]
fn an_external_stale_patch_keeps_the_journal_and_original_asset() {
    let project = fixture();
    let root = project.path();
    let error = apply(&request(root), |point| {
        if point == Boundary::TargetLinked {
            fs::write(root.join("scene.zerith"), "external changes").unwrap();
        }
    })
    .unwrap_err();
    assert!(error.contains("recovery remains pending"), "{error}");
    assert!(status(root).unwrap().is_some());
    assert_eq!(
        fs::read(root.join("scene.zerith")).unwrap(),
        b"external changes"
    );
    assert_eq!(fs::read(root.join("assets/first.wav")).unwrap(), ASSET);
    assert_eq!(
        fs::read(root.join("locale.json")).unwrap(),
        LOCALE_BEFORE.as_bytes()
    );
}

#[test]
fn preserves_a_published_commit_marker_when_install_reports_an_error() {
    let project = fixture();
    let root = project.path();
    let marker = root.join(paths::PRIVATE).join(ACTIVE).join("committed");
    let error = apply(&request(root), |point| {
        if point == Boundary::SourceDisplaced {
            fs::File::create_new(&marker).unwrap().sync_all().unwrap();
        }
    })
    .unwrap_err();
    assert!(error.starts_with("Asset move committed"), "{error}");
    assert!(status(root).unwrap().unwrap().committed);
    recover(root, None).unwrap();
    assert_consistent(root, true);
}

#[test]
fn unknown_commit_status_does_not_change_project_files() {
    let project = fixture();
    let root = project.path();
    let marker = root.join(paths::PRIVATE).join(ACTIVE).join("committed");
    let error = apply(&request(root), |point| {
        if point == Boundary::SourceDisplaced {
            fs::create_dir(&marker).unwrap();
        }
    })
    .unwrap_err();
    assert!(
        error.contains("commit status could not be verified"),
        "{error}"
    );
    assert!(!root.join("assets/first.wav").exists());
    assert_eq!(
        fs::read(root.join("scene.zerith")).unwrap(),
        AFTER.as_bytes()
    );
    fs::remove_dir(marker).unwrap();
    recover(root, None).unwrap();
    assert_consistent(root, false);
}

#[test]
fn refuses_foreign_reserved_directories_and_preserves_their_payloads() {
    let project = fixture();
    let root = project.path();
    let stage = root.join(paths::PRIVATE).join("staging");
    fs::create_dir_all(&stage).unwrap();
    let payload = stage.join("asset");
    fs::write(&payload, "foreign").unwrap();
    assert!(apply(&request(root), |_| {})
        .unwrap_err()
        .contains("unrecognized ownership"));
    assert!(recover(root, None)
        .unwrap_err()
        .contains("unrecognized ownership"));
    assert_eq!(fs::read(&payload).unwrap(), b"foreign");
    assert!(!root.join(paths::PRIVATE).join("owner-v1").exists());

    let owned_project = fixture();
    let root = owned_project.path();
    drop(Workspace::open(root, true).unwrap().unwrap());
    let control = root.join(paths::PRIVATE);
    let stage = control.join("staging");
    fs::create_dir(&stage).unwrap();
    let payload = stage.join("asset");
    fs::write(&payload, "foreign").unwrap();
    fs::copy(control.join("owner-v1"), stage.join("owner")).unwrap();
    assert!(apply(&request(root), |_| {})
        .unwrap_err()
        .contains("unrecognized ownership"));
    assert!(recover(root, None)
        .unwrap_err()
        .contains("unrecognized ownership"));
    assert_eq!(fs::read(&payload).unwrap(), b"foreign");
    assert_eq!(fs::read(root.join("assets/first.wav")).unwrap(), ASSET);
}

#[test]
fn empty_control_directory_can_resume_initialization() {
    let project = fixture();
    let root = project.path();
    let control = root.join(paths::PRIVATE);
    fs::create_dir(&control).unwrap();
    assert!(status(root).unwrap().is_none());
    recover(root, None).unwrap();
    assert!(fs::read_dir(&control).unwrap().next().is_none());
    apply(&request(root), |_| {}).unwrap();
    assert_consistent(root, true);
}

#[test]
fn rejects_symlinked_components_and_never_touches_their_targets() {
    let project = fixture();
    let outside = tempfile::tempdir().unwrap();
    let root = project.path();
    let moved = root.join("assets").join("next");
    fs::remove_dir(&moved).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), &moved).unwrap();
    #[cfg(windows)]
    {
        let result = Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(&moved)
            .arg(outside.path())
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&[result.stdout, result.stderr].concat())
        );
    }
    assert!(apply(&request(root), |_| {})
        .unwrap_err()
        .contains("Symlinks"));
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
    assert_eq!(fs::read(root.join("assets/first.wav")).unwrap(), ASSET);
}
