use super::*;
use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;
use std::collections::HashMap;

pub(super) const MAX_TEXT_BYTES: usize = 64 * 1024;

pub(super) fn cycle_focus(
    handles: &[FocusHandle],
    reverse: bool,
    window: &mut Window,
    cx: &mut App,
) {
    let current = handles.iter().position(|handle| handle.is_focused(window));
    let next = match (current, reverse) {
        (Some(index), true) => (index + handles.len() - 1) % handles.len(),
        (Some(index), false) => (index + 1) % handles.len(),
        (None, true) => handles.len() - 1,
        (None, false) => 0,
    };
    handles[next].focus(window, cx);
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    Alert,
    Confirm,
    Prompt,
    BeforeUnload,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Record {
    pub id: String,
    pub popup_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub message: String,
    pub default_text: Option<String>,
}

pub(super) fn parse_records(value: Value) -> Result<Vec<Record>> {
    let records: Vec<Record> = serde_json::from_value(value)?;
    ensure!(records.len() <= 8, "Browser sent more than eight dialogs");
    for (index, record) in records.iter().enumerate() {
        ensure!(
            record.id.len() == 36
                && record.id.bytes().enumerate().all(|(index, byte)| {
                    if matches!(index, 8 | 13 | 18 | 23) {
                        byte == b'-'
                    } else {
                        byte.is_ascii_hexdigit()
                    }
                }),
            "Invalid browser dialog ID"
        );
        ensure!(
            record
                .popup_id
                .as_deref()
                .is_none_or(crate::browser_popups::valid_id),
            "Invalid browser dialog page ID"
        );
        ensure!(
            (record.kind == Kind::Prompt) == record.default_text.is_some(),
            "Invalid browser dialog default text"
        );
        ensure!(
            !records[..index]
                .iter()
                .any(|previous| previous.id == record.id),
            "Duplicate browser dialog ID"
        );
        ensure!(
            record.message.len() <= 16 * 1024
                && record
                    .default_text
                    .as_ref()
                    .is_none_or(|text| text.len() <= MAX_TEXT_BYTES),
            "Browser dialog text exceeds its byte limit"
        );
    }
    Ok(records)
}

impl Kind {
    pub fn title(self) -> &'static str {
        match self {
            Self::Alert => "Page alert",
            Self::Confirm => "Page confirmation",
            Self::Prompt => "Page prompt",
            Self::BeforeUnload => "Leave this page?",
        }
    }
    pub fn cancel_accepts(self) -> bool {
        self == Self::Alert
    }
}

pub(super) struct Open {
    pub epoch: u64,
    pub record: Record,
    pub input: Option<gpui::Entity<TextInput>>,
    pub focus: FocusHandle,
    discard_draft: bool,
}

#[derive(Clone)]
pub(super) struct Decision {
    pub epoch: u64,
    pub id: String,
    pub accept: bool,
    pub text: Option<String>,
}

struct Draft {
    epoch: u64,
    id: String,
    text: String,
}
pub(super) enum Request {
    List,
    Respond(Decision),
}
#[derive(Default)]
pub(super) struct State {
    records: Vec<Record>,
    requests: HashMap<u64, Request>,
    draft: Option<Draft>,
}

impl State {
    pub fn replace(&mut self, records: Vec<Record>) {
        self.records = records;
    }
    pub fn clear(&mut self) {
        self.records.clear();
        self.requests.clear();
    }
    pub fn track(&mut self, id: u64, request: Request) {
        self.requests.insert(id, request);
    }
    pub fn complete(&mut self, id: u64) -> Option<Request> {
        self.requests.remove(&id)
    }
    fn pending(&self, id: &str) -> bool {
        self.requests
            .values()
            .any(|request| matches!(request, Request::Respond(decision) if decision.id == id))
    }
    fn contains(&self, id: &str) -> bool {
        self.records.iter().any(|record| record.id == id)
    }
    fn remove(&mut self, id: &str) {
        self.records.retain(|record| record.id != id);
    }
}

