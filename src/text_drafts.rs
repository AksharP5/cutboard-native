use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

const MAX_BYTES: u64 = 64 * 1024 * 1024;
static TEMPORARY_ID: AtomicU64 = AtomicU64::new(0);

/// A local draft is recovery data, never an instruction to replay a mutation.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDraft {
    version: u8,
    pub id: String,
    pub document: PathBuf,
    pub session_id: String,
    pub element_id: String,
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub style: Map<String, Value>,
}

impl TextDraft {
    pub fn new(
        document: PathBuf,
        session_id: String,
        element_id: String,
        text: String,
        x: f64,
        y: f64,
        style: Map<String, Value>,
    ) -> Result<Self> {
        let draft = Self {
            version: 1,
            id: session_id.clone(),
            document,
            session_id,
            element_id,
            text,
            x,
            y,
            style,
        };
        draft.validate()?;
        Ok(draft)
    }

    fn validate(&self) -> Result<()> {
        ensure!(self.version == 1, "Unsupported text draft version");
        validate_id(&self.id)?;
        ensure!(
            self.id == self.session_id,
            "Text draft session identity changed"
        );
        ensure!(
            self.document.is_absolute(),
            "Text draft document must be an absolute path"
        );
        ensure!(
            !self.element_id.is_empty(),
            "Text draft has no source element"
        );
        ensure!(
            self.x.is_finite() && self.y.is_finite(),
            "Text draft position must be finite"
        );
        Ok(())
    }
}

pub struct TextDrafts {
    root: PathBuf,
}

impl TextDrafts {
    pub fn new() -> Result<Self> {
        let state = std::env::var_os("XDG_STATE_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .filter(|value| !value.is_empty())
                    .map(|home| PathBuf::from(home).join(".local/state"))
            })
            .context("Cannot find the local text draft state directory")?;
        ensure!(
            state.is_absolute(),
            "Text draft state directory must be absolute"
        );
        Ok(Self::at(state.join("cutboard-native/text-drafts")))
    }

    pub fn at(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn save(&self, draft: &TextDraft) -> Result<()> {
        draft.validate()?;
        let directory = self.directory()?;
        if let Some(existing) = self.read(&draft.id)? {
            ensure!(
                existing.document == draft.document && existing.element_id == draft.element_id,
                "Text draft ID belongs to a different document or element"
            );
        }
        let bytes = serde_json::to_vec(draft).context("Cannot serialize the local text draft")?;
        ensure!(bytes.len() as u64 <= MAX_BYTES, "Text draft exceeds 64 MiB");
        let temporary = self.root.join(format!(
            ".{}-{}-{}.tmp",
            draft.id,
            std::process::id(),
            TEMPORARY_ID.fetch_add(1, Ordering::Relaxed)
        ));
        let result = (|| -> Result<()> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(&temporary)
                .context("Cannot create the local text draft journal")?;
            file.write_all(&bytes)
                .context("Cannot write the local text draft journal")?;
            file.sync_all()
                .context("Cannot persist the local text draft journal")?;
            fs::rename(&temporary, self.path(&draft.id))
                .context("Cannot publish the local text draft journal")?;
            directory
                .sync_all()
                .context("Cannot persist the text draft directory")?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }

    pub fn list(&self, document: &Path) -> Result<Vec<TextDraft>> {
        ensure!(
            document.is_absolute(),
            "Text draft document must be an absolute path"
        );
        self.directory()?;
        let mut drafts = Vec::new();
        for entry in fs::read_dir(&self.root).context("Cannot list local text drafts")? {
            let path = entry?.path();
            if path.extension().is_none_or(|extension| extension != "json") {
                continue;
            }
            let id = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .context("Text draft filename is not valid UTF-8")?;
            if let Some(draft) = self.read(id)?
                && draft.document == document
            {
                drafts.push(draft);
            }
        }
        drafts.sort_by(|first, second| first.id.cmp(&second.id));
        Ok(drafts)
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        validate_id(id)?;
        ensure!(
            self.root.is_absolute(),
            "Text draft directory must be absolute"
        );
        // A failed save may leave a RAM-only draft without a journal directory.
        match fs::symlink_metadata(&self.root) {
            Ok(metadata) if metadata.is_file() => return Ok(()),
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                return Ok(());
            }
            _ => {}
        }
        let directory = self.directory()?;
        if self.read(id)?.is_none() {
            return Ok(());
        }
        match fs::remove_file(self.path(id)) {
            Ok(()) => directory
                .sync_all()
                .context("Cannot persist removal of the local text draft"),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error).context("Cannot remove the local text draft"),
        }
    }

    fn path(&self, id: &str) -> PathBuf {
        self.root.join(format!("{id}.json"))
    }

    fn directory(&self) -> Result<File> {
        ensure!(
            self.root.is_absolute(),
            "Text draft directory must be absolute"
        );
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.root)
            .context("Cannot create the local text draft directory")?;
        let directory = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(&self.root)
            .context("Cannot open the local text draft directory")?;
        let metadata = directory.metadata()?;
        ensure!(
            metadata.uid() == unsafe { libc::geteuid() } && metadata.mode() & 0o777 == 0o700,
            "Text draft directory must be owned by this user with mode 0700"
        );
        Ok(directory)
    }

    fn read(&self, id: &str) -> Result<Option<TextDraft>> {
        validate_id(id)?;
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.path(id))
        {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).context("Cannot read the local text draft journal"),
        };
        let metadata = file.metadata()?;
        ensure!(
            metadata.is_file()
                // Atomic replacement can unlink an inode after this reader opens it.
                && metadata.nlink() <= 1
                && metadata.uid() == unsafe { libc::geteuid() }
                && metadata.mode() & 0o777 == 0o600,
            "Text draft journal must be a regular file owned by this user with mode 0600"
        );
        ensure!(
            metadata.len() <= MAX_BYTES,
            "Text draft journal exceeds 64 MiB"
        );
        let mut bytes = Vec::new();
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
        ensure!(
            bytes.len() as u64 <= MAX_BYTES,
            "Text draft journal exceeds 64 MiB"
        );
        let draft: TextDraft = serde_json::from_slice(&bytes).with_context(|| {
            format!("Cannot parse local text draft {}", self.path(id).display())
        })?;
        draft.validate()?;
        ensure!(
            draft.id == id,
            "Text draft identity does not match its filename"
        );
        Ok(Some(draft))
    }
}

