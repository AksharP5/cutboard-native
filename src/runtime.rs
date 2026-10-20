use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::OnceLock,
};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum ExecutionOrigin {
    Checkout {
        root: String,
    },
    Release {
        root: String,
        #[serde(rename = "releaseId")]
        release_id: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: u32,
    release_id: String,
    engine_identity: crate::engine_identity::Identity,
}

#[derive(Debug)]
pub struct Runtime {
    root: PathBuf,
    bun: PathBuf,
    origin: ExecutionOrigin,
}

impl Runtime {
    pub fn root(&self) -> &Path {
        &self.root
    }
    pub fn bun(&self) -> &Path {
        &self.bun
    }
    pub fn origin(&self) -> &ExecutionOrigin {
        &self.origin
    }
}

pub fn locate() -> Result<&'static Runtime> {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    if let Some(runtime) = RUNTIME.get() {
        return Ok(runtime);
    }
    let executable =
        std::env::current_exe().context("Cannot locate the running native executable")?;
    let runtime = locate_at(
        &executable,
        Path::new(env!("CARGO_MANIFEST_DIR")),
        crate::engine_identity::required(),
    )?;
    let _ = RUNTIME.set(runtime);
    Ok(RUNTIME.get().expect("Runtime was initialized"))
}

fn locate_at(
    executable: &Path,
    checkout: &Path,
    identity: &crate::engine_identity::Identity,
) -> Result<Runtime> {
    let executable = executable
        .canonicalize()
        .context("Cannot resolve the native executable")?;
    ensure!(executable.is_file(), "Native executable is not a file");
    let release = executable
        .parent()
        .filter(|path| path.file_name().is_some_and(|name| name == "release"))
        .and_then(Path::parent)
        .filter(|path| path.file_name().is_some_and(|name| name == "target"))
        .and_then(Path::parent)
        .filter(|_| {
            executable
                .file_name()
                .is_some_and(|name| name == "cutboard-native")
        });
    if let Some(root) = release {
        let descriptor = root.join("cutboard-release.json");
        if descriptor.try_exists()? {
            let manifest: Manifest = serde_json::from_slice(&std::fs::read(&descriptor)?)
                .context("Invalid installed runtime descriptor")?;
            ensure!(
                manifest.version == 1,
                "Unsupported installed runtime version"
            );
            ensure!(
                manifest.release_id.len() == 64
                    && manifest
                        .release_id
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)),
                "Invalid installed release ID"
            );
            ensure!(
                root.file_name().and_then(|name| name.to_str())
                    == Some(manifest.release_id.as_str()),
                "Installed runtime directory does not match its release ID"
            );
            ensure!(
                &manifest.engine_identity == identity,
                "Installed runtime does not match the native executable's engine identity"
            );
            let bun = root.join("bin/bun");
            use std::os::unix::fs::PermissionsExt;
            let metadata = bun
                .symlink_metadata()
                .context("Installed runtime has no bundled Bun")?;
            ensure!(
                metadata.is_file() && metadata.permissions().mode() & 0o111 != 0,
                "Bundled Bun must be an executable regular file"
            );
            let bun = bun.canonicalize()?;
            ensure!(
                bun.starts_with(root),
                "Bundled Bun escapes the installed runtime"
            );
            let origin = ExecutionOrigin::Release {
                root: root
                    .to_str()
                    .context("Runtime path is not UTF-8")?
                    .to_owned(),
                release_id: manifest.release_id,
            };
            return Ok(Runtime {
                root: root.to_owned(),
                bun,
                origin,
            });
        }
    }
    if let Ok(root) = checkout.canonicalize()
        && let Ok(target) = root.join("target").canonicalize()
        && executable.starts_with(&target)
    {
        let origin = ExecutionOrigin::Checkout {
            root: root
                .to_str()
                .context("Checkout path is not UTF-8")?
                .to_owned(),
        };
        return Ok(Runtime {
            root,
            bun: "bun".into(),
            origin,
        });
    }
    bail!(
        "Cannot locate an installed runtime for {}. The native executable must remain inside its immutable release or the compiled checkout's target directory.",
        executable.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
        time::{SystemTime, UNIX_EPOCH},
    };

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "cutboard-runtime-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn release(&self) -> PathBuf {
            let root = self.0.join("a".repeat(64));
            fs::create_dir_all(root.join("target/release")).unwrap();
            fs::create_dir(root.join("bin")).unwrap();
            fs::write(
                root.join("target/release/cutboard-native"),
                b"native fixture",
            )
            .unwrap();
            fs::write(root.join("bin/bun"), b"bundled bun fixture").unwrap();
            fs::set_permissions(root.join("bin/bun"), fs::Permissions::from_mode(0o700)).unwrap();
            fs::write(root.join("cutboard-release.json"), json!({"version":1,"releaseId":"a".repeat(64),"engineIdentity":serde_json::from_str::<serde_json::Value>(crate::engine_identity::REQUIRED_JSON).unwrap()}).to_string()).unwrap();
            root
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn copied_release_locates_without_the_compiled_checkout() {
        let source = Fixture::new();
        let original = source.release();
        let copy = Fixture::new();
        let root = copy.0.join("a".repeat(64));
        for path in [
            "target/release/cutboard-native",
            "bin/bun",
            "cutboard-release.json",
        ] {
            fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
            fs::copy(original.join(path), root.join(path)).unwrap();
        }
        drop(source);
        let runtime = locate_at(
            &root.join("target/release/cutboard-native"),
            &copy.0.join("missing-checkout"),
            crate::engine_identity::required(),
        )
        .unwrap();
        assert_eq!(runtime.root(), root.canonicalize().unwrap());
        assert_eq!(runtime.bun(), root.join("bin/bun").canonicalize().unwrap());
        assert_eq!(
            serde_json::to_value(runtime.origin()).unwrap(),
            json!({"kind":"release","root":root.canonicalize().unwrap(),"releaseId":"a".repeat(64)})
        );
    }

    #[test]
    fn relocated_or_tampered_releases_cannot_fall_back_to_the_checkout() {
        let fixture = Fixture::new();
        let root = fixture.release();
        let executable = root.join("target/release/cutboard-native");
        let descriptor = root.join("cutboard-release.json");
        let original = fs::read(&descriptor).unwrap();
        let checkout = fixture.0.join("checkout");
        fs::create_dir_all(checkout.join("target")).unwrap();
        fs::remove_file(&descriptor).unwrap();
        assert!(locate_at(&executable, &checkout, crate::engine_identity::required()).is_err());
        fs::write(&descriptor, b"{").unwrap();
        assert!(locate_at(&executable, &checkout, crate::engine_identity::required()).is_err());
        for mutation in [
            json!({"version":2}),
            json!({"releaseId":"b".repeat(64)}),
            json!({"engineIdentity":{"protocol":1,"fingerprint":"0".repeat(64)}}),
        ] {
            let mut manifest: serde_json::Value = serde_json::from_slice(&original).unwrap();
            manifest
                .as_object_mut()
                .unwrap()
                .extend(mutation.as_object().unwrap().clone());
            fs::write(&descriptor, manifest.to_string()).unwrap();
            assert!(locate_at(&executable, &checkout, crate::engine_identity::required()).is_err());
        }
        fs::write(&descriptor, &original).unwrap();
        fs::remove_file(root.join("bin/bun")).unwrap();
        let external = fixture.0.join("external-bun");
        fs::write(&external, b"external").unwrap();
        symlink(&external, root.join("bin/bun")).unwrap();
        assert!(locate_at(&executable, &checkout, crate::engine_identity::required()).is_err());
    }

    #[test]
    fn development_is_limited_to_the_compiled_checkouts_canonical_target() {
        let fixture = Fixture::new();
        let checkout = fixture.0.join("checkout");
        let executable = checkout.join("target/debug/deps/cutboard_native-fixture");
        fs::create_dir_all(executable.parent().unwrap()).unwrap();
        fs::write(&executable, b"test").unwrap();
        let runtime =
            locate_at(&executable, &checkout, crate::engine_identity::required()).unwrap();
        assert_eq!(runtime.bun(), Path::new("bun"));
        assert_eq!(
            serde_json::to_value(runtime.origin()).unwrap(),
            json!({"kind":"checkout","root":checkout.canonicalize().unwrap()})
        );
        let moved = fixture.0.join("cutboard-native");
        fs::copy(executable, &moved).unwrap();
        assert!(locate_at(&moved, &checkout, crate::engine_identity::required()).is_err());
    }
}
