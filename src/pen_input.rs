use crate::Editor;
use gpui::{Context, Subscription, TouchEvent, TouchId, TouchPhase, TouchSource, Window};
use serde_json::{Value, json};

struct Contact {
    id: TouchId,
    pointer_id: u64,
    started: TouchEvent,
}

pub(super) struct State {
    contact: Option<Contact>,
    next_id: u64,
    _activation: Subscription,
}

impl State {
    pub(super) fn new(window: &mut Window, cx: &mut Context<Editor>) -> Self {
        let activation = cx.observe_window_activation(window, |editor, window, cx| {
            // Excalidraw resolves a missing pointer-up when focus returns.
            if window.is_window_active() {
                editor.finish_pen_contact();
                cx.notify();
            }
        });
        Self {
            contact: None,
            next_id: 0,
            _activation: activation,
        }
    }

    pub(super) fn active(&self) -> bool {
        self.contact.is_some()
    }

    pub(super) fn forget(&mut self) {
        self.contact = None;
    }
}

impl Editor {
    fn pen_blocked(&self) -> bool {
        !self.freehand_input()
            || self.space
            || self.dialog.is_some()
            || self.interface("viewMode")
            || self.popup_presented()
            || self.snapshot.as_ref().is_some_and(|snapshot| {
                snapshot.ui["activeEmbedId"].is_string()
                    || snapshot.ui["chartDialog"].is_object()
                    || snapshot.ui["commandPaletteOpen"] == true
            })
    }

    fn pen_params(&self, pointer_id: u64, event: &TouchEvent, phase: &str) -> Value {
        let position = event.position - self.bounds.get().origin;
        let mut params = json!({
            "phase":phase, "pointerType":"pen", "pointerId":pointer_id,
            "coordinateSpace":"viewport", "x":f64::from(position.x), "y":f64::from(position.y),
            "button":0, "shift":event.modifiers.shift, "alt":event.modifiers.alt,
            "ctrl":event.modifiers.control || event.modifiers.platform,
        });
        if let Some(force) = event.force {
            params["pressure"] = json!(force);
        }
        if let Some(timestamp) = event.timestamp {
            params["timeStamp"] = json!(timestamp.as_secs_f64() * 1000.);
        }
        params
    }

    pub(super) fn finish_pen_contact(&mut self) {
        let Some(contact) = self.pen.contact.take() else {
            return;
        };
        self.client.send(
            "ui.pointer",
            self.pen_params(contact.pointer_id, &contact.started, "cancel"),
        );
        self.drawing = false;
        self.latest_moves = false;
    }

    pub(super) fn sync_pen_contact(&mut self) {
        if self.pen.active() && self.pen_blocked() {
            self.finish_pen_contact();
        }
    }

    pub(super) fn raw_pen(
        &mut self,
        event: &TouchEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if event.source != TouchSource::Pen {
            return false;
        }
        if event.phase == TouchPhase::Started {
            if self.pen_blocked() {
                return false;
            }
            let Some(pointer_id) = self
                .pen
                .next_id
                .checked_add(1)
                .filter(|id| *id <= 9_007_199_254_740_991)
            else {
                self.error = Some("Pen contact IDs exhausted. Reopen this window.".into());
                cx.notify();
                return true;
            };
            self.pen.next_id = pointer_id;
            let contact = Contact {
                id: event.id,
                pointer_id,
                started: event.clone(),
            };
            self.error = None;
            self.menu = false;
            self.projects.open = false;
            self.context_menu = None;
            self.context_request = self.context_request.wrapping_add(1);
            self.cursor_hint.dismiss();
            self.focus.focus(window, cx);
            self.canvas_pointer = Some(event.position);
            self.pointer = self.world(event.position);
            self.invalidate_text_requests();
            self.drawing = true;
            self.latest_moves = false;
            self.client
                .send("ui.pointer", self.pen_params(pointer_id, event, "down"));
            self.pen.contact = Some(contact);
            cx.notify();
            return true;
        }
        if self
            .pen
            .contact
            .as_ref()
            .is_none_or(|contact| contact.id != event.id)
        {
            return false;
        }
        if self.pen_blocked() {
            self.finish_pen_contact();
            cx.notify();
            return true;
        }
        self.canvas_pointer = Some(event.position);
        self.pointer = self.world(event.position);
        if event.phase == TouchPhase::Moved {
            let contact = self.pen.contact.as_ref().unwrap();
            self.client.send_sampled_pointer_move(self.pen_params(
                contact.pointer_id,
                event,
                "move",
            ));
            return true;
        }
        let contact = self.pen.contact.take().unwrap();
        let phase = if event.phase == TouchPhase::Ended {
            "up"
        } else {
            "cancel"
        };
        self.client.send(
            "ui.pointer",
            self.pen_params(contact.pointer_id, event, phase),
        );
        self.drawing = false;
        self.latest_moves = false;
        cx.notify();
        true
    }
}
