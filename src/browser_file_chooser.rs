use super::*;
use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Record {
    pub id: String,
    pub popup_id: Option<String>,
    pub multiple: bool,
    pub mime_types: Option<Vec<String>>,
}

pub(super) fn parse_records(value: Value) -> Result<Vec<Record>> {
    let records: Vec<Record> = serde_json::from_value(value)?;
    ensure!(records.len() <= 9, "Too many browser file requests");
    for (index, record) in records.iter().enumerate() {
        ensure!(
            browser_popups::valid_id(&record.id)
                && record
                    .popup_id
                    .as_deref()
                    .is_none_or(browser_popups::valid_id),
            "Invalid browser file request ID"
        );
        ensure!(
            !records[..index]
                .iter()
                .any(|previous| previous.id == record.id || previous.popup_id == record.popup_id),
            "Duplicate browser file request owner"
        );
        ensure!(
            record
                .mime_types
                .as_ref()
                .is_none_or(|types| types.len() <= 128
                    && types.iter().map(String::len).sum::<usize>() <= 16 * 1024),
            "Browser file type hints are too large"
        );
    }
    Ok(records)
}

pub(super) struct Open {
    epoch: u64,
    record: Record,
    focus: FocusHandle,
}

pub(super) enum Request {
    List,
    Decision { id: String, selected: bool },
}

#[derive(Default)]
pub(super) struct State {
    records: Vec<Record>,
    picker: Option<(u64, String)>,
    requests: HashMap<u64, Request>,
}
impl State {
    pub fn track_list(&mut self, id: u64) {
        self.requests.insert(id, Request::List);
    }
    pub fn complete(&mut self, id: u64) -> Option<Request> {
        self.requests.remove(&id)
    }
    pub fn replace(&mut self, records: Vec<Record>) {
        self.records = records;
    }
    pub fn clear(&mut self) {
        self.records.clear();
        self.requests.clear();
        // Keep the slot until the OS picker returns; its receiver cannot dismiss it.
    }
    fn contains(&self, id: &str) -> bool {
        self.records.iter().any(|record| record.id == id)
    }
    fn pending(&self, id: &str) -> bool {
        self.requests
            .values()
            .any(|request| matches!(request, Request::Decision {id: current,..} if current==id))
    }
    fn begin_picker(&mut self, epoch: u64, id: &str) -> Option<Record> {
        if self.picker.is_some() || self.pending(id) {
            return None;
        }
        let record = self.records.iter().find(|record| record.id == id)?.clone();
        self.picker = Some((epoch, id.to_owned()));
        Some(record)
    }
    fn finish_picker(&mut self, epoch: u64, id: &str) -> bool {
        if self
            .picker
            .as_ref()
            .is_some_and(|picker| picker.0 == epoch && picker.1 == id)
        {
            self.picker = None;
            return true;
        }
        false
    }
}

impl Editor {
    pub(super) fn sync_browser_file_chooser(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if matches!(&self.dialog, Some(Dialog::BrowserFiles(open)) if open.epoch != self.browser_epoch || !self.browser_file_chooser.contains(&open.record.id))
        {
            self.dialog = None;
            self.focus.focus(window, cx);
        }
        if !self.browser_modal_idle() || self.browser_file_chooser.picker.is_some() {
            return;
        }
        let Some(record) = self.browser_file_chooser.records.first().cloned() else {
            return;
        };
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        self.menu = false;
        self.more_tools = false;
        self.context_menu = None;
        self.dialog = Some(Dialog::BrowserFiles(Open {
            epoch: self.browser_epoch,
            record,
            focus,
        }));
    }