fn validate_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        bail!("Invalid text draft session ID");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        os::unix::fs::{PermissionsExt, symlink},
        time::{SystemTime, UNIX_EPOCH},
    };

    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "cutboard-text-drafts-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
            Self(root)
        }
        fn draft(&self, session: &str, document: &str) -> TextDraft {
            TextDraft::new(self.0.join(document), session.into(), "source-text".into(), "Unacknowledged 日本語 👩‍💻\nsecond line".into(), 12.5, -24., json!({"fontFamily":5,"fontSize":28,"textAlign":"center","angle":0.4,"futureTextProperty":{"retained":true}}).as_object().unwrap().clone()).unwrap()
        }
    }
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn private_journals_preserve_exact_drafts_across_restart_and_document_filtering() {
        let directory = TestDirectory::new();
        let store = TextDrafts::at(directory.0.join("state/text-drafts"));
        let mut first = directory.draft("first-session", "first.excalidraw");
        let second = directory.draft("second-session", "second.excalidraw");
        store.save(&first).unwrap();
        store.save(&second).unwrap();
        assert_eq!(fs::metadata(&store.root).unwrap().mode() & 0o777, 0o700);
        assert_eq!(
            fs::metadata(store.path(&first.id)).unwrap().mode() & 0o777,
            0o600
        );
        first.text.push_str("\nNewer local draft");
        store.save(&first).unwrap();
        let reopened = TextDrafts::at(store.root.clone());
        assert_eq!(reopened.list(&first.document).unwrap(), vec![first.clone()]);
        assert_eq!(
            reopened.list(&second.document).unwrap(),
            vec![second.clone()]
        );
        assert_eq!(fs::read_dir(&store.root).unwrap().count(), 2);
        reopened.remove(&first.id).unwrap();
        reopened.remove(&first.id).unwrap();
        assert!(reopened.list(&first.document).unwrap().is_empty());
        assert_eq!(reopened.list(&second.document).unwrap(), vec![second]);
    }

    #[test]
    fn invalid_or_conflicting_recovery_data_cannot_replace_a_draft_or_touch_external_files() {
        let directory = TestDirectory::new();
        let store = TextDrafts::at(directory.0.join("journals"));
        let draft = directory.draft("owned-session", "first.excalidraw");
        store.save(&draft).unwrap();
        let original = fs::read(store.path(&draft.id)).unwrap();
        let mut conflict = draft.clone();
        conflict.document = directory.0.join("different.excalidraw");
        assert!(store.save(&conflict).is_err());
        conflict = draft.clone();
        conflict.x = f64::NAN;
        assert!(store.save(&conflict).is_err());
        assert!(store.remove("../external").is_err());
        assert_eq!(fs::read(store.path(&draft.id)).unwrap(), original);
        let external = directory.0.join("external.json");
        fs::write(&external, b"private external bytes").unwrap();
        symlink(&external, store.path("symlink-session")).unwrap();
        assert!(
            store
                .save(&directory.draft("symlink-session", "first.excalidraw"))
                .is_err()
        );
        assert!(store.remove("symlink-session").is_err());
        assert_eq!(fs::read(&external).unwrap(), b"private external bytes");
        fs::remove_file(store.path("symlink-session")).unwrap();
        fs::write(store.path(&draft.id), b"{ malformed").unwrap();
        assert!(store.list(&draft.document).is_err());
        assert_eq!(fs::read(store.path(&draft.id)).unwrap(), b"{ malformed");
        fs::set_permissions(&store.root, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(store.list(&draft.document).is_err());
        assert_eq!(fs::metadata(&store.root).unwrap().mode() & 0o777, 0o755);
    }

    #[test]
    fn readers_observe_only_complete_atomic_draft_replacements() {
        let directory = TestDirectory::new();
        let root = directory.0.join("journals");
        let store = TextDrafts::at(root.clone());
        let draft = directory.draft("atomic-session", "first.excalidraw");
        store.save(&draft).unwrap();
        let document = draft.document.clone();
        let writer = std::thread::spawn(move || {
            let store = TextDrafts::at(root);
            let mut draft = draft;
            for length in 1..20 {
                draft.text = "日本語👩‍💻".repeat(length * 100);
                store.save(&draft).unwrap();
            }
        });
        for _ in 0..40 {
            let drafts = store.list(&document).unwrap();
            assert_eq!(drafts.len(), 1);
            assert_eq!(drafts[0].session_id, "atomic-session");
        }
        writer.join().unwrap();
        assert_eq!(
            store.list(&document).unwrap()[0].text,
            "日本語👩‍💻".repeat(1900)
        );
    }
}
