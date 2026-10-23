use super::*;
use crate::text_drafts::{TextDraft, TextDrafts};
use anyhow::{Context as _, Result};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

pub struct RecoveryState {
    store: Option<TextDrafts>,
    store_error: Option<String>,
    document_loaded: Option<PathBuf>,
    drafts: Vec<TextDraft>,
    pending_commit: HashMap<u64, TextDraft>,
    pending_copy: HashMap<u64, String>,
    unjournaled: HashSet<String>,
    serial: u64,
    snooze: bool,
}

impl Default for RecoveryState {
    fn default() -> Self {
        Self::new()
    }
}

impl RecoveryState {
    pub fn new() -> Self {
        let (store, store_error) = match TextDrafts::new() {
            Ok(store) => (Some(store), None),
            Err(error) => (None, Some(format!("{error:#}"))),
        };
        Self {
            store,
            store_error,
            document_loaded: None,
            drafts: Vec::new(),
            pending_commit: HashMap::new(),
            pending_copy: HashMap::new(),
            unjournaled: HashSet::new(),
            serial: 0,
            snooze: false,
        }
    }

    #[cfg(test)]
    pub fn at(root: PathBuf) -> Self {
        Self {
            store: Some(TextDrafts::at(root)),
            store_error: None,
            ..Self::new()
        }
    }

    fn next_context(&mut self) -> u64 {
        self.serial = self.serial.wrapping_add(1);
        self.serial
    }

    fn disconnected(&mut self) {
        self.pending_commit.clear();
        self.pending_copy.clear();
    }

    fn remember(&mut self, draft: TextDraft) -> Result<()> {
        if let Some(existing) = self.drafts.iter_mut().find(|entry| entry.id == draft.id) {
            *existing = draft.clone();
        } else {
            self.drafts.push(draft.clone());
        }
        self.snooze = false;
        let result = self
            .store
            .as_ref()
            .with_context(|| {
                self.store_error
                    .clone()
                    .unwrap_or_else(|| "Text draft journal is unavailable".into())
            })
            .and_then(|store| store.save(&draft));
        if result.is_ok() {
            self.unjournaled.remove(&draft.id);
        } else {
            self.unjournaled.insert(draft.id);
        }
        result
    }

    fn forget(&mut self, id: &str) -> Result<()> {
        if let Some(store) = &self.store {
            store.remove(id)?;
        }
        self.drafts.retain(|draft| draft.id != id);
        self.pending_copy.retain(|_, draft_id| draft_id != id);
        self.unjournaled.remove(id);
        Ok(())
    }

    fn resolved(&mut self, id: &str) -> Result<()> {
        let result = self.forget(id);
        // The canonical scene already contains the text even if journal cleanup fails.
        if result.is_err() {
            self.drafts.retain(|draft| draft.id != id);
            self.pending_copy.retain(|_, draft_id| draft_id != id);
            self.unjournaled.remove(id);
        }
        result
    }

    fn available(&self, document: &Path) -> Option<&TextDraft> {
        self.drafts.iter().find(|draft| {
            draft.document == document
                && !self
                    .pending_commit
                    .values()
                    .any(|pending| pending.id == draft.id)
                && !self
                    .pending_copy
                    .values()
                    .any(|pending| pending == &draft.id)
        })
    }
}

fn copy_id(draft: &TextDraft) -> String {
    format!("cutboard-recovered-{}", draft.id)
}

fn text_matches(element: &Value, text: &str) -> bool {
    element["type"] == "text"
        && element["isDeleted"] != true
        && element["originalText"]
            .as_str()
            .or_else(|| element["text"].as_str())
            == Some(text)
}

fn durable(snapshot: &ipc::Snapshot, draft: &TextDraft) -> bool {
    if snapshot.persistence_error.is_some()
        || snapshot.file_path.as_deref() != draft.document.to_str()
    {
        return false;
    }
    let Some(elements) = snapshot.document["elements"].as_array() else {
        return false;
    };
    elements.iter().any(|element| {
        (element["id"] == copy_id(draft)
            || element["id"] == draft.element_id
                && snapshot.ui["textSessionId"].as_str() != Some(draft.session_id.as_str()))
            && text_matches(element, &draft.text)
    })
}

