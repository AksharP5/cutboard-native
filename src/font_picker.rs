use super::*;
use gpui::{Div, ElementId, Entity, ScrollHandle, Stateful, svg};
use serde::Deserialize;
use std::{
    collections::{BTreeSet, HashSet},
    time::Instant,
};

#[cfg(test)]
#[path = "font_picker_selection_tests.rs"]
mod selection_tests;

#[derive(Clone, Deserialize)]
pub(super) struct Font {
    value: u64,
    text: String,
    scene: bool,
    deprecated: bool,
    icon: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    fonts: Vec<Font>,
    top_picks: [u64; 3],
    default_top_picks: [u64; 3],
    customized: bool,
}

struct Drag {
    id: u64,
    family: u64,
    slot: Option<usize>,
    start: Point<Pixels>,
    position: Point<Pixels>,
    since: Instant,
    active: bool,
    timer_pending: bool,
}

pub(super) struct State {
    pub open: bool,
    pub input: Option<Entity<TextInput>>,
    fonts: Vec<Font>,
    picks: [u64; 3],
    defaults: [u64; 3],
    customized: bool,
    request: u64,
    context: Value,
    families: BTreeSet<u64>,
    selected: Option<u64>,
    target_families: BTreeSet<u64>,
    query: String,
    focus_search: bool,
    row_focus: Option<FocusHandle>,
    reset_focus: Option<FocusHandle>,
    strip: Rc<Cell<Bounds<Pixels>>>,
    panel: Rc<Cell<Bounds<Pixels>>>,
    slots: [Rc<Cell<Bounds<Pixels>>>; 3],
    scroll: ScrollHandle,
    drag: Option<Drag>,
    drag_serial: u64,
    suppress_click: bool,
    reset_menu: bool,
}

impl Default for State {
    fn default() -> Self {
        Self {
            open: false,
            input: None,
            fonts: vec![],
            picks: [5, 6, 8],
            defaults: [5, 6, 8],
            customized: false,
            request: 0,
            context: Value::Null,
            families: BTreeSet::new(),
            selected: None,
            target_families: BTreeSet::new(),
            query: String::new(),
            focus_search: false,
            row_focus: None,
            reset_focus: None,
            strip: Default::default(),
            panel: Default::default(),
            slots: std::array::from_fn(|_| Default::default()),
            scroll: ScrollHandle::new(),
            drag: None,
            drag_serial: 0,
            suppress_click: false,
            reset_menu: false,
        }
    }
}

impl State {
    pub(super) fn is_open(&self) -> bool {
        self.open || self.reset_menu
    }

    // TopPicksDnD refreshMetrics/hitTest: expand the three-pick strip, then use its nearest slot.
    fn drop_target(&self, position: Point<Pixels>) -> Option<usize> {
        let slots = self.slots.each_ref().map(|slot| slot.get());
        let left = slots
            .iter()
            .map(|slot| f32::from(slot.left()))
            .fold(f32::INFINITY, f32::min);
        let right = slots
            .iter()
            .map(|slot| f32::from(slot.right()))
            .fold(f32::NEG_INFINITY, f32::max);
        let padding = (f32::from(slots[1].left() - slots[0].left()).abs() / 2.).max(10.);
        let x = f32::from(position.x);
        let y = f32::from(position.y);
        if x < left - padding
            || x > right + padding
            || y < f32::from(slots[0].top()) - 14.
            || y > f32::from(slots[0].bottom()) + 14.
        {
            return None;
        }
        (0..slots.len()).min_by(|a, b| {
            (f32::from(slots[*a].center().x) - x)
                .abs()
                .total_cmp(&(f32::from(slots[*b].center().x) - x).abs())
        })
    }

    fn filtered(&self) -> Vec<Font> {
        self.fonts
            .iter()
            .filter(|font| font.text.to_lowercase().contains(&self.query))
            .cloned()
            .collect()
    }
}

fn measure(bounds: Rc<Cell<Bounds<Pixels>>>) -> impl IntoElement {
    canvas(move |value, _, _| bounds.set(value), |_, _, _, _| {})
        .absolute()
        .size_full()
}

fn font_icon(family: u64) -> &'static str {
    match family {
        1 | 5 => "hand-drawn",
        7 => "heading",
        3 | 8 => "code",
        _ => "normal",
    }
}

