use super::*;

pub(super) struct Request {
    id: String,
    engine_pid: u32,
    revision: Option<u64>,
}

#[derive(Default)]
pub(super) struct WindowState {
    source: Option<bool>,
    restore: Option<bool>,
}

impl WindowState {
    fn sync(&mut self, active: bool, source: Option<bool>, window: &mut Window) {
        let mut desired = None;
        if let Some(source) = source {
            let changed = self.source.map_or(source, |previous| previous != source);
            self.source = Some(source);
            if changed {
                if self.restore.is_some() {
                    self.restore = Some(source);
                } else {
                    desired = Some(source);
                }
            }
        }
        if active {
            if self.restore.is_none() {
                self.restore = Some(desired.unwrap_or_else(|| window.is_fullscreen()));
            }
            desired = Some(true);
        } else if let Some(restore) = self.restore.take() {
            desired = Some(restore);
        }
        if let Some(desired) = desired
            && window.is_fullscreen() != desired
        {
            window.toggle_fullscreen();
        }
    }
}

impl Editor {
    pub(super) fn request_browser_fullscreen(&mut self, id: String) {
        let Some(engine_pid) = self.snapshot.as_ref().map(|state| state.engine_pid) else {
            return;
        };
        self.browser_fullscreen_request = Some(Request {
            id: id.clone(),
            engine_pid,
            revision: None,
        });
        self.client.send_with_context(
            "ui.embed_fullscreen",
            json!({"id":id}),
            u64::from(engine_pid),
        );
    }

    pub(super) fn browser_fullscreen_result(&mut self, value: &Value, context: Option<u64>) {
        if let Some(request) = &mut self.browser_fullscreen_request
            && context == Some(u64::from(request.engine_pid))
            && value["browserFullscreen"]["id"] == request.id
        {
            request.revision = value["revision"].as_u64();
        }
    }

    pub(super) fn dispatch_fullscreen_request(&mut self) {
        let Some(request) = &self.browser_fullscreen_request else {
            return;
        };
        let Some(state) = &self.snapshot else {
            return;
        };
        if state.engine_pid != request.engine_pid {
            self.browser_fullscreen_request = None;
            return;
        }
        let Some(revision) = request.revision else {
            return;
        };
        if state.revision < revision {
            return;
        }
        if state.ui["activeEmbedId"] != request.id {
            self.browser_fullscreen_request = None;
            self.error = Some("The embed changed before fullscreen started".into());
            return;
        }
        if self.browser.as_ref().is_some_and(|browser| {
            browser.loaded() && browser.active_id.as_deref() == Some(&request.id)
        }) {
            let request = self
                .browser_fullscreen_request
                .take()
                .expect("Fullscreen request was ready");
            self.send_browser("fullscreen", json!({"id":request.id,"enabled":true}));
        }
    }

