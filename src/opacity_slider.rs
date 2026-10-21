use super::ipc::Snapshot;
use super::*;
use gpui::{Div, KeyUpEvent, Subscription, canvas, hsla, relative};

const CONTEXT_BIT: u64 = 1 << 63;

#[derive(Clone, Copy, PartialEq)]
enum Input {
    Pointer,
    Keyboard,
}

#[derive(Clone, Copy)]
enum Pending {
    Preview { context: u64, value: f64 },
    Commit { context: u64 },
}

impl Pending {
    fn matches(&self, method: &str, context: Option<u64>) -> bool {
        match self {
            Self::Preview { context: id, .. } => {
                method == "preview_opacity" && context == Some(*id)
            }
            Self::Commit { context: id } => method == "run_action" && context == Some(*id),
        }
    }
}

struct Draft {
    input: Input,
    preview_id: String,
    engine_pid: u32,
    revision: u64,
    selection: Vec<String>,
    context: Value,
    initial: f64,
    common: bool,
    value: f64,
    accepted: Option<f64>,
    pending: Option<Pending>,
    released: bool,
}

pub(super) struct State {
    focus: FocusHandle,
    bounds: Rc<Cell<Bounds<Pixels>>>,
    draft: Option<Draft>,
    serial: u64,
    _subscriptions: Vec<Subscription>,
}

impl State {
    pub(super) fn new(window: &mut Window, cx: &mut Context<Editor>) -> Self {
        let focus = cx.focus_handle();
        let blur = cx.on_blur(&focus, window, |editor, _, cx| {
            editor.cancel_opacity_slider();
            cx.notify();
        });
        let activation = cx.observe_window_activation(window, |editor, window, cx| {
            if !window.is_window_active() {
                editor.cancel_opacity_slider();
                cx.notify();
            }
        });
        Self {
            focus,
            bounds: Rc::new(Cell::new(Bounds::default())),
            draft: None,
            serial: 0,
            _subscriptions: vec![blur, activation],
        }
    }

    fn next_context(&mut self) -> u64 {
        self.serial = (self.serial.wrapping_add(1) & !CONTEXT_BIT).max(1);
        self.serial | CONTEXT_BIT
    }
}

fn source_value(editor: &Editor) -> (f64, bool) {
    let actions = editor
        .snapshot
        .as_ref()
        .map(|snapshot| &snapshot.ui["shapeActions"]);
    (
        actions
            .and_then(|actions| actions["opacityValue"].as_f64())
            .unwrap_or(100.)
            .clamp(0., 100.),
        actions.is_some_and(|actions| actions["opacityHasCommonValue"] == true),
    )
}

fn snapshot_context(snapshot: &Snapshot) -> Value {
    let ui = &snapshot.ui;
    json!([
        snapshot.file_path,
        ui["selectedIds"],
        ui["editingTextId"],
        ui["textSessionId"],
        ui["tool"],
        ui["zoom"],
        ui["scrollX"],
        ui["scrollY"],
        ui["width"],
        ui["height"],
        ui["scale"],
        ui["viewMode"],
        ui["shapeActions"]["visible"],
        ui["shapeActions"]["opacity"],
    ])
}

fn compatible(snapshot: &Snapshot, draft: &Draft) -> bool {
    if snapshot.engine_pid != draft.engine_pid
        || snapshot.ui["shapeActions"]["opacity"] != true
        || snapshot.ui["viewMode"] == true
        || snapshot_context(snapshot) != draft.context
    {
        return false;
    }
    if snapshot.revision <= draft.revision {
        return true;
    }
    let marker = &snapshot.ui["opacityPreview"];
    matches!(draft.pending, Some(Pending::Preview { value, .. })
        if marker["previewId"].as_str() == Some(draft.preview_id.as_str())
            && marker["opacity"].as_f64() == Some(value)
            && marker["revision"].as_u64() == Some(snapshot.revision))
}

fn current(editor: &Editor, draft: &Draft) -> bool {
    editor
        .snapshot
        .as_ref()
        .is_some_and(|snapshot| compatible(snapshot, draft))
}

fn slider_context(method: &str, context: Option<u64>) -> bool {
    matches!(method, "preview_opacity" | "run_action")
        && context.is_some_and(|context| context & CONTEXT_BIT != 0)
}