fn active_draft(editor: &Editor, cx: &App) -> Result<Option<TextDraft>> {
    let Some(Dialog::Text {
        input,
        id,
        session_id,
        x,
        y,
        ..
    }) = &editor.dialog
    else {
        return Ok(None);
    };
    let text = input.read(cx).content.to_string();
    if text.trim().is_empty() {
        return Ok(None);
    }
    let snapshot = editor
        .snapshot
        .as_ref()
        .context("Cannot identify the interrupted text document")?;
    let document = PathBuf::from(
        snapshot
            .file_path
            .as_ref()
            .context("Cannot recover text without a local document path")?,
    );
    let element = snapshot.document["elements"]
        .as_array()
        .and_then(|elements| elements.iter().find(|element| element["id"] == *id));
    let mut style = element
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    for key in [
        "id",
        "type",
        "x",
        "y",
        "text",
        "originalText",
        "containerId",
        "boundElements",
        "groupIds",
        "frameId",
        "index",
        "seed",
        "version",
        "versionNonce",
        "updated",
        "isDeleted",
    ] {
        style.remove(key);
    }
    let geometry = &snapshot.ui["editingTextGeometry"];
    if let Some(angle) = geometry["angle"].as_f64() {
        style.insert("angle".into(), json!(angle));
    }
    Ok(Some(TextDraft::new(
        document,
        session_id.clone(),
        id.clone(),
        text,
        geometry["x"].as_f64().unwrap_or(*x),
        geometry["y"].as_f64().unwrap_or(*y),
        style,
    )?))
}

impl Editor {
    pub fn preserve_ended_text(&mut self, incoming: &ipc::Snapshot, cx: &App) {
        let draft = match active_draft(self, cx) {
            Ok(Some(draft)) => draft,
            Ok(None) => return,
            Err(error) => {
                self.error = Some(format!("Cannot preserve interrupted text: {error:#}"));
                return;
            }
        };
        if durable(incoming, &draft) {
            return;
        }
        if let Err(error) = self.text_recovery.remember(draft) {
            self.error = Some(format!(
                "Recovered text is available only in this window because its journal could not be saved: {error:#}"
            ));
        }
    }

    pub fn track_text_commit(&mut self, cx: &App) -> Option<u64> {
        let draft = match active_draft(self, cx) {
            Ok(Some(draft)) => draft,
            Ok(None) => return None,
            Err(error) => {
                self.error = Some(format!("Cannot preserve text before saving: {error:#}"));
                return None;
            }
        };
        let context = self.text_recovery.next_context();
        self.text_recovery
            .pending_commit
            .insert(context, draft.clone());
        if let Err(error) = self.text_recovery.remember(draft) {
            self.error = Some(format!(
                "Recovered text is available only in this window because its journal could not be saved: {error:#}"
            ));
        }
        Some(context)
    }

    pub fn text_recovery_result(&mut self, method: &str, value: &Value, context: Option<u64>) {
        let Some(context) = context else {
            return;
        };
        let id = match method {
            "finish_text_edit" if value["canceled"] != true => self
                .text_recovery
                .pending_commit
                .remove(&context)
                .map(|draft| draft.id),
            "create_elements" => self.text_recovery.pending_copy.remove(&context),
            _ => None,
        };
        if value["persistenceError"].is_string() {
            return;
        }
        if id.as_ref().is_some_and(|id| matches!(&self.dialog, Some(Dialog::RecoveredText { draft_id, .. }) if draft_id == id)) {
            return;
        }
        if let Some(id) = id
            && let Err(error) = self.text_recovery.resolved(&id)
        {
            self.error = Some(format!(
                "Text was saved but its recovery journal could not be removed: {error:#}"
            ));
        }
    }