    pub(super) fn sync_browser_fullscreen(&mut self, window: &mut Window) {
        if let Some(id) = self.browser_fullscreen.as_deref()
            && (!self.browser.as_ref().is_some_and(|browser| {
                browser.loaded() && browser.active_id.as_deref() == Some(id)
            }) || !self
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["activeEmbedId"] == id)
                || self.dialog.is_some()
                || self
                    .browser
                    .as_ref()
                    .is_some_and(|browser| browser.popups.selected().is_some()))
        {
            self.send_browser("fullscreen", json!({"id":id,"enabled":false}));
            self.browser_fullscreen = None;
        }
        let source = self
            .snapshot
            .as_ref()
            .and_then(|state| state.ui["fullscreen"].as_bool());
        self.browser_window_state
            .sync(self.browser_fullscreen.is_some(), source, window);
    }

    pub(super) fn fullscreen_browser_view(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> gpui::Stateful<gpui::Div> {
        let presentation = self.browser.as_ref().map(embeds::Browser::presentation);
        let input = (self.browser_focused(window) && self.browser_text.enabled())
            .then(|| (self.focus.clone(), cx.entity()));
        let store = self.bounds.clone();
        let weak = cx.weak_entity();
        let board = canvas(
            move |bounds, _, _| {
                store.set(bounds);
            },
            move |bounds, _, window, cx| {
                window.paint_quad(fill(bounds, rgb(0)));
                if let Some((focus, entity)) = &input {
                    window.handle_input(
                        focus,
                        gpui::ElementInputHandler::new(bounds, entity.clone()),
                        cx,
                    );
                }
                if let Some(presentation) = &presentation {
                    let result = presentation
                        .paint(bounds, window)
                        .and(presentation.acknowledge());
                    if let Err(error) = result {
                        let message = format!("Fullscreen drawing failed: {error:#}");
                        let weak = weak.clone();
                        cx.defer(move |cx| {
                            let _ = weak.update(cx, |editor, cx| {
                                editor.error = Some(message);
                                cx.notify();
                            });
                        });
                    }
                }
            },
        )
        .size_full();
        let view = div().id("browser-fullscreen").debug_selector(|| "browser-fullscreen".into())
            .role(gpui::Role::Application).aria_label("Cutboard Native fullscreen content")
            .size_full().relative().bg(rgb(0)).track_focus(&self.focus).key_context("Canvas")
            .on_key_down(cx.listener(Self::key)).on_key_up(cx.listener(Self::key_up))
            .on_modifiers_changed(cx.listener(Self::modifiers_changed))
            .on_mouse_move(cx.listener(|editor, event: &MouseMoveEvent, _, _| {
                editor.fullscreen_pointer("move", event.position, None, 1, event.modifiers);
            }))
            .on_scroll_wheel(cx.listener(|editor, event: &ScrollWheelEvent, _, _| {
                let position = event.position - editor.bounds.get().origin;
                let delta = event.delta.pixel_delta(px(20.));
                editor.send_browser("scroll", json!({"x":f64::from(position.x),"y":f64::from(position.y),"deltaX":-f64::from(delta.x),"deltaY":-f64::from(delta.y),"shift":event.modifiers.shift,"ctrl":event.modifiers.control,"alt":event.modifiers.alt,"meta":event.modifiers.platform}));
            })).child(board);
        let view = [MouseButton::Left, MouseButton::Middle, MouseButton::Right]
            .into_iter()
            .fold(view, |view, button| {
                view.on_mouse_down(
                    button,
                    cx.listener(|editor, event: &MouseDownEvent, window, cx| {
                        editor.focus.focus(window, cx);
                        editor.fullscreen_pointer(
                            "down",
                            event.position,
                            Some(event.button),
                            event.click_count,
                            event.modifiers,
                        );
                    }),
                )
                .on_mouse_up(
                    button,
                    cx.listener(|editor, event: &MouseUpEvent, _, _| {
                        editor.fullscreen_pointer(
                            "up",
                            event.position,
                            Some(event.button),
                            1,
                            event.modifiers,
                        );
                    }),
                )
                .on_mouse_up_out(
                    button,
                    cx.listener(|editor, event: &MouseUpEvent, _, _| {
                        editor.fullscreen_pointer(
                            "up",
                            event.position,
                            Some(event.button),
                            1,
                            event.modifiers,
                        );
                    }),
                )
            });
        view.child(
            div().absolute().top_3().right_3().child(
                self.button("exit-browser-fullscreen", "Exit fullscreen", false)
                    .debug_selector(|| "exit-browser-fullscreen".into())
                    .bg(rgb(self.palette().panel))
                    .occlude()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(|_, _, _, cx| cx.stop_propagation()),
                    )
                    .on_mouse_up(
                        MouseButton::Left,
                        cx.listener(|_, _, _, cx| cx.stop_propagation()),
                    )
                    .on_click(cx.listener(|editor, _, _, cx| {
                        if let Some(id) = &editor.browser_fullscreen {
                            editor.send_browser("fullscreen", json!({"id":id,"enabled":false}));
                        }
                        cx.stop_propagation();
                    })),
            ),
        )
    }

    fn fullscreen_pointer(
        &mut self,
        phase: &str,
        position: Point<Pixels>,
        button: Option<MouseButton>,
        clicks: usize,
        modifiers: gpui::Modifiers,
    ) {
        let position = position - self.bounds.get().origin;
        let button = match button {
            Some(MouseButton::Middle) => "middle",
            Some(MouseButton::Right) => "right",
            _ => "left",
        };
        self.send_browser("pointer", json!({"phase":phase,"x":f64::from(position.x),"y":f64::from(position.y),"button":button,"clickCount":clicks.clamp(1, 3),"shift":modifiers.shift,"ctrl":modifiers.control,"alt":modifiers.alt,"meta":modifiers.platform}));
    }

    pub(super) fn key_up(
        &mut self,
        event: &gpui::KeyUpEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if event.keystroke.key == "space" {
            self.release_space();
        }
        if self.browser_focused(window) {
            let stroke = &event.keystroke;
            self.send_presented_input("key", json!({"phase":"up","key":stroke.key_char.as_deref().unwrap_or(&stroke.key),"shift":stroke.modifiers.shift,"ctrl":stroke.modifiers.control,"alt":stroke.modifiers.alt,"meta":stroke.modifiers.platform}));
            cx.stop_propagation();
            return;
        }
        if self.popup_presented() && self.dialog.is_none() {
            return;
        }
        if self.opacity_slider_key_up(event, cx) {
            cx.stop_propagation();
            return;
        }
        let stroke = &event.keystroke;
        if self.dialog.is_none()
            && self.focus.is_focused(window)
            && ["left", "right", "up", "down"].contains(&stroke.key.as_str())
        {
            self.client.send(
                "ui.key",
                json!({"key":stroke.key,"phase":"up","ctrl":stroke.modifiers.control||stroke.modifiers.platform,"alt":stroke.modifiers.alt,"shift":stroke.modifiers.shift}),
            );
        }
        if ["control", "ctrl", "alt"].contains(&event.keystroke.key.as_str()) {
            self.release_modifiers(event.keystroke.modifiers);
        }
    }

    pub(super) fn modifiers_changed(
        &mut self,
        event: &gpui::ModifiersChangedEvent,
        window: &mut Window,
        _: &mut Context<Self>,
    ) {
        if self.browser_focused(window) {
            for (key, released) in [
                ("Control", !event.modifiers.control),
                ("Alt", !event.modifiers.alt),
                ("Shift", !event.modifiers.shift),
                ("Meta", !event.modifiers.platform),
            ] {
                if released {
                    self.send_presented_input("key",json!({"phase":"up","key":key,"shift":event.modifiers.shift,"ctrl":event.modifiers.control,"alt":event.modifiers.alt,"meta":event.modifiers.platform}));
                }
            }
            return;
        }
        if self.popup_presented() && self.dialog.is_none() {
            return;
        }
        self.release_modifiers(event.modifiers);
    }
}
