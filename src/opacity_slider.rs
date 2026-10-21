use super::*;
use gpui::{Div, KeyUpEvent, canvas, hsla, relative};

#[derive(Clone, Copy, PartialEq)]
enum Input {
    Pointer,
    Keyboard,
}

struct Draft {
    input: Input,
    engine_pid: u32,
    revision: u64,
    selection: Vec<String>,
    initial: f64,
    common: bool,
    value: f64,
}

pub(super) struct State {
    focus: FocusHandle,
    bounds: Rc<Cell<Bounds<Pixels>>>,
    draft: Option<Draft>,
}

impl State {
    pub(super) fn new(cx: &mut Context<Editor>) -> Self {
        Self {
            focus: cx.focus_handle(),
            bounds: Rc::new(Cell::new(Bounds::default())),
            draft: None,
        }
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

fn current(editor: &Editor, draft: &Draft) -> bool {
    editor.shape_action("opacity")
        && !editor.interface("viewMode")
        && editor.snapshot.as_ref().is_some_and(|snapshot| {
            snapshot.engine_pid == draft.engine_pid && snapshot.revision == draft.revision
        })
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
    pub(super) fn cancel_opacity_slider(&mut self) {
        self.opacity_slider.draft = None;
    }

    fn begin_opacity_slider(&mut self, input: Input) -> bool {
        let Some(snapshot) = &self.snapshot else {
            return false;
        };
        if !self.shape_action("opacity") || self.interface("viewMode") {
            return false;
        }
        let (initial, common) = source_value(self);
        self.opacity_slider.draft = Some(Draft {
            input,
            engine_pid: snapshot.engine_pid,
            revision: snapshot.revision,
            selection: self.ids(),
            initial,
            common,
            value: initial,
        });
        true
    }

    fn commit_opacity_slider(&mut self, cx: &mut Context<Self>) {
        let Some(draft) = self.opacity_slider.draft.take() else {
            return;
        };
        if current(self, &draft) && (!draft.common || draft.value != draft.initial) {
            self.client.send(
                "run_action",
                json!({
                    "name":"changeOpacity", "data":draft.value,
                    "expectedRevision":draft.revision, "expectedSelection":draft.selection,
                }),
            );
        }
        cx.notify();
    }

    pub(super) fn opacity_slider_move(
        &mut self,
        event: &MouseMoveEvent,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(draft) = &self.opacity_slider.draft else {
            return false;
        };
        if draft.input != Input::Pointer {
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
                .is_some_and(|draft| draft.input == Input::Pointer)
        {
            return false;
        }
        let value = pointer_value(self.opacity_slider.bounds.get(), event.position);
        if let Some(draft) = &mut self.opacity_slider.draft {
            draft.value = value;
        }
        self.commit_opacity_slider(cx);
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
        }
        if self.opacity_slider.draft.is_none() && !self.begin_opacity_slider(Input::Keyboard) {
            return false;
        }
        let draft = self.opacity_slider.draft.as_mut().unwrap();
        if draft.input != Input::Keyboard {
            return true;
        }
        draft.value = match key {
            "home" => 0.,
            "end" => 100.,
            "left" | "down" | "pagedown" => ((draft.value / 10.).ceil() - 1.) * 10.,
            _ => ((draft.value / 10.).floor() + 1.) * 10.,
        }
        .clamp(0., 100.);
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
                .is_some_and(|draft| draft.input == Input::Keyboard)
        {
            return false;
        }
        self.commit_opacity_slider(cx);
        true
    }
}

/// Source Range geometry; drafts stay local until one source action commits the interaction.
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
            canvas(move |layout, _, _| bounds.set(layout), |_, _, _, _| {})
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