impl Editor {
    fn font_drag_preview(&self) -> Div {
        let Some(drag) = self.font_picker.drag.as_ref().filter(|drag| drag.active) else {
            return div();
        };
        let name = self
            .font_picker
            .fonts
            .iter()
            .find(|font| font.value == drag.family)
            .map(|font| font.text.clone())
            .unwrap_or_else(|| {
                text_input::native_font_choices()
                    .find(|(_, family)| *family == drag.family)
                    .map_or_else(|| "Font".into(), |(name, _)| name.into())
            });
        div()
            .absolute()
            .left(drag.position.x + px(12.))
            .top(drag.position.y + px(12.))
            .px_2()
            .py_1()
            .bg(rgb(self.palette().panel))
            .border_1()
            .border_color(rgb(self.palette().accent))
            .font_family(text_input::native_font_family(drag.family))
            .text_size(px(18.))
            .child(name)
    }

    pub(super) fn font_picker_snapshot(
        &mut self,
        snapshot: &ipc::Snapshot,
        elements_changed: bool,
    ) {
        if let Ok(picks) =
            serde_json::from_value::<[u64; 3]>(snapshot.ui["fontTopPicks"]["picks"].clone())
        {
            self.font_picker.picks = picks;
            self.font_picker.customized = snapshot.ui["fontTopPicks"]["customized"] == true;
        }
        if !self.font_picker.open {
            return;
        }
        if elements_changed {
            self.font_picker.families = snapshot.document["elements"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|element| element["type"] == "text" && element["isDeleted"] != true)
                .filter_map(|element| element["fontFamily"].as_u64())
                .collect();
        }
        let editing = snapshot.ui["editingTextId"].as_str();
        let target_changed = elements_changed
            || self.font_picker.context[2] != snapshot.ui["selectedIds"]
            || self.font_picker.context[3] != snapshot.ui["editingTextId"];
        if target_changed {
            let ids: HashSet<_> = snapshot.ui["selectedIds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let targets = snapshot.document["elements"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|element| {
                    element["type"] == "text"
                        && element["isDeleted"] != true
                        && (editing.is_some_and(|id| element["id"] == id)
                            || element["id"].as_str().is_some_and(|id| ids.contains(id))
                            || element["containerId"]
                                .as_str()
                                .is_some_and(|id| ids.contains(id)))
                });
            self.font_picker.target_families = targets
                .filter_map(|element| element["fontFamily"].as_u64())
                .collect();
        }
        let selected = &self.font_picker.target_families;
        self.font_picker.selected = if selected.len() == 1 {
            selected.first().copied()
        } else if selected.is_empty() {
            snapshot.ui["style"]["fontFamily"].as_u64()
        } else {
            None
        };
        let context = json!([
            self.font_picker.families,
            selected,
            snapshot.ui["selectedIds"],
            snapshot.ui["editingTextId"],
            snapshot.ui["textSessionId"],
            snapshot.ui["fontTopPicks"],
            snapshot.ui["localeRevision"],
            snapshot.ui["style"]["fontFamily"]
        ]);
        if context != self.font_picker.context {
            let previous = &self.font_picker.context;
            if previous.is_array()
                && (previous[2] != context[2]
                    || previous[3] != context[3]
                    || previous[4] != context[4])
            {
                if snapshot.ui["fontPreview"].is_null() {
                    self.hovered_font = None;
                } else if self.hovered_font.is_some() {
                    self.preview_font(None);
                }
            }
            self.font_picker.context = context;
            self.request_font_catalog();
        }
    }

    fn request_font_catalog(&mut self) {
        self.font_picker.request = self.font_picker.request.wrapping_add(1);
        self.client
            .send_with_context("get_font_picker", json!({}), self.font_picker.request);
    }

    pub(super) fn font_catalog_result(&mut self, value: Value, context: Option<u64>) {
        if !self.font_picker.open || context != Some(self.font_picker.request) {
            return;
        }
        match serde_json::from_value::<Catalog>(value) {
            Ok(catalog) => {
                self.font_picker.fonts = catalog.fonts;
                self.font_picker.picks = catalog.top_picks;
                self.font_picker.defaults = catalog.default_top_picks;
                self.font_picker.customized = catalog.customized;
                self.font_search_changed();
            }
            Err(error) => self.error = Some(format!("Cannot load fonts: {error}")),
        }
    }

    pub(super) fn open_font_picker(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.interface("viewMode") || !matches!(self.dialog, None | Some(Dialog::Text { .. })) {
            return;
        }
        if !self.font_picker.open {
            self.font_picker.open = true;
            self.font_picker.context = Value::Null;
            self.font_picker.query.clear();
            let input = cx.new(|cx| {
                let mut input = TextInput::new("", cx);
                input.single_line = true;
                input.accessibility_label = "Search fonts".into();
                input
            });
            cx.observe(&input, |editor, input, cx| {
                let query = input.read(cx).content.trim().to_lowercase();
                if editor.font_picker.query != query {
                    editor.font_picker.query = query;
                    editor.font_search_changed();
                    cx.notify();
                }
            })
            .detach();
            cx.subscribe_in(
                &input,
                window,
                |editor, input, _: &text_input::TextInputEvent, window, cx| {
                    if editor.font_picker.input.as_ref() == Some(input) {
                        editor.confirm_font(window, cx);
                    }
                },
            )
            .detach();
            self.font_picker.input = Some(input);
            self.font_picker.row_focus = Some(cx.focus_handle());
            self.font_picker.reset_focus = Some(cx.focus_handle());
            if let Some(snapshot) = self.snapshot.clone() {
                self.font_picker_snapshot(&snapshot, true);
            }
        }
        if let Some(input) = &self.font_picker.input {
            input.focus_handle(cx).focus(window, cx);
        }
        self.font_picker.focus_search = true;
        cx.notify();
    }

    pub(super) fn dismiss_font_picker(&mut self) {
        if self.hovered_font.is_some() {
            self.preview_font(None);
        }
        self.font_picker.open = false;
        self.font_picker.request = self.font_picker.request.wrapping_add(1);
        self.font_picker.drag = None;
        self.font_picker.reset_menu = false;
    }

    fn close_font_picker(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.dismiss_font_picker();
        if matches!(self.dialog, Some(Dialog::Text { .. })) {
            self.focus_active_text(window, cx);
        } else {
            self.focus.focus(window, cx);
        }
        cx.notify();
    }

    fn font_search_changed(&mut self) {
        if !self.font_picker.open || self.font_picker.query.is_empty() {
            return;
        }
        let filtered = self.font_picker.filtered();
        let current = self.hovered_font.or(self.font_picker.selected);
        if !filtered.iter().any(|font| Some(font.value) == current) {
            self.preview_font(filtered.first().map(|font| font.value));
        }
    }

    fn choose_font(&mut self, family: u64, window: &mut Window, cx: &mut Context<Self>) {
        if self.interface("viewMode") {
            return;
        }
        self.client.send(
            "run_action",
            json!({"name":"changeFontFamily","data":{"currentItemFontFamily":family}}),
        );
        self.close_font_picker(window, cx);
    }

    fn click_font(&mut self, family: u64, window: &mut Window, cx: &mut Context<Self>) {
        if std::mem::take(&mut self.font_picker.suppress_click) {
            return;
        }
        self.choose_font(family, window, cx);
    }

    fn confirm_font(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.font_picker.open
            && let Some(family) = self.hovered_font.or(self.font_picker.selected)
            && self
                .font_picker
                .filtered()
                .iter()
                .any(|font| font.value == family)
        {
            self.choose_font(family, window, cx);
        }
    }

    pub(super) fn font_picker_key(
        &mut self,
        event: &KeyDownEvent,
        query_focused: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let key = event.keystroke.key.as_str();
        let modifiers = event.keystroke.modifiers;
        if modifiers.shift
            && key.eq_ignore_ascii_case("f")
            && !modifiers.control
            && !modifiers.platform
        {
            let eligible = self.tool() == "text"
                || matches!(self.dialog, Some(Dialog::Text { .. }))
                || self.elements().any(|element| {
                    element["type"] == "text"
                        && self
                            .ids()
                            .iter()
                            .any(|id| element["id"] == *id || element["containerId"] == *id)
                });
            let writable_focused = query_focused
                || matches!(&self.dialog, Some(Dialog::Text { input, .. }) if input.focus_handle(cx).is_focused(window));
            if eligible
                && !self.interface("viewMode")
                && (!writable_focused || self.font_picker.open)
                && matches!(self.dialog, None | Some(Dialog::Text { .. }))
            {
                self.open_font_picker(window, cx);
                window.prevent_default();
                cx.stop_propagation();
                return true;
            }
        }
        if self.font_picker.reset_menu {
            if key == "escape" || matches!(key, "enter" | "space") && self.font_picker.customized {
                if key != "escape" {
                    self.client
                        .send("set_font_top_picks", json!({"fontFamilies":[]}));
                }
                self.font_picker.reset_menu = false;
                if self.font_picker.open {
                    self.font_picker
                        .input
                        .as_ref()
                        .unwrap()
                        .focus_handle(cx)
                        .focus(window, cx);
                } else if matches!(self.dialog, Some(Dialog::Text { .. })) {
                    self.focus_active_text(window, cx);
                } else {
                    self.focus.focus(window, cx);
                }
                cx.notify();
            }
            window.prevent_default();
            cx.stop_propagation();
            return true;
        }
        if !self.font_picker.open {
            return false;
        }
        if matches!(key, "enter" | "space")
            && self.font_picker.customized
            && self
                .font_picker
                .reset_focus
                .as_ref()
                .is_some_and(|handle| handle.is_focused(window))
        {
            self.client
                .send("set_font_top_picks", json!({"fontFamilies":[]}));
            self.font_picker
                .input
                .as_ref()
                .unwrap()
                .focus_handle(cx)
                .focus(window, cx);
            window.prevent_default();
            cx.stop_propagation();
            return true;
        }
        match key {
            "escape" => {
                if self
                    .font_picker
                    .drag
                    .as_ref()
                    .is_some_and(|drag| drag.active)
                {
                    self.font_picker.drag = None;
                    self.font_picker.suppress_click = true;
                } else {
                    self.close_font_picker(window, cx);
                }
                cx.notify();
            }
            "up" | "down" => {
                let fonts = self.font_picker.filtered();
                if !fonts.is_empty() {
                    let current = self.hovered_font.or(self.font_picker.selected);
                    let index = fonts.iter().position(|font| Some(font.value) == current);
                    let next = if key == "down" {
                        index.map_or(0, |index| (index + 1) % fonts.len())
                    } else {
                        index.map_or(fonts.len() - 1, |index| {
                            (index + fonts.len() - 1) % fonts.len()
                        })
                    };
                    self.preview_font(Some(fonts[next].value));
                    let headings = if fonts[next].scene {
                        1
                    } else {
                        1 + usize::from(fonts.iter().any(|font| font.scene))
                    };
                    self.font_picker.scroll.scroll_to_item(next + headings);
                    cx.notify();
                }
            }
            "enter" => {
                self.confirm_font(window, cx);
            }
            "tab" => {
                let mut handles = vec![self.font_picker.input.as_ref().unwrap().focus_handle(cx)];
                let selected = self.hovered_font.or(self.font_picker.selected);
                if self
                    .font_picker
                    .filtered()
                    .iter()
                    .any(|font| Some(font.value) == selected)
                {
                    handles.push(self.font_picker.row_focus.clone().unwrap());
                }
                if self.font_picker.customized {
                    handles.push(self.font_picker.reset_focus.clone().unwrap());
                }
                let index = handles
                    .iter()
                    .position(|handle| handle.is_focused(window))
                    .unwrap_or(0);
                let next = if modifiers.shift {
                    (index + handles.len() - 1) % handles.len()
                } else {
                    (index + 1) % handles.len()
                };
                handles[next].focus(window, cx);
            }
            _ => return true,
        }
        window.prevent_default();
        cx.stop_propagation();
        true
    }

    fn start_font_drag(&mut self, family: u64, slot: Option<usize>, position: Point<Pixels>) {
        self.font_picker.suppress_click = false;
        self.font_picker.drag_serial = self.font_picker.drag_serial.wrapping_add(1);
        self.font_picker.drag = Some(Drag {
            id: self.font_picker.drag_serial,
            family,
            slot,
            start: position,
            position,
            since: Instant::now(),
            active: false,
            timer_pending: false,
        });
    }

    pub(super) fn font_drag_move(
        &mut self,
        position: Point<Pixels>,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(drag) = &mut self.font_picker.drag else {
            return false;
        };
        drag.position = position;
        let distance =
            (f32::from(position.x - drag.start.x)).hypot(f32::from(position.y - drag.start.y));
        if distance >= 10. && !drag.active {
            let delay = std::time::Duration::from_millis(100).saturating_sub(drag.since.elapsed());
            if delay.is_zero() {
                drag.active = true;
            } else if !drag.timer_pending {
                drag.timer_pending = true;
                let id = drag.id;
                cx.spawn(async move |editor, cx| {
                    cx.background_executor().timer(delay).await;
                    let _ = editor.update(cx, |editor, cx| {
                        if let Some(drag) = &mut editor.font_picker.drag
                            && drag.id == id
                        {
                            let distance = f32::from(drag.position.x - drag.start.x)
                                .hypot(f32::from(drag.position.y - drag.start.y));
                            drag.timer_pending = false;
                            drag.active |= distance >= 10.;
                            cx.notify();
                        }
                    });
                })
                .detach();
            }
        }
        cx.notify();
        true
    }

    pub(super) fn font_drag_up(&mut self, position: Point<Pixels>, cx: &mut Context<Self>) {
        let Some(drag) = self.font_picker.drag.take() else {
            return;
        };
        let distance =
            f32::from(position.x - drag.start.x).hypot(f32::from(position.y - drag.start.y));
        if !(drag.active || distance >= 10. && drag.since.elapsed().as_millis() >= 100) {
            return;
        }
        self.font_picker.suppress_click = true;
        let target = self.font_picker.drop_target(position);
        if let Some(target) = target {
            let mut picks = self.font_picker.picks.to_vec();
            if let Some(origin) = drag.slot {
                let moved = picks.remove(origin);
                picks.insert(target, moved);
            } else if !picks.contains(&drag.family) {
                picks[target] = drag.family;
            } else {
                cx.notify();
                return;
            }
            self.client
                .send("set_font_top_picks", json!({"fontFamilies":picks}));
        }
        cx.notify();
    }

    pub(super) fn font_picker_outside(
        &mut self,
        position: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if (self.font_picker.open || self.font_picker.reset_menu)
            && !self.font_picker.panel.get().contains(&position)
            && !self.font_picker.strip.get().contains(&position)
        {
            self.close_font_picker(window, cx);
        }
    }

    pub(super) fn font_strip(&self, selected: Option<u64>, cx: &mut Context<Self>) -> Div {
        let p = self.palette();
        let mut strip = div()
            .relative()
            .flex()
            .gap_1()
            .child(measure(self.font_picker.strip.clone()));
        for (index, family) in self.font_picker.picks.iter().copied().enumerate() {
            let font = self
                .font_picker
                .fonts
                .iter()
                .find(|font| font.value == family);
            let icon = font
                .map(|font| font.icon.as_str())
                .unwrap_or_else(|| font_icon(family));
            let duplicate_icon = !self.font_picker.defaults.contains(&family)
                && self.font_picker.picks.iter().any(|other| {
                    *other != family
                        && self
                            .font_picker
                            .fonts
                            .iter()
                            .find(|font| font.value == *other)
                            .map_or_else(|| font_icon(*other) == icon, |font| font.icon == icon)
                });
            let label = font.map(|font| font.text.clone()).unwrap_or_else(|| {
                super::text_input::native_font_choices()
                    .find(|(_, id)| *id == family)
                    .map_or_else(|| "Font".into(), |(name, _)| name.into())
            });
            let mut button = self
                .property_button(
                    ElementId::Name(format!("font-pick-{index}").into()),
                    "",
                    selected == Some(family),
                )
                .block_mouse_except_scroll()
                .debug_selector(move || format!("property:fontFamily:{family}"))
                .aria_label(label)
                .relative()
                .w(px(36.))
                .h(px(32.))
                .p_0()
                .flex()
                .items_center()
                .justify_center()
                .child(measure(self.font_picker.slots[index].clone()))
                .when(
                    self.font_picker.drag.as_ref().is_some_and(|drag| {
                        drag.active && self.font_picker.drop_target(drag.position) == Some(index)
                    }),
                    |button| button.border_2().border_color(rgb(p.accent)),
                )
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |editor, event: &MouseDownEvent, _, _| {
                        editor.start_font_drag(family, Some(index), event.position)
                    }),
                )
                .on_click(
                    cx.listener(move |editor, _, window, cx| editor.click_font(family, window, cx)),
                );
            button = if duplicate_icon {
                button.child(
                    div()
                        .font_family(text_input::native_font_family(family))
                        .child("Aa"),
                )
            } else {
                button.child(
                    svg()
                        .path(match icon {
                            "hand-drawn" => "icons/freedraw.svg",
                            "code" => "icons/font-code.svg",
                            "heading" => "icons/font-heading.svg",
                            _ => "icons/font-normal.svg",
                        })
                        .size(px(20.))
                        .text_color(rgb(p.ink)),
                )
            };
            strip = strip.child(button);
        }
        strip
            .child(
                self.property_button("font-picker-trigger", "…", self.font_picker.open)
                    .block_mouse_except_scroll()
                    .debug_selector(|| "font-picker-trigger".into())
                    .aria_label("More fonts, Shift+F")
                    .w(px(36.))
                    .h(px(32.))
                    .p_0()
                    .on_click(cx.listener(|editor, _, window, cx| {
                        if editor.font_picker.open {
                            editor.close_font_picker(window, cx);
                        } else {
                            editor.open_font_picker(window, cx);
                        }
                    })),
            )
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(|editor, _, window, cx| {
                    let focus = editor
                        .font_picker
                        .reset_focus
                        .get_or_insert_with(|| cx.focus_handle())
                        .clone();
                    focus.focus(window, cx);
                    editor.font_picker.reset_menu = true;
                    cx.stop_propagation();
                    cx.notify();
                }),
            )
    }

    pub(super) fn font_picker_overlay(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Div {
        let overlay = div().absolute().inset_0();
        if !self.font_picker.open && !self.font_picker.reset_menu {
            return overlay.child(self.font_drag_preview());
        }
        let p = self.palette();
        let viewport = window.viewport_size();
        let anchor = self.font_picker.strip.get();
        let width = 240_f32.min(f32::from(viewport.width) - 16.);
        let left = (f32::from(anchor.right()) + 8.)
            .min(f32::from(viewport.width) - width - 8.)
            .max(8.);
        let top = f32::from(anchor.top())
            .min((f32::from(viewport.height) - 370.).max(8.))
            .max(8.);
        if self.font_picker.reset_menu {
            return overlay.child(
                self.button("font-reset-context", "Reset top picks", false)
                    .track_focus(self.font_picker.reset_focus.as_ref().unwrap())
                    .absolute()
                    .left(px(left))
                    .top(px(top))
                    .bg(rgb(p.panel))
                    .border_1()
                    .border_color(rgb(p.border))
                    .child(measure(self.font_picker.panel.clone()))
                    .when(self.font_picker.customized, |button| {
                        button.on_click(cx.listener(|editor, _, _, cx| {
                            editor
                                .client
                                .send("set_font_top_picks", json!({"fontFamilies":[]}));
                            editor.font_picker.reset_menu = false;
                            cx.notify();
                        }))
                    })
                    .when(!self.font_picker.customized, |button| button.opacity(0.5)),
            );
        }
        let input = self.font_picker.input.as_ref().unwrap().clone();
        if self.font_picker.focus_search {
            input.focus_handle(cx).focus(window, cx);
            self.font_picker.focus_search = false;
        }
        let fonts = self.font_picker.filtered();
        let selected = self.hovered_font.or(self.font_picker.selected);
        let mut rows = div()
            .id("font-picker-rows")
            .overflow_y_scroll()
            .track_scroll(&self.font_picker.scroll)
            .max_h(px(
                (f32::from(viewport.height) - top - 108.).clamp(40., 330.)
            ));
        if fonts.is_empty() {
            rows = rows.child(
                div()
                    .p_2()
                    .child(self.locale.text("fontList.empty", "No fonts found")),
            );
        }
        let mut group = None;
        for font in fonts {
            if group != Some(font.scene) {
                rows = rows.child(
                    div()
                        .h(px(28.))
                        .px_2()
                        .pt_2()
                        .text_size(px(12.))
                        .text_color(rgb(p.muted))
                        .child(self.locale.text(
                            if font.scene {
                                "fontList.sceneFonts"
                            } else {
                                "fontList.availableFonts"
                            },
                            if font.scene {
                                "In this scene"
                            } else {
                                "Available fonts"
                            },
                        )),
                );
                group = Some(font.scene);
            }
            let family = font.value;
            let mut row: Stateful<Div> = div()
                .id(ElementId::Name(format!("font-row-{family}").into()))
                .debug_selector(move || format!("font-row-{family}"))
                .role(gpui::Role::Button)
                .aria_label(font.text.clone())
                .h(px(38.))
                .px_2()
                .flex()
                .items_center()
                .font_family(text_input::native_font_family(family))
                .text_size(px(18.))
                .rounded_md()
                .when(selected == Some(family), |row| row.bg(rgb(p.selected)))
                .hover(|row| row.bg(rgb(p.selected)))
                .on_mouse_move(cx.listener(move |editor, event: &MouseMoveEvent, _, cx| {
                    if editor.font_picker.drag.is_some() {
                        editor.font_drag_move(event.position, cx);
                    }
                    if !editor
                        .font_picker
                        .drag
                        .as_ref()
                        .is_some_and(|drag| drag.active)
                        && editor.hovered_font != Some(family)
                    {
                        editor.preview_font(Some(family));
                        cx.notify();
                    }
                }))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |editor, event: &MouseDownEvent, _, _| {
                        editor.start_font_drag(family, None, event.position)
                    }),
                )
                .on_click(
                    cx.listener(move |editor, _, window, cx| editor.click_font(family, window, cx)),
                )
                .child(font.text)
                .when(font.deprecated, |row| {
                    row.child(
                        div()
                            .debug_selector(move || format!("font-old-{family}"))
                            .ml_2()
                            .font_family(text_input::native_font_family(UI_FONT_ID))
                            .text_size(px(10.))
                            .text_color(rgb(0xe03131))
                            .child(self.locale.text("fontList.badge.old", "old")),
                    )
                });
            if selected == Some(family) {
                row = row
                    .track_focus(self.font_picker.row_focus.as_ref().unwrap())
                    .tab_stop(true);
            }
            rows = rows.child(row);
        }
        let panel = div()
            .id("font-picker")
            .debug_selector(|| "font-picker".into())
            .absolute()
            .left(px(left))
            .top(px(top))
            .w(px(width))
            .occlude()
            .p_2()
            .flex()
            .flex_col()
            .gap_1()
            .bg(rgb(p.panel))
            .border_1()
            .border_color(rgb(p.border))
            .rounded_md()
            .child(measure(self.font_picker.panel.clone()))
            .on_hover(cx.listener(|editor, hovered, _, cx| {
                if !hovered && editor.hovered_font.is_some() {
                    editor.preview_font(None);
                    cx.notify();
                }
            }))
            .child(
                div()
                    .debug_selector(|| "font-search".into())
                    .border_1()
                    .border_color(rgb(p.border))
                    .rounded_sm()
                    .child(input),
            )
            .child(rows)
            .child(
                div()
                    .flex()
                    .justify_between()
                    .items_center()
                    .text_size(px(11.))
                    .text_color(rgb(p.muted))
                    .child(div().flex_1().min_w_0().child(self.locale.text(
                        "fontList.topPicksTip",
                        "Tip: drag any font onto your top picks to pin it",
                    )))
                    .when(self.font_picker.customized, |row| {
                        row.child(
                            self.button("font-reset", "Reset", false)
                                .debug_selector(|| "font-reset".into())
                                .track_focus(self.font_picker.reset_focus.as_ref().unwrap())
                                .on_click(cx.listener(|editor, _, window, cx| {
                                    editor
                                        .client
                                        .send("set_font_top_picks", json!({"fontFamilies":[]}));
                                    editor
                                        .font_picker
                                        .input
                                        .as_ref()
                                        .unwrap()
                                        .focus_handle(cx)
                                        .focus(window, cx);
                                })),
                        )
                    }),
            );
        overlay.child(panel).child(self.font_drag_preview())
    }
}