fn pointer_value(bounds: Bounds<Pixels>, position: Point<Pixels>) -> f64 {
    let width = f64::from(bounds.size.width);
    let position = f64::from(position.x - bounds.left()) - 8.;
    ((position / (width - 16.).max(1.)).clamp(0., 1.) * 10.).round() * 10.
}

fn range_key(key: &str) -> bool {
    matches!(
        key,
        "left" | "right" | "up" | "down" | "home" | "end" | "pageup" | "pagedown"
    )
}

impl Editor {
    pub(super) fn opacity_slider_hit(&self, position: Point<Pixels>) -> bool {
        self.shape_action("visible")
            && self.shape_action("opacity")
            && !self.interface("viewMode")
            && self.opacity_slider.bounds.get().contains(&position)
    }

    pub(super) fn cancel_opacity_slider(&mut self) {
        let Some(draft) = self.opacity_slider.draft.take() else {
            return;
        };
        if !matches!(draft.pending, Some(Pending::Commit { .. })) {
            let context = self.opacity_slider.next_context();
            self.client.send_with_context(
                "preview_opacity",
                json!({"previewId":draft.preview_id, "opacity":null}),
                context,
            );
        }
    }

    fn begin_opacity_slider(&mut self, input: Input) -> bool {
        if self.opacity_slider.draft.is_some() {
            return false;
        }
        let Some(snapshot) = &self.snapshot else {
            return false;
        };
        if !self.shape_action("opacity") || self.interface("viewMode") {
            return false;
        }
        let (initial, common) = source_value(self);
        let context = self.opacity_slider.next_context();
        self.opacity_slider.draft = Some(Draft {
            input,
            preview_id: format!(
                "native-opacity-{}-{}",
                std::process::id(),
                context & !CONTEXT_BIT
            ),
            engine_pid: snapshot.engine_pid,
            revision: snapshot.revision,
            selection: self.ids(),
            context: snapshot_context(snapshot),
            initial,
            common,
            value: initial,
            accepted: None,
            pending: None,
            released: false,
        });
        true
    }

    fn advance_opacity_slider(&mut self, cx: &mut Context<Self>) {
        let Some(draft) = self.opacity_slider.draft.as_ref() else {
            return;
        };
        if matches!(draft.pending, Some(Pending::Commit { .. })) {
            return;
        }
        if !current(self, draft) || draft.released && draft.common && draft.value == draft.initial {
            self.cancel_opacity_slider();
            cx.notify();
            return;
        }
        if draft.pending.is_some() {
            return;
        }
        if draft.accepted != Some(draft.value) {
            let value = draft.value;
            let params = json!({
                "previewId":draft.preview_id, "opacity":value,
                "expectedRevision":draft.revision, "expectedSelection":draft.selection,
            });
            let context = self.opacity_slider.next_context();
            self.opacity_slider.draft.as_mut().unwrap().pending =
                Some(Pending::Preview { context, value });
            self.client
                .send_with_context("preview_opacity", params, context);
        } else if draft.released {
            let params = json!({
                "name":"changeOpacity", "data":draft.value,
                "expectedRevision":draft.revision, "expectedSelection":draft.selection,
            });
            let context = self.opacity_slider.next_context();
            self.opacity_slider.draft.as_mut().unwrap().pending = Some(Pending::Commit { context });
            self.client.send_with_context("run_action", params, context);
        }
        cx.notify();
    }

    fn release_opacity_slider(&mut self, cx: &mut Context<Self>) {
        if let Some(draft) = self.opacity_slider.draft.as_mut() {
            draft.released = true;
        }
        self.advance_opacity_slider(cx);
    }

    pub(super) fn opacity_slider_snapshot(&mut self, snapshot: &Snapshot, cx: &mut Context<Self>) {
        if self.opacity_slider.draft.as_ref().is_some_and(|draft| {
            snapshot.engine_pid != draft.engine_pid
                || !matches!(draft.pending, Some(Pending::Commit { .. }))
                    && !compatible(snapshot, draft)
        }) {
            self.cancel_opacity_slider();
            cx.notify();
        }
    }

