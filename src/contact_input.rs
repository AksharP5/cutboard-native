use crate::Editor;
use gpui::{Context, Subscription, TouchEvent, TouchId, TouchPhase, TouchSource, Window};
use serde_json::{Value, json};

struct Contact {
    id: TouchId,
    pointer_id: u64,
    source: TouchSource,
    started: Value,
    text: bool,
}

pub(super) struct State {
    live: Vec<Contact>,
    next_id: u64,
    _activation: Subscription,
}

impl State {
    pub(super) fn new(window: &mut Window, cx: &mut Context<Editor>) -> Self {
        let activation = cx.observe_window_activation(window, |editor, window, cx| {
            editor.release_space();
            // Excalidraw resolves a missing pointer-up when focus returns.
            if window.is_window_active() {
                editor.finish_contacts();
                cx.notify();
            }
        });
        Self {
            live: Vec::new(),
            next_id: 0,
            _activation: activation,
        }
    }

    pub(super) fn active(&self) -> bool {
        !self.live.is_empty()
    }

    pub(super) fn forget(&mut self) {
        self.live.clear();
    }
}

impl Editor {
    fn contact_blocked(&self, source: TouchSource) -> bool {
        (source == TouchSource::Pen
            && (!self.freehand_input() || self.space || self.interface("viewMode")))
            || self.dialog.is_some()
            || self.popup_presented()
            || self.snapshot.as_ref().is_some_and(|snapshot| {
                snapshot.ui["activeEmbedId"].is_string()
                    || snapshot.ui["chartDialog"].is_object()
                    || snapshot.ui["commandPaletteOpen"] == true
            })
    }

    fn contact_params(&self, pointer_id: u64, event: &TouchEvent, phase: &str) -> Value {
        let position = event.position - self.bounds.get().origin;
        let mut params = json!({
            "phase":phase, "pointerType":match event.source { TouchSource::Pen => "pen", TouchSource::Touch => "touch" }, "pointerId":pointer_id,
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

    pub(super) fn finish_contacts(&mut self) {
        if !self.contacts.active() {
            return;
        }
        let finish_text = self.contacts.live.iter().any(|contact| contact.text)
            && !matches!(self.dialog, Some(crate::Dialog::Text { .. }));
        for mut contact in std::mem::take(&mut self.contacts.live) {
            contact.started["phase"] = json!("cancel");
            self.client.send("ui.pointer", contact.started);
        }
        // Full retirement dismisses pending handoffs; device cancellation below
        // instead delivers the source's text editor request.
        if finish_text {
            self.client.send("finalize", json!({}));
        }
        self.drawing = false;
        self.latest_moves = false;
        self.invalidate_text_requests();
    }

    pub(super) fn sync_contacts(&mut self) {
        if self
            .contacts
            .live
            .iter()
            .any(|contact| self.contact_blocked(contact.source))
        {
            self.finish_contacts();
        }
    }

    pub(super) fn raw_contact(
        &mut self,
        event: &TouchEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if event.phase == TouchPhase::Started {
            if self.contact_blocked(event.source) {
                return false;
            }
            if self
                .contacts
                .live
                .iter()
                .any(|contact| contact.id == event.id)
            {
                return true;
            }
            let Some(pointer_id) = self
                .contacts
                .next_id
                .checked_add(1)
                .filter(|id| *id <= 9_007_199_254_740_991)
            else {
                self.error = Some("Contact IDs exhausted. Reopen this window.".into());
                cx.notify();
                return true;
            };
            self.contacts.next_id = pointer_id;
            // A missing pen-up is resolved by the next pen-down in the source.
            if event.source == TouchSource::Pen
                && self
                    .contacts
                    .live
                    .iter()
                    .all(|contact| contact.source == TouchSource::Pen)
            {
                self.contacts.live.clear();
            }
            let params = self.contact_params(pointer_id, event, "down");
            let contact = Contact {
                id: event.id,
                pointer_id,
                source: event.source,
                started: params.clone(),
                text: event.source == TouchSource::Touch
                    && self
                        .pending_tool
                        .as_ref()
                        .map_or_else(|| self.tool() == "text", |tool| tool.name == "text"),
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
            self.pan = None;
            self.pinch = None;
            if event.source == TouchSource::Touch {
                self.pending_text = true;
                self.client
                    .send_with_context("ui.pointer", params, self.text_request);
            } else {
                self.client.send("ui.pointer", params);
            }
            self.contacts.live.push(contact);
            cx.notify();
            return true;
        }
        let Some(index) = self
            .contacts
            .live
            .iter()
            .position(|contact| contact.id == event.id && contact.source == event.source)
        else {
            return false;
        };
        if self.contact_blocked(event.source) {
            self.finish_contacts();
            cx.notify();
            return true;
        }
        self.canvas_pointer = Some(event.position);
        self.pointer = self.world(event.position);
        if event.phase == TouchPhase::Moved {
            let contact = &self.contacts.live[index];
            self.client.send_sampled_pointer_move(self.contact_params(
                contact.pointer_id,
                event,
                "move",
            ));
            return true;
        }
        let contact = self.contacts.live.remove(index);
        let phase = if event.phase == TouchPhase::Ended {
            "up"
        } else {
            "cancel"
        };
        let params = self.contact_params(contact.pointer_id, event, phase);
        if event.source == TouchSource::Touch {
            self.pending_text = true;
            self.pending_text_up = true;
            self.client
                .send_with_context("ui.pointer", params, self.text_request);
        } else {
            self.client.send("ui.pointer", params);
        }
        self.drawing = self.contacts.active();
        self.latest_moves = false;
        cx.notify();
        true
    }
}