    pub fn text_recovery_error(&mut self, method: &str, context: Option<u64>, cx: &App) {
        if let Some(context) = context {
            if matches!(method, "update_text" | "finish_text_edit")
                && let Some(draft) = self.text_recovery.pending_commit.remove(&context)
                && !self
                    .snapshot
                    .as_ref()
                    .is_some_and(|snapshot| durable(snapshot, &draft))
                && let Err(error) = self.text_recovery.remember(draft)
            {
                self.error = Some(format!("Could not journal interrupted text: {error:#}"));
            }
            if method == "create_elements" {
                self.text_recovery.pending_copy.remove(&context);
            }
        }
        if matches!(method, "" | "connection" | "subscribe") {
            self.text_recovery.disconnected();
        }
        if matches!(
            method,
            "" | "connection" | "subscribe" | "update_text" | "finish_text_edit"
        ) {
            match active_draft(self, cx) {
                Ok(Some(draft)) => {
                    let acknowledged = self
                        .snapshot
                        .as_ref()
                        .and_then(|snapshot| snapshot.document["elements"].as_array())
                        .is_some_and(|elements| {
                            elements.iter().any(|element| {
                                element["id"] == draft.element_id
                                    && text_matches(element, &draft.text)
                            })
                        });
                    if !acknowledged && let Err(error) = self.text_recovery.remember(draft) {
                        self.error = Some(format!("Could not journal interrupted text: {error:#}"));
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    self.error = Some(format!("Cannot preserve interrupted text: {error:#}"))
                }
            }
        }
    }

    pub fn sync_text_recovery(&mut self, snapshot: &ipc::Snapshot) {
        let Some(path) = &snapshot.file_path else {
            return;
        };
        let document = PathBuf::from(path);
        if self.text_recovery.document_loaded.as_ref() != Some(&document) {
            self.text_recovery.document_loaded = Some(document.clone());
            let result = self
                .text_recovery
                .store
                .as_ref()
                .with_context(|| {
                    self.text_recovery
                        .store_error
                        .clone()
                        .unwrap_or_else(|| "Text draft journal is unavailable".into())
                })
                .and_then(|store| store.list(&document));
            match result {
                Ok(drafts) => {
                    for draft in drafts {
                        if !self
                            .text_recovery
                            .drafts
                            .iter()
                            .any(|existing| existing.id == draft.id)
                        {
                            self.text_recovery.drafts.push(draft);
                        }
                    }
                }
                Err(error) => self.error = Some(format!("Cannot load text recovery: {error:#}")),
            }
        }
        let matched = self
            .text_recovery
            .drafts
            .iter()
            .filter(|draft| durable(snapshot, draft)
                && !matches!(&self.dialog, Some(Dialog::RecoveredText { draft_id, .. }) if draft_id == &draft.id))
            .map(|draft| draft.id.clone())
            .collect::<Vec<_>>();
        for id in matched {
            if let Err(error) = self.text_recovery.resolved(&id) {
                self.error = Some(format!("Cannot remove resolved text recovery: {error:#}"));
            }
        }
    }

    pub fn keep_recovered_text(&mut self, draft_id: &str, text: &str) {
        let Some(mut draft) = self
            .text_recovery
            .drafts
            .iter()
            .find(|draft| draft.id == draft_id)
            .cloned()
        else {
            self.error = Some("This recovered text is no longer available".into());
            return;
        };
        if text.trim().is_empty() {
            self.error = Some("Recovered text is empty. Use Discard to remove the draft".into());
            return;
        }
        draft.text = text.to_owned();
        if let Err(error) = self.text_recovery.remember(draft.clone()) {
            self.error = Some(format!(
                "Recovery text remains in this window but could not be journaled: {error:#}"
            ));
        }
        if self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.file_path.as_deref())
            != draft.document.to_str()
        {
            self.error = Some("This text belongs to a different drawing".into());
            return;
        }
        if self
            .text_recovery
            .pending_copy
            .values()
            .any(|pending| pending == draft_id)
        {
            return;
        }
        if self
            .snapshot
            .as_ref()
            .is_some_and(|snapshot| durable(snapshot, &draft))
        {
            if let Err(error) = self.text_recovery.resolved(draft_id) {
                self.error = Some(format!("Cannot remove saved text recovery: {error:#}"));
            }
            return;
        }
        let id = copy_id(&draft);
        let existing_matches = self
            .elements()
            .find(|element| element["id"] == id)
            .map(|element| text_matches(element, text));
        if let Some(matches) = existing_matches {
            if matches {
                if let Err(error) = self.text_recovery.resolved(draft_id) {
                    self.error = Some(format!("Cannot remove saved text recovery: {error:#}"));
                }
            } else {
                self.error = Some(
                    "An earlier recovered copy already exists. Review it before retrying".into(),
                );
            }
            return;
        }
        let mut element = draft.style.clone();
        element.extend([
            ("id".into(), json!(id)),
            ("type".into(), json!("text")),
            ("text".into(), json!(text)),
            ("originalText".into(), json!(text)),
            ("x".into(), json!(draft.x)),
            ("y".into(), json!(draft.y)),
            ("isDeleted".into(), json!(false)),
            ("containerId".into(), Value::Null),
            ("frameId".into(), Value::Null),
            ("groupIds".into(), json!([])),
            ("boundElements".into(), Value::Null),
        ]);
        let context = self.text_recovery.next_context();
        self.text_recovery
            .pending_copy
            .insert(context, draft_id.to_owned());
        self.client
            .send_with_context("create_elements", json!({"elements":[element]}), context);
    }