    pub(super) fn opacity_slider_result(
        &mut self,
        method: &str,
        value: &Value,
        context: Option<u64>,
        cx: &mut Context<Self>,
    ) {
        let Some(draft) = self.opacity_slider.draft.as_mut() else {
            return;
        };
        let Some(pending) = draft
            .pending
            .as_ref()
            .filter(|pending| pending.matches(method, context))
        else {
            return;
        };
        let Pending::Preview {
            value: requested, ..
        } = pending
        else {
            self.opacity_slider.draft = None;
            cx.notify();
            return;
        };
        let marker = &value["opacityPreview"];
        let revision = value["revision"].as_u64();
        if value["previewId"].as_str() != Some(draft.preview_id.as_str())
            || marker["previewId"].as_str() != Some(draft.preview_id.as_str())
            || marker["opacity"].as_f64() != Some(*requested)
            || marker["revision"].as_u64() != revision
            || revision.is_none_or(|revision| revision < draft.revision)
        {
            self.cancel_opacity_slider();
            self.error = Some("Opacity preview returned an invalid acknowledgement".into());
            cx.notify();
            return;
        }
        draft.revision = revision.unwrap();
        draft.accepted = Some(*requested);
        draft.pending = None;
        self.advance_opacity_slider(cx);
    }

    pub(super) fn opacity_slider_error(
        &mut self,
        method: &str,
        context: Option<u64>,
        code: Option<&str>,
    ) -> bool {
        if !slider_context(method, context) {
            return false;
        }
        let active = self.opacity_slider.draft.as_ref().is_some_and(|draft| {
            draft
                .pending
                .as_ref()
                .is_some_and(|pending| pending.matches(method, context))
        });
        if !active {
            return true;
        }
        // A failed commit did not take ownership of finishing the presentation.
        self.opacity_slider.draft.as_mut().unwrap().pending = None;
        self.cancel_opacity_slider();
        matches!(code, Some("REVISION_CONFLICT" | "SELECTION_CONFLICT"))
    }

    pub(super) fn opacity_slider_move(
        &mut self,
        event: &MouseMoveEvent,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(draft) = &self.opacity_slider.draft else {
            return false;
        };
        if draft.input != Input::Pointer || draft.released {
            return false;
        }
        if !current(self, draft) || event.pressed_button != Some(MouseButton::Left) {
            self.cancel_opacity_slider();
            cx.notify();
            return true;
        }
        let value = pointer_value(self.opacity_slider.bounds.get(), event.position);
        if let Some(draft) = &mut self.opacity_slider.draft
            && draft.value != value
        {
            draft.value = value;
            self.advance_opacity_slider(cx);
            cx.notify();
        }
        true
    }

    pub(super) fn opacity_slider_up(
        &mut self,
        event: &MouseUpEvent,
        cx: &mut Context<Self>,
    ) -> bool {
        if event.button != MouseButton::Left
            || !self
                .opacity_slider
                .draft
                .as_ref()
                .is_some_and(|draft| draft.input == Input::Pointer && !draft.released)
        {
            return false;
        }
        let value = pointer_value(self.opacity_slider.bounds.get(), event.position);
        if let Some(draft) = &mut self.opacity_slider.draft {
            draft.value = value;
        }
        self.release_opacity_slider(cx);
        true
    }

    pub(super) fn opacity_slider_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let key = event.keystroke.key.as_str();
        if key == "escape" && self.opacity_slider.draft.is_some() {
            self.cancel_opacity_slider();
            cx.notify();
            return true;
        }
        if !self.opacity_slider.focus.is_focused(window) {
            return false;
        }
        if !range_key(key) {
            return !matches!(key, "tab" | "escape")
                && !event.keystroke.modifiers.control
                && !event.keystroke.modifiers.platform;
        }
        if event.keystroke.modifiers.control
            || event.keystroke.modifiers.platform
            || event.keystroke.modifiers.alt
        {
            return false;
        }
        if self
            .opacity_slider
            .draft
            .as_ref()
            .is_some_and(|draft| !current(self, draft))
        {
            self.cancel_opacity_slider();
            cx.notify();
            return true;
        }
        if self.opacity_slider.draft.is_none()
            && (event.is_held || !self.begin_opacity_slider(Input::Keyboard))
        {
            return true;
        }
        let draft = self.opacity_slider.draft.as_mut().unwrap();
        if draft.input != Input::Keyboard || draft.released {
            return true;
        }
        draft.value = match key {
            "home" => 0.,
            "end" => 100.,
            "left" | "down" | "pagedown" => ((draft.value / 10.).ceil() - 1.) * 10.,
            _ => ((draft.value / 10.).floor() + 1.) * 10.,
        }
        .clamp(0., 100.);
        self.advance_opacity_slider(cx);
        cx.notify();
        true
    }

    pub(super) fn opacity_slider_key_up(
        &mut self,
        event: &KeyUpEvent,
        cx: &mut Context<Self>,
    ) -> bool {
        if !range_key(event.keystroke.key.as_str())
            || !self
                .opacity_slider
                .draft
                .as_ref()
                .is_some_and(|draft| draft.input == Input::Keyboard && !draft.released)
        {
            return false;
        }
        self.release_opacity_slider(cx);
        true
    }
}

