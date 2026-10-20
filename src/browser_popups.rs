use super::*;
use anyhow::{Context as _, Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Target {
    pub popup_id: Option<String>,
    pub presentation_serial: u64,
    pub navigation_serial: u64,
    pub generation: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Record {
    pub id: String,
    pub source_popup_id: Option<String>,
    pub title: String,
    pub uri: String,
    pub ready: bool,
    pub navigation_serial: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Update {
    pub popups: Vec<Record>,
    pub selected_popup_id: Option<String>,
    pub target: Target,
}
impl Update {
    pub fn parse(value: Value) -> Result<Self> {
        let update: Self = serde_json::from_value(value)?;
        ensure!(update.popups.len() <= 8, "Too many browser pages");
        for (index, popup) in update.popups.iter().enumerate() {
            ensure!(
                valid_id(&popup.id) && popup.source_popup_id.as_deref().is_none_or(valid_id),
                "Invalid browser page ID"
            );
            ensure!(
                !update.popups[..index]
                    .iter()
                    .any(|previous| previous.id == popup.id),
                "Duplicate browser page ID"
            );
            ensure!(
                popup.title.len() <= 1024 && popup.uri.len() <= 4096,
                "Browser page metadata is too large"
            );
        }
        ensure!(
            update.selected_popup_id == update.target.popup_id,
            "Browser selected page does not match its target"
        );
        if let Some(id) = &update.selected_popup_id {
            ensure!(
                update.popups.iter().any(|popup| popup.id == *id
                    && popup.ready
                    && popup.navigation_serial == update.target.navigation_serial),
                "Browser selected an unavailable page"
            );
        }
        Ok(update)
    }
}
pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

#[derive(Default)]
pub(super) struct State {
    pub records: Vec<Record>,
    pub target: Option<Target>,
    pub generation: u64,
    viewport: Option<(f64, f64, f64)>,
}
impl State {
    pub fn selected(&self) -> Option<&Record> {
        let id = self.target.as_ref()?.popup_id.as_ref()?;
        self.records
            .iter()
            .find(|popup| popup.id == *id && popup.ready)
    }
    pub fn resize(
        &mut self,
        client: &embeds::Client,
        width: f64,
        height: f64,
        dpr: f64,
    ) -> Result<()> {
        if width <= 0. || height <= 0. || self.viewport == Some((width, height, dpr)) {
            return Ok(());
        }
        self.generation += 1;
        client.send(
            "popup_resize",
            json!({"width":width,"height":height,"dpr":dpr,"generation":self.generation}),
        )?;
        self.viewport = Some((width, height, dpr));
        Ok(())
    }
    pub fn matches_viewport(&self, width: f64, height: f64, dpr: f64) -> bool {
        self.viewport == Some((width, height, dpr))
            && self
                .target
                .as_ref()
                .is_some_and(|target| target.generation == self.generation)
    }
    pub fn input(&self, mut params: Value, popup_id: Option<&str>) -> Result<Value> {
        let target = self
            .target
            .as_ref()
            .context("The browser has not published its input target")?;
        ensure!(
            target.popup_id.as_deref() == popup_id,
            "The selected browser page changed before input was dispatched"
        );
        if popup_id.is_some() {
            ensure!(
                target.generation == self.generation,
                "The browser page viewport is changing"
            );
        }
        let values = params.as_object_mut().context("Invalid browser input")?;
        values.insert("target".into(), serde_json::to_value(target)?);
        if let Some(id) = popup_id {
            values.insert("popupId".into(), json!(id));
        }
        Ok(params)
    }
}

impl Editor {
    pub(super) fn popup_input_ready(&self) -> bool {
        let bounds = self.popup_bounds.get();
        self.browser.as_ref().is_some_and(|browser| {
            browser.popup_image.is_some()
                && browser.popups.matches_viewport(
                    f64::from(bounds.size.width),
                    f64::from(bounds.size.height),
                    self.popup_scale.get(),
                )
        })
    }
    pub(super) fn popup_presented(&self) -> bool {
        self.browser
            .as_ref()
            .is_some_and(|browser| browser.popups.selected().is_some())
            && !self.drawing
            && self.pan.is_none()
            && self.pinch.is_none()
            && !matches!(
                self.dialog,
                Some(Dialog::Text { .. } | Dialog::RecoveredText { .. })
            )
    }
    pub(super) fn popup_control(&mut self, method: &str, params: Value, cx: &mut Context<Self>) {
        let result = self
            .browser
            .as_ref()
            .filter(|browser| browser.ready)
            .context("The embedded browser is unavailable")
            .and_then(|browser| browser.client.send(method, params));
        if let Err(error) = result {
            self.error = Some(format!("Browser page control failed: {error:#}"));
        }
        cx.notify();
    }
    pub(super) fn stamp_browser_request(&self, method: &str, params: Value) -> Result<Value> {
        if !matches!(method, "pointer" | "key" | "scroll" | "ime") {
            return Ok(params);
        }
        let browser = self
            .browser
            .as_ref()
            .context("The embedded browser is unavailable")?;
        let popup = params["popupId"].as_str().map(str::to_owned);
        browser.popups.input(params, popup.as_deref())
    }
    pub(super) fn presented_input(&self, params: Value) -> Result<Value> {
        let browser = self
            .browser
            .as_ref()
            .context("The embedded browser is unavailable")?;
        browser.popups.input(
            params,
            browser.popups.selected().map(|popup| popup.id.as_str()),
        )
    }
    pub(super) fn send_presented_input(&mut self, method: &str, params: Value) {
        let result = self
            .presented_input(params)
            .and_then(|params| self.browser.as_ref().unwrap().client.send(method, params));
        if let Err(error) = result {
            self.error = Some(format!("Browser input failed: {error:#}"));
        }
    }
    fn popup_input(&mut self, target: &Target, method: &str, mut params: Value) {
        if !self.popup_input_ready()
            || self
                .browser
                .as_ref()
                .is_none_or(|browser| browser.popups.target.as_ref() != Some(target))
        {
            return;
        }
        let result = (|| -> Result<()> {
            let browser = self.browser.as_ref().context("The browser disconnected")?;
            ensure!(
                self.popup_input_ready(),
                "The browser page viewport is changing"
            );
            ensure!(
                browser.popups.target.as_ref() == Some(target),
                "The browser page changed before input was delivered"
            );
            params["popupId"] = json!(target.popup_id);
            params["target"] = serde_json::to_value(target)?;
            browser.client.send(method, params)?;
            Ok(())
        })();
        if let Err(error) = result {
            self.error = Some(format!("Browser input failed: {error:#}"));
        }
    }
    fn popup_pointer(
        &mut self,
        target: &Target,
        phase: &str,
        position: Point<Pixels>,
        button: Option<MouseButton>,
        clicks: usize,
        modifiers: gpui::Modifiers,
    ) {
        if let Some(button) = button {
            if phase == "down" {
                if !self.popup_input_ready() {
                    return;
                }
                self.popup_buttons.insert(button, target.clone());
            } else if phase == "up" && self.popup_buttons.remove(&button).as_ref() != Some(target) {
                return;
            }
        }
        let position = position - self.popup_bounds.get().origin;
        let button = match button {
            Some(MouseButton::Middle) => "middle",
            Some(MouseButton::Right) => "right",
            _ => "left",
        };
        self.popup_input(target, "pointer", json!({"phase":phase,"x":f64::from(position.x),"y":f64::from(position.y),"button":button,"clickCount":clicks.clamp(1,3),"shift":modifiers.shift,"ctrl":modifiers.control,"alt":modifiers.alt,"meta":modifiers.platform}));
    }
    pub(super) fn popup_list_panel(&self, cx: &mut Context<Self>) -> gpui::Div {
        let p = self.palette();
        let mut view = div()
            .absolute()
            .top(px(66.))
            .right_4()
            .w(px(300.))
            .max_w_full()
            .max_h(px(340.))
            .occlude()
            .p_3()
            .bg(rgb(p.panel))
            .border_1()
            .border_color(rgb(p.border))
            .rounded_lg()
            .flex()
            .flex_col()
            .gap_2()
            .child(
                div().flex().justify_between().child("Browser pages").child(
                    self.button("close-popup-list", "Close", false)
                        .on_click(cx.listener(|editor, _, _, cx| {
                            editor.popup_switcher = false;
                            cx.notify();
                        })),
                ),
            );
        if let Some(browser) = &self.browser {
            view = view.child(
                div()
                    .id("retained-popup-list")
                    .min_h_0()
                    .overflow_y_scroll()
                    .flex()
                    .flex_col()
                    .children(browser.popups.records.iter().filter(|page| page.ready).map(
                        |page| {
                            let id = page.id.clone();
                            let title = if page.title.is_empty() {
                                page.uri.clone()
                            } else {
                                page.title.clone()
                            };
                            self.button(format!("retained-popup-{id}"), title, false)
                                .block_mouse_except_scroll()
                                .max_w_full()
                                .overflow_hidden()
                                .on_click(cx.listener(move |editor, _, _, cx| {
                                    editor.popup_switcher = false;
                                    editor.popup_control("popup_select", json!({"popupId":id}), cx);
                                }))
                        },
                    )),
            );
        }
        view
    }
    pub(super) fn popup_overlay(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> gpui::Stateful<gpui::Div> {
        let browser = self.browser.as_ref().expect("A popup requires its browser");
        let popup = browser.popups.selected().expect("A popup must be selected");
        let target = browser.popups.target.as_ref().unwrap().clone();
        let presentation = browser.popup_presentation();
        let p = self.palette();
        let store = self.popup_bounds.clone();
        let scale_store = self.popup_scale.clone();
        let weak = cx.weak_entity();
        let input = (self.browser_focused(window) && self.browser_text.enabled())
            .then(|| (self.focus.clone(), cx.entity()));
        let errors = weak.clone();
        let board = canvas(
            move |bounds, window, cx| {
                store.set(bounds);
                let weak = weak.clone();
                let scale = f64::from(window.scale_factor());
                scale_store.set(scale);
                window.defer(cx, move |_, cx| {
                    let _ = weak.update(cx, |editor, cx| {
                        if let Some(browser) = &mut editor.browser
                            && browser.ready
                            && let Err(error) = browser.popups.resize(
                                &browser.client,
                                f64::from(bounds.size.width),
                                f64::from(bounds.size.height),
                                scale,
                            )
                        {
                            editor.error = Some(format!("Browser page resize failed: {error:#}"));
                            cx.notify();
                        }
                    });
                });
            },
            move |bounds, _, window, cx| {
                window.paint_quad(fill(bounds, rgb(0xffffff)));
                if let Some((focus, entity)) = &input {
                    window.handle_input(
                        focus,
                        gpui::ElementInputHandler::new(bounds, entity.clone()),
                        cx,
                    );
                }
                if let Err(error) = presentation
                    .paint(bounds, window)
                    .and(presentation.acknowledge())
                {
                    let errors = errors.clone();
                    cx.defer(move |cx| {
                        let _ = errors.update(cx, |editor, cx| {
                            editor.error = Some(format!("Browser page drawing failed: {error:#}"));
                            cx.notify();
                        });
                    });
                }
            },
        )
        .size_full();
        let body_target = target.clone();
        let mut body = div()
            .id("popup-body")
            .debug_selector(|| "popup-body".into())
            .min_h_0()
            .flex_1()
            .relative()
            .on_mouse_move(cx.listener(move |editor, event: &MouseMoveEvent, _, _| {
                editor.popup_pointer(
                    &body_target,
                    "move",
                    event.position,
                    None,
                    1,
                    event.modifiers,
                )
            }));
        for button in [MouseButton::Left, MouseButton::Middle, MouseButton::Right] {
            let down = target.clone();
            let up = target.clone();
            let out = target.clone();
            body = body
                .on_mouse_down(
                    button,
                    cx.listener(move |editor, event: &MouseDownEvent, window, cx| {
                        editor.focus.focus(window, cx);
                        editor.popup_pointer(
                            &down,
                            "down",
                            event.position,
                            Some(event.button),
                            event.click_count,
                            event.modifiers,
                        );
                        cx.stop_propagation();
                    }),
                )
                .on_mouse_up(
                    button,
                    cx.listener(move |editor, event: &MouseUpEvent, _, cx| {
                        editor.popup_pointer(
                            &up,
                            "up",
                            event.position,
                            Some(event.button),
                            1,
                            event.modifiers,
                        );
                        cx.stop_propagation();
                    }),
                )
                .on_mouse_up_out(
                    button,
                    cx.listener(move |editor, event: &MouseUpEvent, _, _| {
                        // A header release must still reach its own click handler.
                        editor.popup_pointer(
                            &out,
                            "up",
                            event.position,
                            Some(event.button),
                            1,
                            event.modifiers,
                        );
                    }),
                );
        }
        let wheel = target.clone();
        body=body.on_scroll_wheel(cx.listener(move |editor,event:&ScrollWheelEvent,_,cx|{let pos=event.position-editor.popup_bounds.get().origin;let delta=event.delta.pixel_delta(px(20.));editor.popup_input(&wheel,"scroll",json!({"x":f64::from(pos.x),"y":f64::from(pos.y),"deltaX":-f64::from(delta.x),"deltaY":-f64::from(delta.y),"shift":event.modifiers.shift,"ctrl":event.modifiers.control,"alt":event.modifiers.alt,"meta":event.modifiers.platform}));cx.stop_propagation();})).child(board);
        let selected_id = popup.id.clone();
        let mut header = div()
            .flex_shrink_0()
            .p_2()
            .bg(rgb(p.panel))
            .border_b_1()
            .border_color(rgb(p.border))
            .flex()
            .flex_col()
            .gap_1()
            .child(
                div()
                    .flex()
                    .gap_2()
                    .items_center()
                    .child(
                        self.button("popup-canvas", "Canvas", false)
                            .debug_selector(|| "popup-canvas".into())
                            .on_click(cx.listener(|editor, _, _, cx| {
                                editor.popup_control("popup_select", json!({"popupId":null}), cx)
                            })),
                    )
                    .child(
                        self.button(
                            "popup-pages",
                            format!("Pages ({})", browser.popups.records.len()),
                            self.popup_switcher,
                        )
                        .debug_selector(|| "popup-pages".into())
                        .on_click(cx.listener(|editor, _, _, cx| {
                            editor.popup_switcher = !editor.popup_switcher;
                            cx.notify();
                        })),
                    )
                    .when(self.browser_downloads.rows().next().is_some(), |row| {
                        row.child(
                            self.button(
                                "popup-downloads",
                                "Downloads",
                                self.browser_downloads.open,
                            )
                            .debug_selector(|| "popup-downloads".into())
                            .on_click(cx.listener(
                                |editor, _, _, cx| {
                                    editor.browser_downloads.open = !editor.browser_downloads.open;
                                    cx.notify();
                                },
                            )),
                        )
                    })
                    .child(div().flex_1())
                    .child(
                        self.button("popup-close", "Close", false)
                            .debug_selector(|| "popup-close".into())
                            .on_click(cx.listener(move |editor, _, _, cx| {
                                editor.popup_control(
                                    "popup_close",
                                    json!({"popupId":selected_id}),
                                    cx,
                                )
                            })),
                    ),
            )
            .child(div().truncate().child(if popup.title.is_empty() {
                "Untitled page".to_owned()
            } else {
                popup.title.clone()
            }))
            .child(div().text_sm().truncate().child(popup.uri.clone()));
        if let Some(error) = &self.error {
            header = header.child(
                div()
                    .flex()
                    .gap_2()
                    .items_center()
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .text_sm()
                            .truncate()
                            .child(error.clone()),
                    )
                    .child(
                        self.button("popup-dismiss-error", "Dismiss", false)
                            .debug_selector(|| "popup-dismiss-error".into())
                            .on_click(cx.listener(|editor, _, _, cx| {
                                editor.error = None;
                                cx.notify();
                            })),
                    ),
            );
        }
        if self.popup_switcher {
            header = header.child(
                div()
                    .id("popup-page-list")
                    .debug_selector(|| "popup-page-list".into())
                    .max_h(px(160.))
                    .overflow_y_scroll()
                    .flex()
                    .flex_col()
                    .children(browser.popups.records.iter().map(|page| {
                        let id = page.id.clone();
                        let label = if page.title.is_empty() {
                            page.uri.clone()
                        } else {
                            page.title.clone()
                        };
                        self.button(format!("popup-select-{id}"), label, page.id == popup.id)
                            .block_mouse_except_scroll()
                            .max_w_full()
                            .overflow_hidden()
                            .on_click(cx.listener(move |editor, _, _, cx| {
                                editor.popup_switcher = false;
                                editor.popup_control("popup_select", json!({"popupId":id}), cx);
                            }))
                    })),
            );
        }
        div()
            .id("browser-popup")
            .debug_selector(|| "browser-popup".into())
            .absolute()
            .inset_0()
            .occlude()
            .bg(rgb(p.bg))
            .flex()
            .flex_col()
            .child(header)
            .child(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn update() -> Value {
        json!({"popups":[{"id":"12345678-1234-1234-1234-123456789abc","sourcePopupId":null,"title":"Related page","uri":"about:blank","ready":true,"navigationSerial":2}],"selectedPopupId":"12345678-1234-1234-1234-123456789abc","target":{"popupId":"12345678-1234-1234-1234-123456789abc","presentationSerial":3,"navigationSerial":2,"generation":1}})
    }
    #[test]
    fn popup_metadata_and_input_keep_explicit_selected_identity() {
        let parsed = Update::parse(update()).unwrap();
        let mut state = State {
            records: parsed.popups,
            generation: parsed.target.generation,
            target: Some(parsed.target.clone()),
            ..Default::default()
        };
        assert_eq!(state.selected().unwrap().title, "Related page");
        assert!(state.input(json!({"key":"x"}), None).is_err());
        let input = state
            .input(
                json!({"key":"x"}),
                state.target.as_ref().unwrap().popup_id.as_deref(),
            )
            .unwrap();
        assert_eq!(input["target"]["presentationSerial"], 3);
        state.target.as_mut().unwrap().presentation_serial = 5;
        assert_ne!(
            serde_json::from_value::<Target>(input["target"].clone()).unwrap(),
            *state.target.as_ref().unwrap()
        );
        for (field, value) in [
            ("title", json!("x".repeat(1025))),
            ("uri", json!("x".repeat(4097))),
            ("id", json!("invalid")),
            ("navigationSerial", json!(7)),
        ] {
            let mut value_update = update();
            value_update["popups"][0][field] = value;
            assert!(Update::parse(value_update).is_err());
        }
    }

    #[test]
    #[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
    fn native_related_page_body_input_dialogs_and_canvas_preserve_actual_views() {
        use crate::native_tests::{QuitOnDrop, Service, draw};
        use gpui::{
            AppContext, Entity, EntityInputHandler, Modifiers, TestAppContext, TestDispatcher,
            VisualTestContext,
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
                if cx.read_entity(editor, |e, _| condition(e)) {
                    return;
                }
                assert!(
                    start.elapsed() < Duration::from_secs(15),
                    "Timed out {label}; error {:?}; browser {:?}",
                    cx.read_entity(editor, |e, _| e.error.clone()),
                    cx.read_entity(editor, |e, _| e.browser.as_ref().map(|b| (
                        b.popups
                            .records
                            .iter()
                            .map(|p| (p.title.clone(), p.ready))
                            .collect::<Vec<_>>(),
                        b.popups.target.clone(),
                        b.popups.generation,
                        b.popup_image.is_some(),
                        e.ids()
                    )))
                );
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        fn click(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
            draw(cx, editor);
            let bounds = cx
                .debug_bounds(selector)
                .unwrap_or_else(|| panic!("Missing {selector}"));
            cx.simulate_click(bounds.center(), Modifiers::none());
        }
        fn page_pixel(e: &Editor, x: usize, y: usize) -> Option<[u8; 4]> {
            let image = e.browser.as_ref()?.popup_image.as_ref()?;
            let width = image.size(0).width.0 as usize;
            let scale = width as f64 / f64::from(e.popup_bounds.get().size.width);
            let offset = ((y as f64 * scale).floor() as usize * width
                + (x as f64 * scale).floor() as usize)
                * 4;
            image.as_bytes(0)?.get(offset..offset + 4)?.try_into().ok()
        }
        fn root_pixel(e: &Editor) -> Option<[u8; 4]> {
            let image = e.browser.as_ref()?.image.as_ref()?;
            let width = image.size(0).width.0 as usize;
            let scale = width as f64 / f64::from(e.bounds.get().size.width);
            let offset =
                ((350. * scale).floor() as usize * width + (450. * scale).floor() as usize) * 4;
            image.as_bytes(0)?.get(offset..offset + 4)?.try_into().ok()
        }
        let child = r#"<!doctype html><meta charset='utf-8'><title>Owned related page</title><style>html,body{margin:0;background:#0088cc;font:18px sans-serif}button,input{position:absolute;box-sizing:border-box;font:18px sans-serif}button{left:20px;top:20px;width:150px;height:44px}input{left:20px;top:90px;width:260px;height:40px}</style><button id='ask'>Confirm</button><input id='field' aria-label='Related value' value='original'><input style='top:220px' aria-label='Initially empty'><button style='top:150px' id='blob'>Download</button><script>blob.onclick=()=>{const a=document.createElement('a');a.download='related.txt';a.href=URL.createObjectURL(new Blob(['related bytes']));a.click()};ask.onclick=()=>{confirm('Related page confirmation');onbeforeunload=e=>{e.preventDefault();e.returnValue='pending'}};</script>"#;
        let html = format!(
            "<!doctype html><style>html,body{{margin:0;background:#112233}}button{{position:absolute;left:20px;top:20px;width:160px;height:44px}}</style><button onclick=\"const p=window.open('','related');p.document.write({});p.document.close()\">Open related page</button>",
            serde_json::to_string(child)
                .unwrap()
                .replace('&', "&amp;")
                .replace('"', "&quot;")
        );
        let service = Service::start();
        service.call("create_elements",json!({"elements":[{"id":"source","type":"iframe","x":300,"y":160,"width":160,"height":260,"customData":{"generationData":{"status":"done","html":html}}}]}));
        service.call("select", json!({"ids":[]}));
        service.call("set_active_embed", json!({"id":"source"}));
        service.call("save", json!({}));
        let platform = gpui_platform::current_platform(true);
        let mut app = TestAppContext::build_with_renderer(
            TestDispatcher::new(133),
            Some("native_related_pages"),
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
        wait(cx, &editor, "source iframe active", |e| {
            e.browser.as_ref().is_some_and(|b| {
                b.loaded()
                    && b.active_id.as_deref() == Some("source")
                    && root_pixel(e) == Some([51, 34, 17, 255])
                    && b.popups
                        .target
                        .as_ref()
                        .is_some_and(|t| t.generation == b.generation)
            })
        });
        let socket = service.socket.clone();
        let fullscreen = std::thread::spawn(move || {
            ipc::request(
                &socket,
                "embed_browser",
                json!({"id":"source","operation":"fullscreen","input":{"enabled":true}}),
            )
        });
        wait(cx, &editor, "source iframe fullscreen", |e| {
            fullscreen.is_finished() && e.browser_fullscreen.as_deref() == Some("source")
        });
        assert_eq!(
            fullscreen.join().unwrap().unwrap()["fullscreenId"],
            "source"
        );
        assert!(cx.update(|window, _| window.is_fullscreen()));
        cx.simulate_click(point(px(50.), px(40.)), Modifiers::none());
        wait(cx, &editor, "real source-created related page", |e| {
            e.browser.as_ref().is_some_and(|b| {
                b.popups
                    .selected()
                    .is_some_and(|p| p.title == "Owned related page")
                    && b.popup_image.is_some()
                    && b.popups
                        .target
                        .as_ref()
                        .is_some_and(|t| t.generation == b.popups.generation)
            })
        });
        wait(
            cx,
            &editor,
            "popup restores native canvas window mode",
            |e| e.browser_fullscreen.is_none(),
        );
        assert!(!cx.update(|window, _| window.is_fullscreen()));
        assert!(cx.debug_bounds("browser-popup").is_some());
        let popup_id = cx.read_entity(&editor, |e, _| {
            e.browser
                .as_ref()
                .unwrap()
                .popups
                .selected()
                .unwrap()
                .id
                .clone()
        });
        let body = cx.debug_bounds("popup-body").unwrap();
        assert!(body.top() > px(0.) && body.bottom() <= px(524.));
        assert_eq!(
            cx.read_entity(&editor, |e, _| page_pixel(e, 330, 180)),
            Some([204, 136, 0, 255])
        );
        draw(cx, &editor);
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            let directory = PathBuf::from(directory);
            std::fs::create_dir_all(&directory).unwrap();
            cx.update(|window, _| window.render_to_image().unwrap())
                .save(directory.join("related-page-476x524.png"))
                .unwrap();
        }
        let before = service.call("get_state", json!({}));
        cx.simulate_click(body.origin + point(px(90.), px(240.)), Modifiers::none());
        wait(
            cx,
            &editor,
            "initially empty child input accepts native IME",
            |e| e.browser_text.enabled(),
        );
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                assert!(e.accepts_text_input(window, cx));
                if e.browser_text.surrounding_text().is_none() {
                    assert!(e.text_for_range(0..0, &mut None, window, cx).is_none());
                    assert!(e.selected_text_range(false, window, cx).is_none());
                    assert!(e.text_length_utf16(window, cx).is_none());
                }
                e.replace_and_mark_text_in_range(None, "日本", Some(2..2), window, cx);
            })
        });
        wait(cx, &editor, "empty child input native preedit", |e| {
            e.browser_text.settled() && e.browser_text.composing()
        });
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                e.replace_text_in_range(None, "日本語𝄞", window, cx)
            })
        });
        wait(
            cx,
            &editor,
            "empty child input authoritative Unicode commit",
            |e| {
                e.browser_text.settled()
                    && !e.browser_text.composing()
                    && e.browser_text.surrounding_text() == Some("日本語𝄞")
            },
        );
        cx.simulate_click(body.origin + point(px(90.), px(110.)), Modifiers::none());
        wait(cx, &editor, "related input focus", |e| {
            e.browser_text.enabled()
        });
        cx.simulate_keystrokes("ctrl-a");
        wait(cx, &editor, "selected child input", |e| {
            e.browser_text.settled() && e.browser_text.selected_range() == Some(0..8)
        });
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                e.replace_and_mark_text_in_range(None, "日本", Some(2..2), window, cx)
            })
        });
        wait(cx, &editor, "related preedit", |e| {
            e.browser_text.settled() && e.browser_text.composing()
        });
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                e.replace_text_in_range(None, "日本語𝄞", window, cx)
            })
        });
        wait(cx, &editor, "related Unicode commit", |e| {
            e.browser_text.settled()
                && !e.browser_text.composing()
                && e.browser_text.selected_range() == Some(5..5)
        });
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                assert_eq!(
                    e.text_for_range(0..5, &mut None, window, cx).as_deref(),
                    Some("日本語𝄞")
                )
            })
        });
        let socket = service.socket.clone();
        let id = popup_id.clone();
        let inspect = std::thread::spawn(move || {
            ipc::request(
                &socket,
                "embed_browser",
                json!({"popupId":id,"operation":"inspect"}),
            )
        });
        wait(cx, &editor, "agent child inspect", |_| {
            inspect.is_finished()
        });
        let inspect = inspect.join().unwrap().unwrap();
        assert_eq!(inspect["title"], "Owned related page");
        assert_eq!(
            inspect["viewport"]["height"].as_f64().unwrap(),
            f64::from(body.size.height)
        );
        let body = cx.debug_bounds("popup-body").unwrap();
        cx.simulate_click(body.origin + point(px(70.), px(170.)), Modifiers::none());
        wait(cx, &editor, "related download above popup", |e| {
            e.browser_downloads.open
                && e.browser_downloads
                    .rows()
                    .any(|download| download.status == browser_downloads::Status::Requested)
        });
        assert!(
            cx.debug_bounds("browser-downloads").is_some()
                && cx.debug_bounds("popup-downloads").is_some()
        );
        assert!(!cx.did_prompt_for_new_path());
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            let directory = PathBuf::from(directory);
            std::fs::create_dir_all(&directory).unwrap();
            cx.update(|window, _| window.render_to_image().unwrap())
                .save(directory.join("related-downloads-476x524.png"))
                .unwrap();
        }
        click(cx, &editor, "download-cancel");
        wait(cx, &editor, "related transfer cancelled", |e| {
            e.browser_downloads
                .rows()
                .any(|download| download.status == browser_downloads::Status::Cancelled)
        });
        assert!(cx.read_entity(&editor, |e, _| {
            e.browser.as_ref().unwrap().popups.selected().is_some()
        }));
        click(cx, &editor, "popup-downloads");
        draw(cx, &editor);
        assert!(cx.debug_bounds("browser-downloads").is_none());
        click(cx, &editor, "popup-canvas");
        wait(cx, &editor, "retained canvas", |e| {
            e.browser
                .as_ref()
                .is_some_and(|b| b.popups.selected().is_none() && b.image.is_some())
        });
        assert!(cx.debug_bounds("browser-popup").is_none());
        assert!(cx.read_entity(&editor, |e, _| e.browser_fullscreen.is_none()));
        assert!(!cx.update(|window, _| window.is_fullscreen()));
        let socket = service.socket.clone();
        let id = popup_id.clone();
        let select = std::thread::spawn(move || {
            ipc::request(
                &socket,
                "browser_popup",
                json!({"action":"select","popupId":id}),
            )
        });
        wait(cx, &editor, "same child retained", |e| {
            select.is_finished()
                && e.popup_presented()
                && e.browser.as_ref().is_some_and(|b| b.popup_image.is_some())
        });
        assert_eq!(select.join().unwrap().unwrap()["selectedPopupId"], popup_id);
        click(cx, &editor, "popup-pages");
        draw(cx, &editor);
        assert!(cx.debug_bounds("popup-page-list").is_some());
        click(cx, &editor, "popup-pages");
        wait(cx, &editor, "restored measured child viewport", |e| {
            e.browser.as_ref().is_some_and(|b| {
                b.popup_image.is_some()
                    && b.popups
                        .target
                        .as_ref()
                        .is_some_and(|target| target.generation == b.popups.generation)
            })
        });
        let body = cx.debug_bounds("popup-body").unwrap();
        cx.simulate_click(body.origin + point(px(60.), px(40.)), Modifiers::none());
        wait(
            cx,
            &editor,
            "escaped child confirm above popup",
            |e| matches!(&e.dialog,Some(Dialog::Browser(open))if open.record.kind==browser_dialogs::Kind::Confirm&&open.record.popup_id.as_deref()==Some(&popup_id)),
        );
        assert!(
            cx.debug_bounds("browser-popup").is_some()
                && cx.debug_bounds("browser-dialog").is_some()
        );
        click(cx, &editor, "browser-dialog-cancel");
        wait(cx, &editor, "child confirm complete", |e| {
            e.dialog.is_none()
        });
        let native_form = cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.start_property("link", json!("native draft"), vec![], cx);
                let Some(Dialog::Property { input, .. }) = &e.dialog else {
                    panic!("Expected form")
                };
                input.clone()
            })
        });
        draw(cx, &editor);
        let socket = service.socket.clone();
        let id = popup_id.clone();
        let close = std::thread::spawn(move || {
            ipc::request(
                &socket,
                "browser_popup",
                json!({"action":"close","popupId":id}),
            )
        });
        wait(
            cx,
            &editor,
            "close requested while native form remains",
            |_| close.is_finished(),
        );
        assert_eq!(close.join().unwrap().unwrap()["requested"], true);
        // Before-unload queues behind, rather than replacing, the native form.
        for _ in 0..4 {
            cx.run_until_parked();
            draw(cx, &editor);
            std::thread::sleep(Duration::from_millis(5));
        }
        cx.read_entity(&editor, |e, cx| {
            assert!(matches!(&e.dialog,Some(Dialog::Property{input,..})if input==&native_form));
            assert_eq!(native_form.read(cx).content.as_ref(), "native draft");
        });
        cx.update(|w, cx| editor.update(cx, |e, cx| e.cancel_dialog(w, cx)));
        wait(
            cx,
            &editor,
            "before unload native decision",
            |e| matches!(&e.dialog,Some(Dialog::Browser(open))if open.record.kind==browser_dialogs::Kind::BeforeUnload),
        );
        click(cx, &editor, "browser-dialog-cancel");
        wait(cx, &editor, "Stay preserves child", |e| {
            e.dialog.is_none()
                && e.browser
                    .as_ref()
                    .is_some_and(|b| b.popups.selected().is_some())
        });
        let body = cx.debug_bounds("popup-body").unwrap();
        cx.simulate_click(body.origin + point(px(90.), px(110.)), Modifiers::none());
        wait(cx, &editor, "retained edited field after Stay", |e| {
            e.browser_text.enabled()
                && e.browser_text.settled()
                && e.browser_text.surrounding_text() == Some("日本語𝄞")
        });
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                assert_eq!(
                    e.text_for_range(0..5, &mut None, window, cx).as_deref(),
                    Some("日本語𝄞")
                )
            })
        });
        click(cx, &editor, "popup-close");
        wait(
            cx,
            &editor,
            "second close confirmation",
            |e| matches!(&e.dialog,Some(Dialog::Browser(open))if open.record.kind==browser_dialogs::Kind::BeforeUnload),
        );
        click(cx, &editor, "browser-dialog-ok");
        wait(cx, &editor, "Leave removes only child", |e| {
            e.dialog.is_none()
                && e.browser
                    .as_ref()
                    .is_some_and(|b| b.popups.records.is_empty() && b.loaded())
        });
        let after = service.call("get_state", json!({}));
        for field in ["document", "dirty", "canUndo", "canRedo", "revision"] {
            assert_eq!(
                after[field], before[field],
                "Related browser operation changed {field}"
            );
        }
        assert!(
            cx.read_entity(&editor, |e, _| e.error.is_none()),
            "Unexpected native error: {:?}",
            cx.read_entity(&editor, |e, _| e.error.clone())
        );
    }
}