impl Editor {
    pub(super) fn browser_modal_idle(&self) -> bool {
        !(self.dialog.is_some()
            || self.font_picker.is_open()
            || self.browser_dialogs.draft.is_some()
            || self.drawing
            || self.pan.is_some()
            || self.pinch.is_some()
            || self.pending_text
            || self.pending_text_edit.is_some()
            || self
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["chartDialog"].is_object())
            || !self.browser.as_ref().is_some_and(|browser| browser.ready))
    }

    pub(super) fn sync_browser_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let ended = matches!(&self.dialog, Some(Dialog::Browser(open)) if open.epoch != self.browser_epoch || !self.browser_dialogs.contains(&open.record.id));
        if ended && let Some(Dialog::Browser(open)) = self.dialog.take() {
            if !open.discard_draft
                && let Some(input) = &open.input
            {
                let text = input.read(cx).content.to_string();
                if text != open.record.default_text.as_deref().unwrap_or("") {
                    debug_assert!(text.len() <= MAX_TEXT_BYTES);
                    self.browser_dialogs.draft = Some(Draft {
                        epoch: open.epoch,
                        id: open.record.id,
                        text,
                    });
                }
            }
            self.focus.focus(window, cx);
        }
        if !self.browser_modal_idle() {
            return;
        }
        let Some(record) = self.browser_dialogs.records.first().cloned() else {
            return;
        };
        let epoch = self.browser_epoch;
        let input = (record.kind == Kind::Prompt).then(|| {
            cx.new(|cx| {
                let default_text = record.default_text.as_deref().unwrap_or("");
                let mut input = TextInput::new(default_text, cx);
                input.content = default_text.to_owned().into();
                input.single_line = true;
                input.browser_prompt = true;
                input.browser_prompt_error = input.content.contains('\0');
                input.accessibility_label = "Browser prompt response".into();
                input.initial_selection = Some(text_input::InitialSelection::All);
                input
            })
        });
        if let Some(input) = &input {
            let id = record.id.clone();
            cx.subscribe(
                input,
                move |editor, _, _: &text_input::TextInputEvent, cx| {
                    if let Some(decision) = editor.browser_dialog_decision(epoch, &id, true, cx) {
                        editor.pending_submit = Some(Submit::Browser(decision));
                        cx.notify();
                    }
                },
            )
            .detach();
        }
        let focus = cx.focus_handle();
        if let Some(input) = &input {
            input.focus_handle(cx).focus(window, cx);
        } else {
            focus.focus(window, cx);
        }
        self.menu = false;
        self.more_tools = false;
        self.context_menu = None;
        self.dialog = Some(Dialog::Browser(Open {
            epoch,
            record,
            input,
            focus,
            discard_draft: false,
        }));
    }

    pub(super) fn browser_dialog_decision(
        &self,
        epoch: u64,
        id: &str,
        accept: bool,
        cx: &App,
    ) -> Option<Decision> {
        let Some(Dialog::Browser(open)) = &self.dialog else {
            return None;
        };
        if open.epoch != epoch || open.record.id != id {
            return None;
        }
        Some(Decision {
            epoch,
            id: id.to_owned(),
            accept,
            text: (accept && open.record.kind == Kind::Prompt).then(|| {
                open.input
                    .as_ref()
                    .expect("Prompt has an input")
                    .read(cx)
                    .content
                    .to_string()
            }),
        })
    }

    pub(super) fn respond_browser_dialog(
        &mut self,
        decision: Decision,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if decision.epoch != self.browser_epoch
            || !self.browser_dialogs.contains(&decision.id)
            || self.browser_dialogs.pending(&decision.id)
        {
            return;
        }
        let result = (|| -> Result<u64> {
            ensure!(
                decision
                    .text
                    .as_ref()
                    .is_none_or(|text| text.len() <= MAX_TEXT_BYTES && !text.contains('\0')),
                "Browser prompt responses must be at most 64 KiB without NUL"
            );
            let browser = self
                .browser
                .as_ref()
                .filter(|browser| browser.ready)
                .context("The embedded browser is unavailable")?;
            let mut params = json!({"dialogId":decision.id,"accept":decision.accept});
            if let Some(text) = &decision.text {
                params["text"] = json!(text);
            }
            browser.client.send("dialog_respond", params)
        })();
        match result {
            Ok(id) => {
                if !decision.accept
                    && let Some(Dialog::Browser(open)) = &mut self.dialog
                {
                    open.discard_draft = true;
                }
                self.browser_dialogs.track(id, Request::Respond(decision));
                self.focus.focus(window, cx);
            }
            Err(error) => self.error = Some(format!("Could not answer browser dialog: {error:#}")),
        }
        cx.notify();
    }

    pub(super) fn browser_dialog_result(
        &mut self,
        request: Request,
        result: std::result::Result<Value, Value>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        match request {
            Request::List => match result {
                Ok(value) => self
                    .browser_dialogs
                    .replace(parse_records(value["dialogs"].clone())?),
                Err(error) => return Err(anyhow::anyhow!("{error}")),
            },
            Request::Respond(decision) => match result {
                Ok(value) => {
                    ensure!(
                        value["responded"] == true && value["dialogId"] == decision.id,
                        "Invalid browser dialog acknowledgement"
                    );
                    self.browser_dialogs.remove(&decision.id);
                    if matches!(&self.dialog, Some(Dialog::Browser(open)) if open.epoch == decision.epoch && open.record.id == decision.id)
                    {
                        self.dialog = None;
                        self.focus.focus(window, cx);
                    }
                    if self.browser_dialogs.draft.as_ref().is_some_and(|draft| {
                        draft.epoch == decision.epoch && draft.id == decision.id
                    }) {
                        self.browser_dialogs.draft = None;
                    }
                }
                Err(error) => {
                    if error["code"] == "NOT_FOUND" {
                        self.browser_dialogs.remove(&decision.id);
                    } else {
                        return Err(anyhow::anyhow!("{error}"));
                    }
                }
            },
        }
        Ok(())
    }

    pub(super) fn browser_dialog_panel(
        &self,
        open: &Open,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let p = self.palette();
        let epoch = open.epoch;
        let id = open.record.id.clone();
        let cancel_accepts = open.record.kind.cancel_accepts();
        let pending = self.browser_dialogs.pending(&id);
        let mut body = div()
            .id("browser-dialog-content")
            .min_h_0()
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_3()
            .child(open.record.message.clone());
        if pending {
            body = body.child("Waiting for the browser");
        } else if let Some(input) = &open.input {
            body = body.child(
                div()
                    .debug_selector(|| "browser-prompt-input".into())
                    .border_1()
                    .border_color(rgb(p.border))
                    .p_1()
                    .child(input.clone()),
            );
            if input.read(cx).browser_prompt_error {
                body = body
                    .child("Use at most 64 KiB of text without NUL. The last edit was rejected.");
            }
        }
        let mut buttons = div().flex().flex_shrink_0().justify_end().gap_2();
        if open.record.kind != Kind::Alert {
            let id = id.clone();
            buttons = buttons.child(
                self.button(
                    "browser-dialog-cancel",
                    if open.record.kind == Kind::BeforeUnload {
                        "Stay"
                    } else {
                        "Cancel"
                    },
                    false,
                )
                .debug_selector(|| "browser-dialog-cancel".into())
                .when(pending, |button| button.opacity(0.4))
                .on_click(cx.listener(move |editor, _, window, cx| {
                    if let Some(decision) = editor.browser_dialog_decision(epoch, &id, false, cx) {
                        editor.respond_browser_dialog(decision, window, cx);
                    }
                })),
            );
        }
        let accept_id = id.clone();
        buttons = buttons.child(
            self.button(
                "browser-dialog-ok",
                if open.record.kind == Kind::BeforeUnload {
                    "Leave page"
                } else {
                    "OK"
                },
                true,
            )
            .debug_selector(|| "browser-dialog-ok".into())
            .when(pending, |button| button.opacity(0.4))
            .on_click(cx.listener(move |editor, _, window, cx| {
                if let Some(decision) = editor.browser_dialog_decision(epoch, &accept_id, true, cx)
                {
                    editor.respond_browser_dialog(decision, window, cx);
                }
            })),
        );
        div()
            .absolute()
            .inset_0()
            .occlude()
            .flex()
            .items_center()
            .justify_center()
            .bg(gpui::rgba(0x00000044))
            .child(
                div()
                    .id("browser-dialog")
                    .debug_selector(|| "browser-dialog".into())
                    .track_focus(&open.focus)
                    .w(px(500.))
                    .max_w((window.viewport_size().width - px(32.)).max(px(1.)))
                    .max_h((window.viewport_size().height - px(32.)).max(px(1.)))
                    .p_5()
                    .bg(rgb(p.panel))
                    .border_1()
                    .border_color(rgb(p.border))
                    .rounded_lg()
                    .flex()
                    .flex_col()
                    .gap_4()
                    .child(div().flex_shrink_0().child(open.record.kind.title()))
                    .child(body)
                    .child(buttons)
                    .on_key_down(
                        cx.listener(move |editor, event: &KeyDownEvent, window, cx| {
                            let accept = match event.keystroke.key.as_str() {
                                "enter" => true,
                                "escape" => cancel_accepts,
                                _ => return,
                            };
                            if let Some(decision) =
                                editor.browser_dialog_decision(epoch, &id, accept, cx)
                            {
                                editor.respond_browser_dialog(decision, window, cx);
                            }
                            cx.stop_propagation();
                        }),
                    ),
            )
    }

    pub(super) fn browser_prompt_draft_notice(&self, cx: &mut Context<Self>) -> gpui::Div {
        let p = self.palette();
        let mut view = div();
        if self.dialog.is_none() && self.browser_dialogs.draft.is_some() {
            view = view
                .absolute()
                .left_4()
                .right_4()
                .bottom(px(80.))
                .occlude()
                .p_3()
                .bg(rgb(p.panel))
                .border_1()
                .border_color(rgb(p.border))
                .rounded_lg()
                .child("Browser prompt closed. Your unsubmitted text is kept in this window.")
                .child(
                    div()
                        .flex()
                        .gap_2()
                        .child(
                            self.button("browser-draft-copy", "Copy text", false)
                                .debug_selector(|| "browser-draft-copy".into())
                                .on_click(cx.listener(|editor, _, _, cx| {
                                    if let Some(draft) = editor.browser_dialogs.draft.take() {
                                        cx.write_to_clipboard(ClipboardItem::new_string(
                                            draft.text,
                                        ));
                                    }
                                    cx.notify();
                                })),
                        )
                        .child(
                            self.button("browser-draft-discard", "Discard", false)
                                .debug_selector(|| "browser-draft-discard".into())
                                .on_click(cx.listener(|editor, _, _, cx| {
                                    editor.browser_dialogs.draft = None;
                                    cx.notify();
                                })),
                        ),
                );
        }
        view
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_dialog_records_require_unique_bounded_ids_and_exact_kind_defaults() {
        let prompt = json!({"id":"12345678-1234-1234-1234-123456789abc","type":"prompt","message":"Question 😀","defaultText":"é".repeat(32*1024)});
        assert_eq!(
            parse_records(json!([prompt.clone()])).unwrap()[0]
                .default_text
                .as_ref()
                .unwrap()
                .len(),
            MAX_TEXT_BYTES
        );
        assert!(parse_records(json!([prompt.clone(), prompt.clone()])).is_err());
        for (field, value) in [
            ("message", json!("é".repeat(8193))),
            ("defaultText", json!("é".repeat(32769))),
            ("defaultText", Value::Null),
            ("id", json!("invalid")),
            ("type", json!("alert")),
        ] {
            let mut invalid = prompt.clone();
            invalid[field] = value;
            assert!(parse_records(json!([invalid])).is_err());
        }
        let mut alert = prompt;
        alert["type"] = json!("alert");
        alert["defaultText"] = Value::Null;
        assert_eq!(parse_records(json!([alert])).unwrap()[0].kind, Kind::Alert);
    }

    #[test]
    #[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
    fn native_page_dialogs_preserve_native_forms_and_agent_race_drafts() {
        use crate::native_tests::{QuitOnDrop, Service, draw};
        use gpui::{
            AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext,
        };
        use std::time::{Duration, Instant};
        fn wait(
            cx: &mut VisualTestContext,
            editor: &Entity<Editor>,
            label: &str,
            condition: impl Fn(&Editor) -> bool,
        ) {
            let start = Instant::now();
            loop {
                cx.run_until_parked();
                draw(cx, editor);
                if cx.read_entity(editor, |editor, _| condition(editor)) {
                    return;
                }
                assert!(
                    start.elapsed() < Duration::from_secs(15),
                    "Timed out: {label}; error: {:?}",
                    cx.read_entity(editor, |editor, _| editor.error.clone())
                );
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        fn install_modal_fixture(editor: &mut Editor, html: &str) {
            // The exact source iframe sandbox forbids modals. This separate opaque,
            // test-only iframe exercises native UI without weakening that sandbox.
            let script = format!(
                "(()=>{{document.getElementById('dialog-test')?.remove();const f=document.createElement('iframe');f.id='dialog-test';f.setAttribute('sandbox','allow-scripts allow-modals');f.srcdoc={};f.onload=()=>f.contentWindow.postMessage('start','*');document.body.append(f);return true}})()",
                json!(html)
            );
            editor
                .browser
                .as_ref()
                .unwrap()
                .client
                .send("evaluate", json!({"script":script}))
                .unwrap();
        }
        let service = Service::start();
        service.call("create_elements", json!({"elements":[{"id":"page","type":"iframe","x":400,"y":300,"width":340,"height":260,"customData":{"generationData":{"status":"done","html":"<!doctype html><body>Silent local page"}}}]}));
        service.call("save", json!({}));
        let platform = gpui_platform::current_platform(true);
        let mut app = TestAppContext::build_with_renderer(
            TestDispatcher::new(117),
            Some("native_page_dialogs"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        );
        let _shutdown = QuitOnDrop(app.clone());
        text_input::register_fonts(app.text_system()).unwrap();
        app.update(text_input::bind_keys);
        let (client, events) = service.client();
        let (editor, cx) =
            app.add_window_view(|window, cx| service.editor(client, events, window, cx));
        cx.simulate_resize(size(px(476.), px(524.)));
        wait(cx, &editor, "helper ready", |e| {
            e.browser.as_ref().is_some_and(|browser| browser.loaded())
        });
        cx.update(|window, cx| editor.update(cx, |e, cx| e.open_font_picker(window, cx)));
        cx.simulate_input("Nunito");
        let font_input = cx.update(|_, cx| {
            editor.update(cx, |e, _| {
                install_modal_fixture(
                    e,
                    r#"<script>onmessage=()=>prompt('After font search','deferred')</script>"#,
                );
                e.font_picker.input.clone().unwrap()
            })
        });
        wait(cx, &editor, "prompt deferred behind font search", |e| {
            e.browser_dialogs
                .records
                .iter()
                .any(|record| record.message == "After font search")
        });
        assert!(cx.update(|window, cx| {
            let e = editor.read(cx);
            e.dialog.is_none()
                && e.font_picker.open
                && font_input.read(cx).content.as_ref() == "Nunito"
                && font_input.read(cx).focus_handle(cx).is_focused(window)
        }));
        cx.simulate_keystrokes("escape");
        wait(
            cx,
            &editor,
            "prompt after font search closes",
            |e| matches!(&e.dialog, Some(Dialog::Browser(open)) if open.record.message == "After font search"),
        );
        let cancel = cx.debug_bounds("browser-dialog-cancel").unwrap().center();
        cx.simulate_click(cancel, Modifiers::none());
        wait(cx, &editor, "font-search prompt cancelled", |e| {
            e.dialog.is_none()
                && e.browser_dialogs.records.is_empty()
                && e.snapshot
                    .as_ref()
                    .is_some_and(|state| state.ui["fontPreview"].is_null())
        });
        let before = service.call("get_state", json!({}));
        let property_input = cx.update(|_, cx| editor.update(cx, |e, cx| {
            e.start_property("link", json!("native form draft"), vec![], cx);
            let Some(Dialog::Property { input, .. }) = &e.dialog else { panic!("Expected native form") };
            let input = input.clone();
            install_modal_fixture(e, r#"<script>onmessage=()=>{prompt('First question','initial');prompt('Second question','second');alert('Finished')}</script>"#);
            input
        }));
        wait(cx, &editor, "queued actual prompt", |e| {
            !e.browser_dialogs.records.is_empty()
        });
        cx.read_entity(&editor, |e, cx| {
            assert!(matches!(&e.dialog, Some(Dialog::Property { input, .. }) if input == &property_input));
            assert_eq!(property_input.read(cx).content.as_ref(), "native form draft");
        });
        cx.update(|window, cx| editor.update(cx, |e, cx| e.cancel_dialog(window, cx)));
        wait(
            cx,
            &editor,
            "first prompt",
            |e| matches!(&e.dialog, Some(Dialog::Browser(open)) if open.record.message == "First question"),
        );
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            let directory = PathBuf::from(directory);
            std::fs::create_dir_all(&directory).unwrap();
            cx.update(|window, _| window.render_to_image().unwrap())
                .save(directory.join("browser-prompt-476x524.png"))
                .unwrap();
        }
        cx.simulate_keystrokes("ctrl-a");
        cx.simulate_input("日本語😀 unsubmitted");
        draw(cx, &editor);
        let stale = cx.read_entity(&editor, |e, cx| {
            let Some(Dialog::Browser(open)) = &e.dialog else {
                panic!("Expected prompt")
            };
            assert_eq!(
                open.input.as_ref().unwrap().read(cx).content.as_ref(),
                "日本語😀 unsubmitted"
            );
            e.browser_dialog_decision(open.epoch, &open.record.id, true, cx)
                .unwrap()
        });
        let socket = service.socket.clone();
        let first_id = stale.id.clone();
        let agent = std::thread::spawn(move || {
            ipc::request(
                &socket,
                "browser_dialog",
                json!({"action":"respond","dialogId":first_id,"accept":true,"text":"agent answer"}),
            )
        });
        wait(
            cx,
            &editor,
            "agent wins without replacing changed text",
            |e| {
                agent.is_finished()
                    && e.dialog.is_none()
                    && e.browser_dialogs.draft.is_some()
                    && e.browser_dialogs
                        .records
                        .first()
                        .is_some_and(|r| r.message == "Second question")
            },
        );
        assert_eq!(agent.join().unwrap().unwrap()["responded"], true);
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                e.respond_browser_dialog(stale.clone(), window, cx)
            })
        });
        draw(cx, &editor);
        assert!(cx.read_entity(&editor, |e, _| e.browser_dialogs.requests.is_empty()));
        let copy = cx.debug_bounds("browser-draft-copy").unwrap();
        cx.simulate_click(copy.center(), Modifiers::none());
        assert_eq!(
            cx.update(|_, cx| cx.read_from_clipboard().unwrap().text().unwrap()),
            "日本語😀 unsubmitted"
        );
        wait(
            cx,
            &editor,
            "second prompt after copy",
            |e| matches!(&e.dialog, Some(Dialog::Browser(open)) if open.record.message == "Second question"),
        );
        // A delayed old input submit cannot answer the new prompt.
        cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.pending_submit = Some(Submit::Browser(stale.clone()));
                cx.notify();
            })
        });
        draw(cx, &editor);
        assert!(cx.read_entity(&editor, |e, _| e.browser_dialogs.requests.is_empty()));
        cx.simulate_keystrokes("ctrl-a backspace");
        let accepted_input = cx.read_entity(&editor, |e, _| {
            let Some(Dialog::Browser(open)) = &e.dialog else {
                panic!("Expected prompt")
            };
            open.input.as_ref().unwrap().clone()
        });
        cx.update(|window, cx| {
            window.dispatch_keystroke(gpui::Keystroke::parse("enter").unwrap(), cx)
        });
        draw(cx, &editor);
        assert!(cx.read_entity(&editor, |e, _| matches!(&e.dialog, Some(Dialog::Browser(open)) if e.browser_dialogs.pending(&open.record.id))));
        assert!(
            cx.debug_bounds("browser-prompt-input").is_none(),
            "The pending prompt must not remain editable"
        );
        cx.simulate_input("late edit");
        cx.read_entity(&accepted_input, |input, _| {
            assert_eq!(input.content.as_ref(), "")
        });
        wait(
            cx,
            &editor,
            "alert after accepted empty prompt",
            |e| matches!(&e.dialog, Some(Dialog::Browser(open)) if open.record.kind == Kind::Alert),
        );
        cx.simulate_keystrokes("escape");
        wait(cx, &editor, "alert accepted", |e| {
            e.dialog.is_none() && e.browser_dialogs.records.is_empty()
        });

        cx.update(|_, cx| {
            editor.update(cx, |e, _| {
                install_modal_fixture(
                    e,
                    r#"<script>onmessage=()=>prompt('Before restart','original')</script>"#,
                )
            })
        });
        wait(
            cx,
            &editor,
            "restart prompt",
            |e| matches!(&e.dialog, Some(Dialog::Browser(open)) if open.record.message == "Before restart"),
        );
        cx.simulate_keystrokes("ctrl-a");
        cx.simulate_input("kept after restart 😀");
        draw(cx, &editor);
        let old_epoch = cx.read_entity(&editor, |e, _| e.browser_epoch);
        cx.update(|window, cx| editor.update(cx, |e, cx| e.restart_browser(None, window, cx)));
        wait(cx, &editor, "new helper and retained prompt", |e| {
            e.browser_epoch != old_epoch
                && e.browser.as_ref().is_some_and(|browser| browser.loaded())
                && e.browser_dialogs.draft.is_some()
        });
        cx.read_entity(&editor, |e, _| {
            assert_eq!(
                e.browser_dialogs.draft.as_ref().unwrap().text,
                "kept after restart 😀"
            )
        });
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                assert!(!e.browser_event(old_epoch, embeds::Event::Dialogs(vec![]), window, cx))
            })
        });
        let discard = cx.debug_bounds("browser-draft-discard").unwrap();
        cx.simulate_click(discard.center(), Modifiers::none());
        draw(cx, &editor);
        let after = service.call("get_state", json!({}));
        for field in ["document", "dirty", "canUndo", "canRedo"] {
            assert_eq!(after[field], before[field], "Browser modal changed {field}");
        }
        assert!(cx.read_entity(&editor, |e, _| e.error.is_none()
            && e.dialog.is_none()
            && e.browser_dialogs.draft.is_none()));
    }
}