    pub fn dismiss_text_recovery(&mut self, cx: &App) {
        if let Some(Dialog::RecoveredText { input, draft_id }) = &self.dialog {
            let text = input.read(cx).content.to_string();
            if let Some(mut draft) = self
                .text_recovery
                .drafts
                .iter()
                .find(|draft| &draft.id == draft_id)
                .cloned()
            {
                draft.text = text;
                if let Err(error) = self.text_recovery.remember(draft) {
                    self.error = Some(format!("Could not journal edited recovery text: {error:#}"));
                }
            }
            self.dialog = None;
        }
        self.text_recovery.snooze = true;
    }

    pub fn text_recovery_can_close(&mut self) -> bool {
        let blocked = self.text_recovery.drafts.iter().any(|draft| {
            self.text_recovery.unjournaled.contains(&draft.id)
                && !self
                    .snapshot
                    .as_ref()
                    .is_some_and(|snapshot| durable(snapshot, draft))
        });
        if blocked {
            self.error = Some("Recovered text could not be saved on disk. Keep or discard it before closing this window".into());
        }
        !blocked
    }

    pub fn recover_text_panel(&mut self, window: &mut Window, cx: &mut Context<Self>) -> gpui::Div {
        let document = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.file_path.as_ref())
            .map(PathBuf::from);
        let next = document
            .as_ref()
            .and_then(|document| self.text_recovery.available(document))
            .cloned();
        if self.dialog.is_none()
            && !self.pending_text
            && self.pending_text_edit.is_none()
            && !self.drawing
            && !self.text_recovery.snooze
            && let Some(draft) = &next
        {
            let input = cx.new(|cx| {
                let mut input = TextInput::new(&draft.text, cx);
                input.accessibility_label = "Recovered text".into();
                input
            });
            let submitted_id = draft.id.clone();
            cx.subscribe(&input,move|editor,_,_:&text_input::TextInputEvent,cx| {
                if matches!(&editor.dialog,Some(Dialog::RecoveredText{draft_id,..})if draft_id==&submitted_id) {
                    editor.pending_submit=Some(Submit::Dialog);cx.notify();
                }
            }).detach();
            self.dialog = Some(Dialog::RecoveredText {
                input: input.clone(),
                draft_id: draft.id.clone(),
            });
            input.focus_handle(cx).focus(window, cx);
            self.focus_text = true;
        }
        let p = self.palette();
        if let Some(Dialog::RecoveredText { input, draft_id }) = &self.dialog {
            let discard_id = draft_id.clone();
            let viewport = window.viewport_size();
            return div()
                .absolute()
                .inset_0()
                .occlude()
                .flex()
                .items_center()
                .justify_center()
                .child(
                    div()
                        .debug_selector(|| "text-recovery-dialog".into())
                        .w(px(560.))
                        .max_w((viewport.width - px(32.)).max(px(1.)))
                        .max_h((viewport.height - px(32.)).max(px(1.)))
                        .min_h_0()
                        .p_4()
                        .bg(rgb(p.panel))
                        .border_1()
                        .border_color(rgb(p.border))
                        .rounded_lg()
                        .flex()
                        .flex_col()
                        .gap_3()
                        .child(
                            div()
                                .flex_shrink_0()
                                .child(self.locale.label("Recover text")),
                        )
                        .when(viewport.height >= px(360.), |panel| {
                            panel.child(
                                div()
                                    .flex_shrink_0()
                                    .child("This text could not be confirmed in the drawing."),
                            )
                        })
                        .child(
                            div()
                                .id("text-recovery-input-scroll")
                                .debug_selector(|| "text-recovery-input-scroll".into())
                                .h((viewport.height - px(220.)).max(px(24.)).min(px(300.)))
                                .min_h_0()
                                .flex_1()
                                .overflow_y_scroll()
                                .border_1()
                                .border_color(rgb(p.border))
                                .child(input.clone()),
                        )
                        .child(
                            div()
                                .flex_shrink_0()
                                .flex()
                                .flex_wrap()
                                .justify_end()
                                .gap_2()
                                .child(
                                    self.button("text-recovery-later", "Later", false)
                                        .debug_selector(|| "text-recovery-later".into())
                                        .on_click(cx.listener(|editor, _, window, cx| {
                                            editor.dismiss_text_recovery(cx);
                                            editor.focus.focus(window, cx);
                                            cx.notify();
                                        })),
                                )
                                .child(
                                    self.button("text-recovery-discard", "Discard", false)
                                        .debug_selector(|| "text-recovery-discard".into())
                                        .on_click(cx.listener(move |editor, _, window, cx| {
                                            match editor.text_recovery.forget(&discard_id) {
                                                Ok(()) => {
                                                    editor.dialog = None;
                                                    editor.focus.focus(window, cx);
                                                }
                                                Err(error) => {
                                                    editor.error = Some(format!(
                                                        "Cannot discard text recovery: {error:#}"
                                                    ))
                                                }
                                            }
                                            cx.notify();
                                        })),
                                )
                                .child(
                                    self.button("text-recovery-keep", "Keep as new text", true)
                                        .debug_selector(|| "text-recovery-keep".into())
                                        .on_click(cx.listener(|editor, _, window, cx| {
                                            editor.commit(window, cx)
                                        })),
                                ),
                        ),
                );
        }
        if next.is_some() {
            return div()
                .absolute()
                .occlude()
                .bottom(px(64.))
                .left(px(240.))
                .bg(rgb(p.panel))
                .border_1()
                .border_color(rgb(p.border))
                .rounded_md()
                .child(
                    self.button("text-recovery-open", "Recover text", true)
                        .debug_selector(|| "text-recovery-open".into())
                        .on_click(cx.listener(|editor, _, _, cx| {
                            editor.text_recovery.snooze = false;
                            cx.notify();
                        })),
                );
        }
        div()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{DirBuilderExt, PermissionsExt, symlink},
        time::{SystemTime, UNIX_EPOCH},
    };

    fn draft() -> TextDraft {
        TextDraft::new(
            PathBuf::from("/tmp/recovery-policy.excalidraw"),
            "session-fixture".into(),
            "original".into(),
            "Local draft".into(),
            20.,
            40.,
            serde_json::Map::new(),
        )
        .unwrap()
    }

    #[test]
    fn acknowledgement_requires_exact_live_text_in_the_same_document_after_its_session() {
        let draft = draft();
        let mut snapshot = ipc::Snapshot {
            engine_pid: 1,
            revision: 2,
            document: json!({"elements":[{"id":"original","type":"text","originalText":"Local draft","isDeleted":false}]}).into(),
            ui: json!({"textSessionId":"session-fixture"}).into(),
            layers: vec![],
            file_path: Some(draft.document.to_string_lossy().into_owned()),
            dirty: true,
            persistence_error: None,
            recovery: None,
            can_undo: true,
            can_redo: false,
        };
        assert!(!durable(&snapshot, &draft));
        snapshot.ui = json!({}).into();
        assert!(durable(&snapshot, &draft));
        std::sync::Arc::make_mut(&mut snapshot.document)["elements"][0]["originalText"] =
            json!("Agent text");
        assert!(!durable(&snapshot, &draft));
        std::sync::Arc::make_mut(&mut snapshot.document)["elements"][0]["originalText"] =
            json!("Local draft");
        std::sync::Arc::make_mut(&mut snapshot.document)["elements"][0]["id"] =
            json!(copy_id(&draft));
        assert!(durable(&snapshot, &draft));
        std::sync::Arc::make_mut(&mut snapshot.document)["elements"][0]["isDeleted"] = json!(true);
        assert!(!durable(&snapshot, &draft));
        std::sync::Arc::make_mut(&mut snapshot.document)["elements"][0]["isDeleted"] = json!(false);
        snapshot.persistence_error = Some("Recovery write failed".into());
        assert!(!durable(&snapshot, &draft));
        snapshot.persistence_error = None;
        snapshot.file_path = Some("/tmp/different.excalidraw".into());
        assert!(!durable(&snapshot, &draft));
    }

    #[test]
    fn failed_journaling_retains_memory_and_pending_operations_do_not_offer_automatic_replay() {
        let root = std::env::temp_dir().join(format!(
            "cutboard-recovery-policy-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let blocked = root.join("not-a-directory");
        fs::write(&blocked, b"existing file").unwrap();
        let mut state = RecoveryState::at(blocked.clone());
        let draft = draft();
        assert!(state.remember(draft.clone()).is_err());
        assert_eq!(state.available(&draft.document), Some(&draft));
        let context = state.next_context();
        state.pending_commit.insert(context, draft.clone());
        assert!(state.available(&draft.document).is_none());
        state.pending_commit.remove(&context);
        state.pending_copy.insert(context, draft.id.clone());
        assert!(state.available(&draft.document).is_none());
        state.pending_copy.remove(&context);
        assert_eq!(state.available(&draft.document), Some(&draft));
        state.pending_commit.insert(context, draft.clone());
        state.pending_copy.insert(context, draft.id.clone());
        state.disconnected();
        assert_eq!(state.available(&draft.document), Some(&draft));
        state.forget(&draft.id).unwrap();
        assert!(state.available(&draft.document).is_none());
        assert!(!state.unjournaled.contains(&draft.id));
        assert_eq!(fs::read(blocked).unwrap(), b"existing file");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn discard_preserves_memory_when_an_older_journal_cannot_be_removed() {
        let root = std::env::temp_dir().join(format!(
            "cutboard-recovery-discard-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let mut state = RecoveryState::at(root.clone());
        let original = draft();
        state.remember(original.clone()).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
        let mut edited = original.clone();
        edited.text = "Newer RAM-only edit".into();
        assert!(state.remember(edited.clone()).is_err());
        assert!(state.forget(&edited.id).is_err());
        assert_eq!(state.available(&edited.document), Some(&edited));
        assert!(state.unjournaled.contains(&edited.id));
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(
            TextDrafts::at(root.clone())
                .list(&original.document)
                .unwrap(),
            vec![original.clone()]
        );
        let alias = root.with_extension("symlink");
        symlink(&root, &alias).unwrap();
        assert!(TextDrafts::at(alias.clone()).remove(&edited.id).is_err());
        assert_eq!(
            TextDrafts::at(root.clone())
                .list(&original.document)
                .unwrap(),
            vec![original]
        );
        state.forget(&edited.id).unwrap();
        assert!(state.available(&edited.document).is_none());
        assert!(
            TextDrafts::at(root.clone())
                .list(&edited.document)
                .unwrap()
                .is_empty()
        );
        fs::remove_file(alias).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