    fn decide_browser_files(
        &mut self,
        epoch: u64,
        id: &str,
        paths: Option<Vec<String>>,
        cx: &mut Context<Self>,
    ) {
        if epoch != self.browser_epoch
            || !self.browser_file_chooser.contains(id)
            || self.browser_file_chooser.pending(id)
        {
            return;
        }
        let selected = paths.is_some();
        let (method, params) = match paths {
            Some(paths) => ("file_chooser_select", json!({"chooserId":id,"paths":paths})),
            None => ("file_chooser_cancel", json!({"chooserId":id})),
        };
        let result = self
            .browser
            .as_ref()
            .filter(|browser| browser.ready)
            .context("The embedded browser is unavailable")
            .and_then(|browser| browser.client.send(method, params));
        match result {
            Ok(request) => {
                self.browser_file_chooser.requests.insert(
                    request,
                    Request::Decision {
                        id: id.to_owned(),
                        selected,
                    },
                );
            }
            Err(error) => {
                self.error = Some(format!("Could not answer browser file request: {error:#}"))
            }
        }
        cx.notify();
    }

    fn choose_browser_files(&mut self, epoch: u64, id: &str, cx: &mut Context<Self>) {
        if epoch != self.browser_epoch {
            return;
        }
        let Some(record) = self.browser_file_chooser.begin_picker(epoch, id) else {
            return;
        };
        let prompt = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: record.multiple,
            prompt: Some("Choose files".into()),
        });
        cx.spawn(async move |editor, cx| {
            let answer = prompt.await;
            let _ = editor.update(cx, |editor, cx| {
                if !editor.browser_file_chooser.finish_picker(epoch, &record.id) {
                    return;
                }
                if editor.browser_epoch != epoch
                    || !editor.browser_file_chooser.contains(&record.id)
                {
                    cx.notify();
                    return;
                }
                match answer {
                    Ok(Ok(Some(paths))) => {
                        let paths = paths
                            .into_iter()
                            .map(|path| -> Result<String> {
                                ensure!(path.is_absolute(), "Choose an absolute file path");
                                path.into_os_string().into_string().map_err(|_| {
                                    anyhow::anyhow!("The selected filename is not valid UTF-8")
                                })
                            })
                            .collect::<Result<Vec<_>>>();
                        match paths {
                            Ok(paths) => {
                                editor.decide_browser_files(epoch, &record.id, Some(paths), cx)
                            }
                            Err(error) => editor.error = Some(error.to_string()),
                        }
                    }
                    Ok(Ok(None)) => editor.decide_browser_files(epoch, &record.id, None, cx),
                    Ok(Err(error)) => {
                        editor.error = Some(format!("Could not choose browser files: {error}"))
                    }
                    Err(error) => {
                        editor.error = Some(format!(
                            "The browser file picker closed unexpectedly: {error}"
                        ))
                    }
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    pub(super) fn browser_file_chooser_result(
        &mut self,
        request: Request,
        result: std::result::Result<Value, Value>,
    ) -> Result<()> {
        match request {
            Request::List => self.browser_file_chooser.replace(parse_records(
                result.map_err(|error| anyhow::anyhow!("{error}"))?["choosers"].clone(),
            )?),
            Request::Decision { id, selected } => match result {
                Ok(value) => {
                    ensure!(
                        value[if selected { "submitted" } else { "cancelled" }] == true
                            && value["chooserId"] == id,
                        "Invalid browser file request acknowledgement"
                    );
                    self.browser_file_chooser
                        .records
                        .retain(|record| record.id != id);
                }
                Err(error) if error["code"] == "NOT_FOUND" => self
                    .browser_file_chooser
                    .records
                    .retain(|record| record.id != id),
                Err(error) => return Err(anyhow::anyhow!("{error}")),
            },
        }
        Ok(())
    }

    pub(super) fn browser_file_chooser_panel(
        &self,
        open: &Open,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let p = self.palette();
        let epoch = open.epoch;
        let id = open.record.id.clone();
        let pending = self.browser_file_chooser.pending(&id);
        let picking = self.browser_file_chooser.picker.is_some();
        let owner = open
            .record
            .popup_id
            .as_ref()
            .map(|id| {
                self.browser
                    .as_ref()
                    .and_then(|browser| browser.popups.records.iter().find(|page| &page.id == id))
                    .map(|page| {
                        if page.title.is_empty() {
                            page.uri.clone()
                        } else {
                            page.title.clone()
                        }
                    })
                    .unwrap_or_else(|| "Related page".into())
            })
            .unwrap_or_else(|| "Canvas content".into());
        let mut body = div()
            .id("browser-file-hints")
            .min_h_0()
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_2()
            .child(owner)
            .child(if open.record.multiple {
                "Choose one or more files"
            } else {
                "Choose one file"
            });
        if let Some(types) = &open.record.mime_types
            && !types.is_empty()
        {
            body = body.child(format!("Page file type hint: {}", types.join(", ")));
        }
        if pending {
            body = body.child("Waiting for the browser");
        }
        if picking {
            body = body.child("A file picker is open");
        }
        if let Some(error) = &self.error {
            body = body.child(error.clone());
        }
        let cancel = id.clone();
        let choose = id.clone();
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
                    .id("browser-file-chooser")
                    .debug_selector(|| "browser-file-chooser".into())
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
                    .child(div().flex_shrink_0().child("Page file request"))
                    .child(body)
                    .child(
                        div()
                            .flex_shrink_0()
                            .flex()
                            .justify_end()
                            .gap_2()
                            .child(
                                self.button("browser-file-cancel", "Cancel", false)
                                    .debug_selector(|| "browser-file-cancel".into())
                                    .when(pending, |button| button.opacity(0.4))
                                    .on_click(cx.listener(move |editor, _, _, cx| {
                                        editor.decide_browser_files(epoch, &cancel, None, cx)
                                    })),
                            )
                            .child(
                                self.button("browser-file-choose", "Choose files", true)
                                    .debug_selector(|| "browser-file-choose".into())
                                    .when(pending || picking, |button| button.opacity(0.4))
                                    .on_click(cx.listener(move |editor, _, _, cx| {
                                        editor.choose_browser_files(epoch, &choose, cx)
                                    })),
                            ),
                    )
                    .on_key_down(cx.listener(move |editor, event: &KeyDownEvent, _, cx| {
                        match event.keystroke.key.as_str() {
                            "enter" => editor.choose_browser_files(epoch, &id, cx),
                            "escape" => editor.decide_browser_files(epoch, &id, None, cx),
                            _ => return,
                        }
                        cx.stop_propagation();
                    })),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str) -> Record {
        Record {
            id: id.into(),
            popup_id: None,
            multiple: false,
            mime_types: Some(vec!["text/plain".into()]),
        }
    }
    const FIRST: &str = "12345678-1234-1234-1234-123456789abc";
    const SECOND: &str = "12345678-1234-1234-1234-123456789abd";

    #[test]
    fn browser_file_picker_ownership_survives_consumption_and_helper_replacement() {
        let mut state = State::default();
        state.replace(vec![record(FIRST)]);
        assert!(state.begin_picker(1, FIRST).is_some());
        state.replace(vec![record(SECOND)]);
        assert!(state.begin_picker(1, SECOND).is_none());
        assert!(!state.finish_picker(2, FIRST));
        state.clear();
        state.replace(vec![record(SECOND)]);
        assert!(state.begin_picker(2, SECOND).is_none());
        assert!(state.finish_picker(1, FIRST));
        assert!(!state.contains(FIRST));
        assert!(state.begin_picker(2, SECOND).is_some());
        state.requests.insert(
            3,
            Request::Decision {
                id: SECOND.into(),
                selected: false,
            },
        );
        assert!(state.pending(SECOND));
        assert!(state.complete(3).is_some());
        assert!(!state.pending(SECOND));
        assert!(
            parse_records(json!([{"id":FIRST,"popupId":null,"multiple":true,"mimeTypes":null}]))
                .is_ok()
        );
        assert!(parse_records(json!([{"id":FIRST,"popupId":null,"multiple":false,"mimeTypes":["x".repeat(16385)]}])).is_err());
        assert!(parse_records(json!([{"id":FIRST,"popupId":null,"multiple":false,"mimeTypes":null},{"id":SECOND,"popupId":null,"multiple":false,"mimeTypes":null}])).is_err());
    }

    #[test]
    #[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
    fn native_browser_file_choices_preserve_forms_and_share_actual_source_and_child_requests() {
        use crate::native_tests::{QuitOnDrop, Service, draw, wait_for};
        use gpui::{
            AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext,
        };

        fn click(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
            draw(cx, editor);
            let bounds = cx
                .debug_bounds(selector)
                .unwrap_or_else(|| panic!("Missing {selector}"));
            cx.simulate_click(bounds.center(), Modifiers::none());
        }
        fn agent(
            cx: &mut VisualTestContext,
            editor: &Entity<Editor>,
            service: &Service,
            method: &'static str,
            params: Value,
        ) -> Value {
            let socket = service.socket.clone();
            let request = std::thread::spawn(move || ipc::request(&socket, method, params));
            wait_for(cx, editor, "agent browser command", |_| {
                request.is_finished()
            });
            request.join().unwrap().unwrap()
        }
        fn source_click(
            cx: &mut VisualTestContext,
            editor: &Entity<Editor>,
            service: &Service,
            y: f64,
        ) {
            for phase in ["down", "up"] {
                agent(
                    cx,
                    editor,
                    service,
                    "embed_browser",
                    json!({"id":"source","operation":"pointer","input":{"phase":phase,"x":340,"y":y}}),
                );
            }
        }
        fn open_id(cx: &VisualTestContext, editor: &Entity<Editor>) -> String {
            cx.read_entity(editor, |e, _| match &e.dialog {
                Some(Dialog::BrowserFiles(open)) => open.record.id.clone(),
                _ => panic!("Expected browser file request"),
            })
        }
        fn pixel(e: &Editor, child: bool) -> Option<[u8; 4]> {
            let browser = e.browser.as_ref()?;
            let image = if child {
                browser.popup_image.as_ref()?
            } else {
                browser.image.as_ref()?
            };
            let width = image.size(0).width.0 as usize;
            let logical = if child {
                e.popup_bounds.get().size.width
            } else {
                e.bounds.get().size.width
            };
            let scale = width as f64 / f64::from(logical);
            let (x, y) = if child { (330., 300.) } else { (450., 420.) };
            let offset =
                (((y * scale).floor() as usize) * width + (x * scale).floor() as usize) * 4;
            image.as_bytes(0)?.get(offset..offset + 4)?.try_into().ok()
        }
        let service = Service::start();
        let literal = service.directory.join("literal%20file Ω.txt");
        let other = service.directory.join("other space 𝄞.txt");
        std::fs::write(&literal, "literal percent bytes Ω").unwrap();
        std::fs::write(
            service.directory.join("literal file Ω.txt"),
            "WRONG percent decoding",
        )
        .unwrap();
        std::fs::write(&other, "second exact bytes 𝄞").unwrap();
        let expected = json!([
            [
                literal.file_name().unwrap().to_str().unwrap(),
                "literal percent bytes Ω"
            ],
            [
                other.file_name().unwrap().to_str().unwrap(),
                "second exact bytes 𝄞"
            ]
        ]);
        let check = format!(
            "const expected={expected};async function chosen(input,color){{const actual=await Promise.all([...input.files].map(async f=>[f.name,await f.text()]));const wanted=input.multiple?expected:expected.slice(0,1);document.documentElement.style.background=JSON.stringify(actual)===JSON.stringify(wanted)?color:'#cc0000';document.body.style.background=document.documentElement.style.background}}"
        );
        let child = format!(
            "<!doctype html><meta charset='utf-8'><title>Upload child</title><style>html,body{{margin:0;height:100%;background:#0088cc}}input{{position:absolute;left:20px;top:20px;width:260px;height:50px}}</style><input id='files' type='file' multiple accept='text/plain' onclick=\"this.value=''\" onchange=\"chosen(this,'#008800')\"><script>{check}</script>"
        );
        let child_literal = serde_json::to_string(&child)
            .unwrap()
            .replace('&', "&amp;")
            .replace('"', "&quot;");
        let html = format!(
            "<!doctype html><meta charset='utf-8'><style>html,body{{margin:0;height:100%;background:#112233}}input,button{{position:absolute;left:20px;width:140px;height:44px}}</style><input type='file' accept='text/plain' style='top:20px' onclick=\"this.value=''\" onchange=\"chosen(this,'#00aa00')\"><input type='file' multiple accept='text/plain' style='top:90px' onclick=\"this.value=''\" onchange=\"chosen(this,'#0000cc')\"><button style='top:160px' onclick=\"const p=window.open('','upload');p.document.write({child_literal});p.document.close()\">Open child</button><script>{check}</script>"
        );
        service.call("create_elements",json!({"elements":[{"id":"source","type":"iframe","x":300,"y":160,"width":160,"height":300,"customData":{"generationData":{"status":"done","html":html}}}]}));
        service.call("select", json!({"ids":[]}));
        service.call("set_active_embed", json!({"id":"source"}));
        service.call("save", json!({}));
        let platform = gpui_platform::current_platform(true);
        let mut app = TestAppContext::build_with_renderer(
            TestDispatcher::new(141),
            Some("native_browser_files"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        );
        let _shutdown = QuitOnDrop(app.clone());
        text_input::register_fonts(app.text_system()).unwrap();
        app.update(text_input::bind_keys);
        let (client, events) = service.client();
        let (editor, cx) = app.add_window_view(|w, cx| service.editor(client, events, w, cx));
        cx.simulate_resize(size(px(476.), px(524.)));
        wait_for(cx, &editor, "actual source file input", |e| {
            e.browser
                .as_ref()
                .is_some_and(|b| b.loaded() && b.active_id.as_deref() == Some("source"))
                && pixel(e, false) == Some([51, 34, 17, 255])
        });
        let before = service.call("get_state", json!({}));
        let form = cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.start_property("link", json!("native draft"), vec![], cx);
                match &e.dialog {
                    Some(Dialog::Property { input, .. }) => input.clone(),
                    _ => unreachable!(),
                }
            })
        });
        source_click(cx, &editor, &service, 200.);
        wait_for(cx, &editor, "request queued behind existing form", |e| {
            e.browser_file_chooser.records.len() == 1
        });
        assert!(!cx.did_prompt_for_paths());
        cx.read_entity(&editor, |e, cx| {
            assert!(matches!(&e.dialog,Some(Dialog::Property{input,..})if input==&form));
            assert_eq!(form.read(cx).content.as_ref(), "native draft");
        });
        cx.update(|w, cx| editor.update(cx, |e, cx| e.cancel_dialog(w, cx)));
        wait_for(cx, &editor, "queued file request shown", |e| {
            matches!(e.dialog, Some(Dialog::BrowserFiles(_)))
        });
        click(cx, &editor, "browser-file-choose");
        assert!(cx.did_prompt_for_paths());
        cx.simulate_path_prompt_response(|options| {
            assert!(options.files && !options.directories && !options.multiple);
            None
        });
        wait_for(cx, &editor, "picker cancellation", |e| {
            e.dialog.is_none() && e.browser_file_chooser.records.is_empty()
        });

        source_click(cx, &editor, &service, 200.);
        wait_for(cx, &editor, "single file request", |e| {
            matches!(e.dialog, Some(Dialog::BrowserFiles(_)))
        });
        click(cx, &editor, "browser-file-choose");
        cx.simulate_path_prompt_response(|options| {
            assert!(!options.multiple);
            Some(vec![literal.clone()])
        });
        wait_for(
            cx,
            &editor,
            "exact literal percent filename and bytes",
            |e| e.dialog.is_none() && pixel(e, false) == Some([0, 170, 0, 255]),
        );
        source_click(cx, &editor, &service, 270.);
        wait_for(
            cx,
            &editor,
            "multiple file request",
            |e| matches!(&e.dialog,Some(Dialog::BrowserFiles(open))if open.record.multiple),
        );
        click(cx, &editor, "browser-file-choose");
        cx.simulate_path_prompt_response(|options| {
            assert!(options.multiple);
            Some(vec![literal.clone(), other.clone()])
        });
        wait_for(cx, &editor, "exact multiple files", |e| {
            e.dialog.is_none() && pixel(e, false) == Some([204, 0, 0, 255])
        });

        source_click(cx, &editor, &service, 270.);
        wait_for(cx, &editor, "agent race file request", |e| {
            matches!(e.dialog, Some(Dialog::BrowserFiles(_)))
        });
        let first = open_id(cx, &editor);
        click(cx, &editor, "browser-file-choose");
        assert!(cx.did_prompt_for_paths());
        assert_eq!(
            agent(
                cx,
                &editor,
                &service,
                "browser_file_chooser",
                json!({"action":"select","chooserId":first,"paths":[literal,other]})
            )["submitted"],
            true
        );
        wait_for(cx, &editor, "agent consumes exact live request", |e| {
            e.dialog.is_none() && e.browser_file_chooser.records.is_empty()
        });
        source_click(cx, &editor, &service, 270.);
        wait_for(cx, &editor, "replacement waits behind old OS picker", |e| {
            e.browser_file_chooser.records.len() == 1
        });
        assert!(cx.read_entity(&editor, |e, _| e.dialog.is_none()));
        cx.simulate_path_prompt_response(|_| {
            Some(vec![service.directory.join("literal file Ω.txt")])
        });
        wait_for(
            cx,
            &editor,
            "replacement shown without receiving old files",
            |e| matches!(e.dialog, Some(Dialog::BrowserFiles(_))),
        );
        assert_ne!(open_id(cx, &editor), first);
        assert_eq!(
            agent(
                cx,
                &editor,
                &service,
                "browser_file_chooser",
                json!({"action":"list"})
            )["choosers"][0]["id"],
            open_id(cx, &editor)
        );
        click(cx, &editor, "browser-file-choose");
        let old_epoch = cx.read_entity(&editor, |e, _| e.browser_epoch);
        cx.update(|w, cx| editor.update(cx, |e, cx| e.restart_browser(None, w, cx)));
        wait_for(
            cx,
            &editor,
            "replacement helper while picker stays owned",
            |e| {
                e.browser_epoch != old_epoch
                    && e.browser.as_ref().is_some_and(|b| b.loaded())
                    && pixel(e, false) == Some([51, 34, 17, 255])
            },
        );
        assert!(cx.did_prompt_for_paths());
        cx.simulate_path_prompt_response(|_| {
            Some(vec![service.directory.join("literal file Ω.txt")])
        });
        wait_for(cx, &editor, "old epoch result ignored", |e| {
            e.dialog.is_none()
                && e.browser_file_chooser.picker.is_none()
                && e.browser_file_chooser.records.is_empty()
        });

        source_click(cx, &editor, &service, 340.);
        wait_for(cx, &editor, "source-created related upload page", |e| {
            e.browser.as_ref().is_some_and(|b| {
                b.popups
                    .selected()
                    .is_some_and(|p| p.title == "Upload child")
                    && b.popup_image.is_some()
            }) && e.popup_input_ready()
        });
        let body = cx.debug_bounds("popup-body").unwrap();
        cx.simulate_click(body.origin + point(px(60.), px(40.)), Modifiers::none());
        wait_for(
            cx,
            &editor,
            "related file request",
            |e| matches!(&e.dialog,Some(Dialog::BrowserFiles(open))if open.record.popup_id.is_some()&&open.record.multiple),
        );
        assert!(!cx.did_prompt_for_paths());
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            let directory = PathBuf::from(directory);
            std::fs::create_dir_all(&directory).unwrap();
            draw(cx, &editor);
            cx.update(|w, _| w.render_to_image().unwrap())
                .save(directory.join("related-file-chooser-476x524.png"))
                .unwrap();
        }
        click(cx, &editor, "browser-file-choose");
        cx.simulate_path_prompt_response(|options| {
            assert!(options.files && options.multiple && !options.directories);
            Some(vec![
                service.directory.join("literal%20file Ω.txt"),
                service.directory.join("other space 𝄞.txt"),
            ])
        });
        wait_for(cx, &editor, "related actual FileList bytes", |e| {
            e.dialog.is_none() && pixel(e, true) == Some([0, 136, 0, 255])
        });
        let after = service.call("get_state", json!({}));
        for field in ["document", "dirty", "canUndo", "canRedo", "revision"] {
            assert_eq!(
                after[field], before[field],
                "File selection changed {field}"
            );
        }
        assert!(
            cx.read_entity(&editor, |e, _| e.error.is_none()),
            "Unexpected native error: {:?}",
            cx.read_entity(&editor, |e, _| e.error.clone())
        );
    }
}