/// Source Range geometry with source-rendered previews and one final canonical action.
pub(super) fn view(editor: &Editor, cx: &mut Context<Editor>) -> Div {
    let palette = editor.palette();
    let (source, common) = source_value(editor);
    let draft = editor
        .opacity_slider
        .draft
        .as_ref()
        .filter(|draft| current(editor, draft));
    let value = draft.map_or(source, |draft| draft.value);
    let common = draft.is_some() || common;
    let progress = value as f32 / 100.;
    let dark = editor
        .snapshot
        .as_ref()
        .is_some_and(|snapshot| snapshot.ui["theme"] == "dark");
    let background = rgb(if dark { 0x36343e } else { 0xf3f3f5 });
    let track = if !common {
        background.into()
    } else if dark {
        hsla(244. / 360., 0.23, 0.39, 1.)
    } else {
        hsla(240. / 360., 1., 0.9, 1.)
    };
    let bounds = editor.opacity_slider.bounds.clone();
    let pointer_target = cx.weak_entity();
    let label = editor.locale.label("Opacity");
    let mut slider = div()
        .id("opacity-slider")
        .debug_selector(|| "opacity-slider".to_owned())
        .role(gpui::Role::Slider)
        .aria_label(label)
        .aria_numeric_value(value)
        .aria_min_numeric_value(0.)
        .aria_max_numeric_value(100.)
        .aria_numeric_value_step(10.)
        .aria_value(if common {
            value.to_string()
        } else {
            format!("{}: {value}", editor.locale.label("Mixed"))
        })
        .tab_stop(true)
        .track_focus(&editor.opacity_slider.focus)
        .relative()
        .w_full()
        .h(px(44.))
        .cursor_pointer()
        .child(
            div()
                .absolute()
                .left_0()
                .right_0()
                .top(px(10.))
                .h(px(4.))
                .rounded_sm()
                .bg(background)
                .child(div().h_full().w(relative(progress)).rounded_sm().bg(track)),
        )
        .child(
            div()
                .debug_selector(|| "opacity-slider-thumb".to_owned())
                .absolute()
                .left(relative(progress))
                .ml(px(-16. * progress))
                .top(px(4.))
                .size(px(16.))
                .rounded_full()
                .bg(rgb(palette.ink)),
        )
        .child(
            div()
                .absolute()
                .left(px(4.))
                .bottom_0()
                .text_size(px(12.))
                .child("0"),
        )
        .child(
            canvas(
                move |layout, _, _| bounds.set(layout),
                move |_, _, window, _| {
                    // Inspector hitboxes occlude bubbling moves during a drag.
                    window.on_mouse_event(move |event: &MouseMoveEvent, phase, _, cx| {
                        if phase == gpui::DispatchPhase::Capture {
                            let _ = pointer_target.update(cx, |editor, cx| {
                                if editor.opacity_slider_move(event, cx) {
                                    cx.stop_propagation();
                                }
                            });
                        }
                    });
                },
            )
            .absolute()
            .size_full(),
        )
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|editor, event: &MouseDownEvent, window, cx| {
                editor.opacity_slider.focus.focus(window, cx);
                if editor.begin_opacity_slider(Input::Pointer) {
                    let value = pointer_value(editor.opacity_slider.bounds.get(), event.position);
                    editor.opacity_slider.draft.as_mut().unwrap().value = value;
                    editor.advance_opacity_slider(cx);
                    cx.notify();
                }
                cx.stop_propagation();
            }),
        );
    if value != 0. {
        slider = slider.child(
            div()
                .absolute()
                .left(relative(progress))
                .ml(px(8. - 16. * progress - 16.))
                .bottom_0()
                .w(px(32.))
                .text_center()
                .text_size(px(12.))
                .child(value.to_string()),
        );
    }
    div().child(slider)
}
