mod action_form;
mod asset_panel;
mod assets;
mod color_picker;
mod feedback;
mod ipc;
mod native_context;
mod panels;
mod properties;
mod render;
mod text_input;

use gpui::{
    App, Bounds, ClipboardItem, Context, FocusHandle, Focusable, KeyDownEvent, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, PathPromptOptions, Pixels, Point, Render,
    ScrollWheelEvent, Window, WindowBounds, WindowOptions, canvas, div, fill, point, prelude::*,
    px, rgb, size,
};
use serde_json::{Value, json};
use std::{cell::Cell, path::PathBuf, rc::Rc};
use text_input::TextInput;

#[cfg(test)]
mod native_tests;
mod tools_generated;
use tools_generated::TOOLS;

#[derive(Clone, Copy)]
struct Palette {
    bg: u32,
    panel: u32,
    ink: u32,
    muted: u32,
    border: u32,
    selected: u32,
    accent: u32,
}
impl Palette {
    fn new(dark: bool) -> Self {
        if dark {
            Self {
                bg: 0x121212,
                panel: 0x232329,
                ink: 0xe3e3e8,
                muted: 0xa1a1aa,
                border: 0x44444e,
                selected: 0x44415e,
                accent: 0xb8b2ff,
            }
        } else {
            Self {
                bg: 0xffffff,
                panel: 0xffffff,
                ink: 0x1b1b1f,
                muted: 0x696970,
                border: 0xe4e4e8,
                selected: 0xe0dfff,
                accent: 0x6965db,
            }
        }
    }
}
enum Dialog {
    Text {
        input: gpui::Entity<TextInput>,
        id: String,
        session_id: String,
        revision: u64,
        x: f64,
        y: f64,
    },
    Property {
        input: gpui::Entity<TextInput>,
        key: String,
        string_value: bool,
    },
    Action {
        form: gpui::Entity<action_form::ActionForm>,
        name: String,
    },
    Color {
        picker: gpui::Entity<color_picker::ColorPicker>,
        key: String,
    },
    Mermaid {
        input: gpui::Entity<TextInput>,
    },
    Help,
    Unsaved(PendingAction),
}
#[derive(Clone)]
enum PendingAction {
    Close,
    Open(PathBuf),
}
enum Submit {
    Dialog,
    Command,
    Search,
}
struct Editor {
    client: ipc::Client,
    snapshot: Option<ipc::Snapshot>,
    layers: Vec<render::PaintedLayer>,
    editing_layer: Option<render::PaintedLayer>,
    focus: FocusHandle,
    bounds: Rc<Cell<Bounds<Pixels>>>,
    zoom: f64,
    scroll: (f64, f64),
    pan: Option<(Point<Pixels>, (f64, f64))>,
    drawing: bool,
    latest_moves: bool,
    space: bool,
    menu: bool,
    context_menu: Option<native_context::ContextMenu>,
    context_request: u64,
    context_position: Point<Pixels>,
    library: bool,
    dialog: Option<Dialog>,
    error: Option<String>,
    status: String,
    pointer: (f64, f64),
    pending_text: bool,
    text_request: u64,
    focus_text: bool,
    actions: Vec<Value>,
    search_input: Option<gpui::Entity<TextInput>>,
    command_input: Option<gpui::Entity<TextInput>>,
    search_results: Value,
    stats: Value,
    stats_revision: Option<u64>,
    palette_was_open: bool,
    after_save: Option<PendingAction>,
    resume_after_save: bool,
    pending_check: Option<PendingAction>,
    discard_revision: Option<u64>,
    export_open: bool,
    export_selected: bool,
    pending_submit: Option<Submit>,
    command_index: usize,
    laser_frame_pending: bool,
    library_items: Vec<Value>,
    library_signature: String,
    library_previews: std::collections::HashMap<String, std::sync::Arc<gpui::Image>>,
    assets: asset_panel::AssetPanel,
    pending_color: Option<String>,
    eyedropper: bool,
    sampled_color: Option<String>,
    element_link_input: Option<gpui::Entity<TextInput>>,
    drop_request: u64,
    drop_positions: std::collections::HashMap<u64, (f64, f64)>,
}
impl Focusable for Editor {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}
impl Drop for Editor {
    fn drop(&mut self) {
        self.client.close();
    }
}
impl Editor {
    fn new(
        client: ipc::Client,
        events: async_channel::Receiver<ipc::Event>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        cx.spawn(async move |editor, cx| {
            while let Ok(event) = events.recv().await {
                if editor
                    .update(cx, |editor, cx| {
                        match event {
                            ipc::Event::State(state) => {
                                if editor.snapshot.as_ref().is_some_and(|current| {
                                    current.engine_pid == state.snapshot.engine_pid
                                        && current.revision > state.snapshot.revision
                                }) {
                                    return;
                                }
                                if let Some(Dialog::Text {
                                    session_id,
                                    revision,
                                    ..
                                }) = &editor.dialog
                                    && (state.snapshot.revision >= *revision
                                        || editor.snapshot.as_ref().is_some_and(|s| {
                                            s.engine_pid != state.snapshot.engine_pid
                                        }))
                                    && state.snapshot.ui["textSessionId"].as_str()
                                        != Some(session_id.as_str())
                                {
                                    editor.dialog = None;
                                }
                                if editor.pan.is_none() && !editor.drawing {
                                    editor.zoom =
                                        state.snapshot.ui["zoom"].as_f64().unwrap_or(editor.zoom);
                                    editor.scroll = (
                                        state.snapshot.ui["scrollX"]
                                            .as_f64()
                                            .unwrap_or(editor.scroll.0),
                                        state.snapshot.ui["scrollY"]
                                            .as_f64()
                                            .unwrap_or(editor.scroll.1),
                                    );
                                }
                                editor.layers = state.layers;
                                editor.editing_layer = state.editing_layer;
                                if editor.assets.open && let Some(revision)=state.snapshot.ui["assetCatalogRevision"].as_str()
                                    && editor.assets.needs_catalog(revision) {editor.client.send("asset_list",json!({}));}
                                if editor.library {
                                    let signature = format!(
                                        "{}:{}",
                                        state.snapshot.ui["theme"],
                                        state.snapshot.document["cutboardLibrary"]
                                    );
                                    if signature != editor.library_signature {
                                        editor.library_signature = signature;
                                        editor.client.send("library_get", json!({}));
                                    }
                                }
                                if state.snapshot.ui["statsOpen"] == true
                                    && editor.stats_revision != Some(state.snapshot.revision)
                                {
                                    editor.stats_revision = Some(state.snapshot.revision);
                                    editor.client.send("get_stats", json!({}));
                                }
                                if let Some(error) = &state.snapshot.persistence_error {
                                    editor.error =
                                        Some(format!("Could not save recovery data: {error}"));
                                }
                                editor.status = if state
                                    .snapshot
                                    .recovery
                                    .as_ref()
                                    .is_some_and(|r| r["recovered"] == true)
                                    && state.snapshot.dirty
                                {
                                    "Recovered unsaved changes"
                                } else if state.snapshot.dirty {
                                    "Unsaved changes"
                                } else {
                                    "Saved locally"
                                }
                                .into();
                                editor.snapshot = Some(state.snapshot);
                            }
                            ipc::Event::Error(error) => {
                                editor.latest_moves = false;
                                editor.drop_positions.clear();
                                editor.assets.busy = false;
                                editor.laser_frame_pending = false;
                                editor.after_save = None;
                                editor.pending_check = None;
                                editor.resume_after_save = false;
                                editor.error = Some(error);
                            }
                            ipc::Event::Result {
                                method,
                                value,
                                context,
                            } => {
                                if method.starts_with("asset_") {
                                    editor.assets.result(&method, &value);
                                    if method == "asset_import" {
                                        editor.client.send("asset_list", json!({}));
                                    }
                                }
                                match method.as_str() {
                                    "ui.animate" => editor.laser_frame_pending = false,
                                    "discard_changes" => {
                                        if editor.after_save.is_some() {
                                            editor.resume_after_save = true;
                                        }
                                    }
                                    "get_state" => {
                                        if let Some(action) = editor.pending_check.take() {
                                            if value["dirty"] == true {
                                                editor.discard_revision =
                                                    value["revision"].as_u64();
                                                editor.dialog = Some(Dialog::Unsaved(action));
                                            } else {
                                                editor.after_save = Some(action);
                                                editor.resume_after_save = true;
                                            }
                                        }
                                    }
                                    "get_actions" => {
                                        editor.actions = value
                                            .as_array()
                                            .or_else(|| value["actions"].as_array())
                                            .cloned()
                                            .unwrap_or_default()
                                    }
                                    "get_context_menu"
                                        if context == Some(editor.context_request) =>
                                    {
                                        let items =
                                            value["items"].as_array().cloned().unwrap_or_default();
                                        for item in items.iter().filter(|item| item.is_object()) {
                                            if let Some(action) = editor
                                                .actions
                                                .iter_mut()
                                                .find(|action| action["name"] == item["name"])
                                            {
                                                *action = item.clone();
                                            }
                                        }
                                        editor.context_menu = Some(native_context::ContextMenu {
                                            position: editor.context_position,
                                            items,
                                        });
                                    }
                                    "search" => editor.search_results = value.clone(),
                                    "follow_link" if value["kind"]=="external" => {if let Some(url)=value["url"].as_str() {cx.open_url(url);}},
                                    "get_color_palette" => {
                                        if let Some(key) = editor.pending_color.take() {
                                            let picker = (|| -> anyhow::Result<_> {
                                                let palette=serde_json::from_value::<color_picker::ColorPalette>(value.clone())?;
                                                color_picker::ColorPicker::create(value["color"].as_str().unwrap_or("#000000"),palette,editor.snapshot.as_ref().is_some_and(|s|s.ui["theme"]=="dark"),cx)
                                            })();
                                            match picker {
                                                Ok(picker) => {
                                                    cx.subscribe(&picker, |editor,_,event:&color_picker::ColorPickerEvent,cx| {
                                                        if matches!(event,color_picker::ColorPickerEvent::EyedropperRequested) { editor.eyedropper=true; }
                                                        if matches!(event,color_picker::ColorPickerEvent::Submit) { editor.pending_submit=Some(Submit::Dialog); }
                                                        cx.notify();
                                                    }).detach();
                                                    editor.dialog=Some(Dialog::Color {picker,key});
                                                    editor.focus_text=true;
                                                },
                                                Err(error) => editor.error=Some(error.to_string()),
                                            }
                                        }
                                    },
                                    "sample_color" => editor.sampled_color=value["color"].as_str().map(str::to_owned),
                                    "inspect_file" => {
                                        if let (Some(path),Some(position))=(value["path"].as_str(),context.and_then(|context|editor.drop_positions.remove(&context))) {
                                            match value["kind"].as_str() {
                                                Some("scene")=>editor.request_pending(PendingAction::Open(PathBuf::from(path)),cx),
                                                Some("library")=>editor.client.send("library_import",json!({"path":path})),
                                                Some("image")=>editor.client.send("add_image",json!({"path":path,"x":position.0,"y":position.1})),
                                                _=>editor.error=Some("This file cannot be opened".into()),
                                            }
                                        }
                                    },
                                    "get_stats" => editor.stats = value.clone(),
                                    "library_get" => {
                                        editor.library_items =
                                            value["items"].as_array().cloned().unwrap_or_default();
                                        editor.library_previews = editor
                                            .library_items
                                            .iter()
                                            .filter_map(|item| {
                                                Some((
                                                    item["id"].as_str()?.to_owned(),
                                                    std::sync::Arc::new(gpui::Image::from_bytes(
                                                        gpui::ImageFormat::Svg,
                                                        item["preview"]["svg"]
                                                            .as_str()?
                                                            .as_bytes()
                                                            .to_vec(),
                                                    )),
                                                ))
                                            })
                                            .collect();
                                    }
                                    _ => {}
                                }
                                if method == "ui.pointer"
                                    && context == Some(editor.text_request)
                                    && editor.pending_text
                                {
                                    editor.pending_text = false;
                                    editor.latest_moves = value["pointerMode"]=="latest";
                                    if let (Some(session), Some(id), Some(text)) = (
                                        value["sessionId"].as_str(),
                                        value["elementId"].as_str(),
                                        value["text"].as_str(),
                                    ) {
                                        editor.drawing = false;
                                        editor.start_native_text(
                                            session,
                                            id,
                                            text,
                                            value["revision"].as_u64().unwrap_or(0),
                                            cx,
                                        );
                                    }
                                }
                                if (method == "copy" || method == "cut" || method == "run_action")
                                    && let Some(text) =
                                        value.as_str().or_else(|| value["text"].as_str())
                                {
                                    cx.write_to_clipboard(ClipboardItem::new_string(
                                        text.to_owned(),
                                    ));
                                }
                                if let Some(data) = value["clipboard"]["data"].as_str() {
                                    if value["clipboard"]["mimeType"] == "image/png" {
                                        use base64::Engine;
                                        match base64::engine::general_purpose::STANDARD.decode(data)
                                        {
                                            Ok(bytes) => cx.write_to_clipboard(
                                                ClipboardItem::new_image(&gpui::Image::from_bytes(
                                                    gpui::ImageFormat::Png,
                                                    bytes,
                                                )),
                                            ),
                                            Err(error) => {
                                                editor.error = Some(format!(
                                                    "Invalid clipboard image: {error}"
                                                ))
                                            }
                                        }
                                    } else {
                                        cx.write_to_clipboard(ClipboardItem::new_string(
                                            data.to_owned(),
                                        ));
                                    }
                                }
                                if method == "save" || method == "export_file" {
                                    editor.status = value["path"]
                                        .as_str()
                                        .map(|s| format!("Saved {s}"))
                                        .unwrap_or_else(|| "Saved".into());
                                    if method == "save" && editor.after_save.is_some() {
                                        editor.resume_after_save = true;
                                    }
                                    if method == "save"
                                        && value["copy"] == true
                                        && let Some(path) = value["path"].as_str()
                                    {
                                        editor.after_save =
                                            Some(PendingAction::Open(PathBuf::from(path)));
                                        editor.resume_after_save = false;
                                        let mut params = json!({});
                                        if let Some(revision) = value["revision"].as_u64() {
                                            params["expectedRevision"] = json!(revision);
                                        }
                                        editor.client.send("discard_changes", params);
                                    }
                                }
                            }
                        }
                        cx.notify();
                    })
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
        client.send("get_actions", json!({}));
        Self {
            client,
            snapshot: None,
            layers: vec![],
            editing_layer: None,
            focus,
            bounds: Rc::new(Cell::new(Bounds::default())),
            zoom: 1.,
            scroll: (0., 0.),
            pan: None,
            drawing: false,
            latest_moves: false,
            space: false,
            menu: false,
            context_menu: None,
            context_request: 0,
            context_position: Point::default(),
            library: false,
            dialog: None,
            error: None,
            status: "Connecting to document".into(),
            pointer: (0., 0.),
            pending_text: false,
            text_request: 0,
            focus_text: false,
            actions: vec![],
            search_input: None,
            command_input: None,
            search_results: Value::Null,
            stats: Value::Null,
            stats_revision: None,
            palette_was_open: false,
            after_save: None,
            resume_after_save: false,
            pending_check: None,
            discard_revision: None,
            export_open: false,
            export_selected: false,
            pending_submit: None,
            command_index: 0,
            laser_frame_pending: false,
            library_items: vec![],
            library_signature: String::new(),
            library_previews: std::collections::HashMap::new(),
            assets: Default::default(),
            pending_color: None,
            eyedropper: false,
            sampled_color: None,
            element_link_input: None,
            drop_request: 0,
            drop_positions: Default::default(),
        }
    }
    fn palette(&self) -> Palette {
        Palette::new(
            self.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["theme"] == "dark"),
        )
    }
    fn tool(&self) -> &str {
        self.snapshot
            .as_ref()
            .and_then(|s| s.ui["tool"].as_str())
            .unwrap_or("selection")
    }
    fn ids(&self) -> Vec<String> {
        self.snapshot
            .as_ref()
            .and_then(|s| s.ui["selectedIds"].as_array())
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    }
    fn elements(&self) -> &[Value] {
        self.snapshot
            .as_ref()
            .and_then(|s| s.document["elements"].as_array())
            .map(Vec::as_slice)
            .unwrap_or_default()
    }
    fn world(&self, pos: Point<Pixels>) -> (f64, f64) {
        let o = self.bounds.get().origin;
        (
            f64::from(pos.x - o.x) / self.zoom - self.scroll.0,
            f64::from(pos.y - o.y) / self.zoom - self.scroll.1,
        )
    }
    fn viewport(&self) {
        self.client.send(
            "set_viewport",
            json!({"zoom":self.zoom,"scrollX":self.scroll.0,"scrollY":self.scroll.1,"width":f64::from(self.bounds.get().size.width),"height":f64::from(self.bounds.get().size.height)}),
        );
    }
    fn style(&self, key: &str, value: Value) {
        self.client.send("set_style", json!({"style":{key:value}}));
    }
    fn edit_property(&mut self, key: &str, window: &mut Window, cx: &mut Context<Self>) {
        let ids = self.ids();
        let value = self
            .elements()
            .iter()
            .find(|e| ids.iter().any(|id| e["id"] == *id))
            .and_then(|e| e.get(key))
            .or_else(|| self.snapshot.as_ref().and_then(|s| s.ui["style"].get(key)))
            .cloned()
            .unwrap_or(Value::Null);
        let content = value
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| value.to_string());
        if ["strokeColor", "backgroundColor", "viewBackgroundColor"].contains(&key) {
            self.pending_color = Some(key.to_owned());
            self.client
                .send("get_color_palette", json!({"color":content}));
            return;
        }
        let input = cx.new(|cx| {
            let mut input = TextInput::new(&content, cx);
            input.single_line = true;
            input
        });
        cx.subscribe(&input, |e, _, _: &text_input::TextInputEvent, cx| {
            e.pending_submit = Some(Submit::Dialog);
            cx.notify();
        })
        .detach();
        input.focus_handle(cx).focus(window, cx);
        self.dialog = Some(Dialog::Property {
            input,
            key: key.to_owned(),
            string_value: value.is_string()
                || ["name", "strokeColor", "backgroundColor", "link"].contains(&key),
        });
        cx.notify();
    }
    fn button(
        &self,
        id: impl Into<gpui::ElementId>,
        label: impl Into<gpui::SharedString>,
        active: bool,
    ) -> gpui::Stateful<gpui::Div> {
        let p = self.palette();
        let label = label.into();
        div()
            .id(id)
            .occlude()
            .role(gpui::Role::Button)
            .aria_label(label.clone())
            .focusable()
            .tab_stop(true)
            .px_3()
            .py_2()
            .rounded_md()
            .text_size(px(12.))
            .text_color(rgb(p.ink))
            .cursor_pointer()
            .when(active, |d| d.bg(rgb(p.selected)))
            .hover(move |d| d.bg(rgb(p.selected)))
            .child(label)
    }
    fn tool_button(
        &self,
        tool: &'static str,
        name: &'static str,
        shortcut: &'static str,
    ) -> gpui::Stateful<gpui::Div> {
        let p = self.palette();
        div()
            .debug_selector(move || tool.to_owned())
            .id(tool)
            .occlude()
            .role(gpui::Role::Button)
            .aria_label(format!("{name} {shortcut}"))
            .aria_selected(self.tool() == tool)
            .focusable()
            .tab_stop(true)
            .size(px(36.))
            .rounded_md()
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .when(self.tool() == tool, |d| d.bg(rgb(p.selected)))
            .hover(move |d| d.bg(rgb(p.selected)))
            .child(
                gpui::svg()
                    .path(format!("icons/{tool}.svg"))
                    .size(px(20.))
                    .text_color(rgb(p.ink)),
            )
    }
    fn tool_select(&mut self, tool: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.latest_moves = false;
        if tool == "image" {
            self.open("add_image", cx);
            return;
        }
        self.client.send("set_tool", json!({"tool":tool}));
        self.focus.focus(window, cx);
    }
    fn start_native_text(
        &mut self,
        session: &str,
        id: &str,
        text: &str,
        revision: u64,
        cx: &mut Context<Self>,
    ) {
        let element = self.elements().iter().find(|e| e["id"] == id);
        let x = element
            .and_then(|e| e["x"].as_f64())
            .unwrap_or(self.pointer.0);
        let y = element
            .and_then(|e| e["y"].as_f64())
            .unwrap_or(self.pointer.1);
        let font_size = element.and_then(|e| e["fontSize"].as_f64()).unwrap_or(20.) as f32;
        let font_family = text_input::native_font_family(
            element.and_then(|e| e["fontFamily"].as_u64()).unwrap_or(5),
        );
        let line_height = element
            .and_then(|e| e["lineHeight"].as_f64())
            .unwrap_or(1.25) as f32;
        let text_align = match element.and_then(|e| e["textAlign"].as_str()) {
            Some("center") => gpui::TextAlign::Center,
            Some("right") => gpui::TextAlign::Right,
            _ => gpui::TextAlign::Left,
        };
        let soft_wrap =
            element.is_some_and(|e| e["autoResize"] == false || e["containerId"].is_string());
        let zoom = self.zoom as f32;
        let input = cx.new(|cx| {
            let mut input = TextInput::new(text, cx);
            input.font_size = font_size * zoom;
            input.font_family = font_family;
            input.line_height = line_height;
            input.text_align = text_align;
            input.soft_wrap = soft_wrap;
            input
        });
        let session = session.to_owned();
        let observed_session = session.clone();
        let mut previous = text.to_owned();
        cx.observe(&input, move |editor, input, cx| {
            let text = input.read(cx).content.to_string();
            if previous != text {
                previous = text.clone();
                editor.client.send(
                    "update_text",
                    json!({"sessionId":observed_session,"text":text}),
                );
            }
        })
        .detach();
        self.dialog = Some(Dialog::Text {
            input,
            id: id.to_owned(),
            session_id: session,
            revision,
            x,
            y,
        });
        self.focus_text = true;
    }
    fn cancel_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.eyedropper = false;
        self.pending_color = None;
        self.pending_text = false;
        self.text_request = self.text_request.wrapping_add(1);
        if matches!(self.dialog, Some(Dialog::Text { .. })) {
            self.commit(window, cx);
            return;
        }
        self.after_save = None;
        if matches!(self.dialog, Some(Dialog::Help)) {
            self.set_interface("shortcutsOpen", false);
        }
        if let Some(Dialog::Text { session_id, .. }) = self.dialog.take() {
            self.client.send(
                "finish_text_edit",
                json!({"sessionId":session_id,"cancel":true}),
            );
        }
        self.focus.focus(window, cx);
        cx.notify();
    }
    fn down(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.eyedropper {
            let (x, y) = self.world(event.position);
            self.client.send("sample_color", json!({"x":x,"y":y}));
            self.eyedropper = false;
            cx.notify();
            return;
        }
        if matches!(self.dialog, Some(Dialog::Text { .. })) {
            self.commit(window, cx);
        } else if self.dialog.is_some() {
            return;
        }
        self.error = None;
        self.menu = false;
        self.context_menu = None;
        self.context_request = self.context_request.wrapping_add(1);
        self.focus.focus(window, cx);
        let (x, y) = self.world(event.position);
        self.pointer = (x, y);
        if event.button == MouseButton::Middle || self.space || self.tool() == "hand" {
            self.pan = Some((event.position, self.scroll));
            return;
        }
        if event.button == MouseButton::Right {
            self.context_position = event.position - self.bounds.get().origin;
            self.client.send_with_context(
                "get_context_menu",
                json!({"x":x,"y":y}),
                self.context_request,
            );
            cx.notify();
            return;
        }
        self.drawing = true;
        self.latest_moves = false;
        self.pending_text = true;
        self.text_request = self.text_request.wrapping_add(1);
        self.client.send_with_context("ui.pointer",json!({"phase":"down","x":x,"y":y,"button":0,"shift":event.modifiers.shift,"alt":event.modifiers.alt,"ctrl":event.modifiers.control,"clickCount":event.click_count}),self.text_request);
    }
    fn movement(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        self.pointer = self.world(event.position);
        if let Some((start, pan)) = self.pan {
            self.scroll = (
                pan.0 + f64::from(event.position.x - start.x) / self.zoom,
                pan.1 + f64::from(event.position.y - start.y) / self.zoom,
            );
            cx.notify();
            return;
        }
        if self.drawing
            || self
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["multiElementId"].is_string())
        {
            let params = json!({"phase":"move","x":self.pointer.0,"y":self.pointer.1,"shift":event.modifiers.shift,"alt":event.modifiers.alt,"ctrl":event.modifiers.control});
            if self.latest_moves {
                self.client.send_pointer_move(params);
            } else {
                self.client.send("ui.pointer", params);
            }
        }
    }
    fn up(&mut self, event: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.pan.take().is_some() {
            self.viewport();
            cx.notify();
            return;
        }
        if !self.drawing {
            return;
        }
        self.drawing = false;
        let (x, y) = self.world(event.position);
        self.client.send("ui.pointer",json!({"phase":"up","x":x,"y":y,"shift":event.modifiers.shift,"alt":event.modifiers.alt,"ctrl":event.modifiers.control}));
    }
    fn wheel(&mut self, event: &ScrollWheelEvent, _: &mut Window, cx: &mut Context<Self>) {
        let delta = event.delta.pixel_delta(px(20.));
        if event.modifiers.control || event.modifiers.platform {
            let world = self.world(event.position);
            let o = self.bounds.get().origin;
            self.zoom = (self.zoom * (-f64::from(delta.y) * 0.005).exp()).clamp(0.05, 30.);
            self.scroll = (
                f64::from(event.position.x - o.x) / self.zoom - world.0,
                f64::from(event.position.y - o.y) / self.zoom - world.1,
            );
        } else if event.modifiers.shift {
            self.scroll.0 += f64::from(delta.x + delta.y) / self.zoom;
        } else {
            self.scroll.0 += f64::from(delta.x) / self.zoom;
            self.scroll.1 += f64::from(delta.y) / self.zoom;
        }
        self.viewport();
        cx.notify();
    }
    fn fit(&mut self, selected: bool, cx: &mut Context<Self>) {
        let ids = self.ids();
        let layers = self
            .layers
            .iter()
            .filter(|l| !selected || ids.contains(&l.layer.id))
            .collect::<Vec<_>>();
        if layers.is_empty() {
            self.zoom = 1.;
            self.scroll = (0., 0.);
            self.viewport();
            cx.notify();
            return;
        }
        let minx = layers
            .iter()
            .map(|l| l.layer.x)
            .fold(f64::INFINITY, f64::min);
        let miny = layers
            .iter()
            .map(|l| l.layer.y)
            .fold(f64::INFINITY, f64::min);
        let maxx = layers
            .iter()
            .map(|l| l.layer.x + l.layer.width)
            .fold(f64::NEG_INFINITY, f64::max);
        let maxy = layers
            .iter()
            .map(|l| l.layer.y + l.layer.height)
            .fold(f64::NEG_INFINITY, f64::max);
        let b = self.bounds.get();
        self.zoom = (((f64::from(b.size.width) - 380.) / (maxx - minx).max(1.))
            .min((f64::from(b.size.height) - 180.) / (maxy - miny).max(1.)))
        .clamp(0.05, 3.);
        self.scroll = (
            (f64::from(b.size.width) / self.zoom - minx - maxx) / 2.,
            (f64::from(b.size.height) / self.zoom - miny - maxy) / 2.,
        );
        self.viewport();
        cx.notify();
    }
    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let k = event.keystroke.key.as_str();
        let m = event.keystroke.modifiers;
        if k == "tab" {
            if m.shift {
                window.focus_prev(cx);
            } else {
                window.focus_next(cx);
            }
            cx.stop_propagation();
            return;
        }
        let query_focused = self
            .search_input
            .as_ref()
            .is_some_and(|i| i.focus_handle(cx).is_focused(window))
            || self
                .command_input
                .as_ref()
                .is_some_and(|i| i.focus_handle(cx).is_focused(window))
            || self
                .element_link_input
                .as_ref()
                .is_some_and(|i| i.focus_handle(cx).is_focused(window))
            || self.assets.open
                && [
                    self.assets.input.as_ref(),
                    self.assets.context_input.as_ref(),
                ]
                .into_iter()
                .flatten()
                .any(|i| i.focus_handle(cx).is_focused(window));
        if query_focused && k != "escape" {
            if self.interface("commandPaletteOpen") {
                match k {
                    "down" => {
                        self.command_index = self.command_index.saturating_add(1);
                        cx.notify();
                    }
                    "up" => {
                        self.command_index = self.command_index.saturating_sub(1);
                        cx.notify();
                    }
                    _ => {}
                }
            }
            return;
        }
        if self.dialog.is_some() {
            if self.eyedropper && k == "escape" {
                self.eyedropper = false;
                cx.notify();
                return;
            }
            if k == "s"
                && (m.control || m.platform)
                && matches!(self.dialog, Some(Dialog::Text { .. }))
            {
                self.commit(window, cx);
                if m.shift {
                    self.save_as("excalidraw", cx);
                } else {
                    self.client.send("save", json!({}));
                }
                return;
            }
            if k == "escape" {
                self.cancel_dialog(window, cx);
            }
            if k == "enter" && (m.control || m.platform) {
                self.commit(window, cx);
            }
            return;
        }
        if m.control || m.platform {
            match k {
                "s"=>{if m.shift{self.save_as("excalidraw",cx);}else{self.client.send("save",json!({}));}},
                "o"=>self.open("import_file", cx),"z"=>self.client.send(if m.shift{"redo"}else{"undo"},json!({})),"y"=>self.client.send("redo",json!({})),
                "g"=>self.client.send(if m.shift{"ungroup"}else{"group"},json!({})),"d"=>self.client.send("duplicate",json!({})),
                "a"=>self.client.send("select",json!({"ids":self.elements().iter().filter(|e|e["isDeleted"]!=true).filter_map(|e|e["id"].as_str()).collect::<Vec<_>>()})),
                "c"|"x"=>self.client.send(if k=="c"{"copy"}else{"cut"},json!({})),
                "v"=>self.paste_clipboard(cx),
                "k"=>self.set_interface("hyperlinkOpen",true),
                "f"=>self.set_interface("searchOpen",true),
                "/"=>self.set_interface("commandPaletteOpen",true),
                "p" if m.shift=>self.set_interface("commandPaletteOpen",true),
                "0"=>{self.zoom=1.;self.viewport();cx.notify();},
                "="|"+"=>{self.zoom=(self.zoom*1.2).min(30.);self.viewport();cx.notify();},"-"=>{self.zoom=(self.zoom/1.2).max(0.05);self.viewport();cx.notify();},_=>self.client.send("ui.key",json!({"key":k,"ctrl":true,"shift":m.shift,"alt":m.alt}))
            }
            return;
        }
        match k {
            "space" if self.focus.is_focused(window) => self.space = true,
            "escape" => {
                self.pending_text = false;
                self.text_request = self.text_request.wrapping_add(1);
                self.menu = false;
                self.context_menu = None;
                self.context_request = self.context_request.wrapping_add(1);
                self.library = false;
                self.export_open = false;
                self.assets.open = false;
                self.client.send("set_interface",json!({"searchOpen":false,"statsOpen":false,"hyperlinkOpen":false,"shapeSwitchOpen":false,"shortcutsOpen":false,"commandPaletteOpen":false}));
                self.client.send("ui.key", json!({"key":"Escape"}));
                cx.notify();
            }
            "delete" | "backspace" => self.client.send(
                "ui.key",
                json!({"key":if k=="delete"{"Delete"}else{"Backspace"}}),
            ),
            "1" if m.shift => self.fit(false, cx),
            "2" if m.shift => self.fit(true, cx),
            "?" => {
                self.set_interface("shortcutsOpen", true);
            }
            "left" | "right" | "up" | "down" => self.client.send(
                "ui.key",
                json!({"key":format!("Arrow{}{}",&k[..1].to_uppercase(),&k[1..]),"shift":m.shift,"alt":m.alt}),
            ),
            "enter" if self.snapshot.as_ref().is_some_and(|s|s.ui["multiElementId"].is_string() || s.ui["elementLink"].is_object()) => self.client.send("ui.key",json!({"key":"Enter","shift":m.shift,"alt":m.alt})),
            _ => {
                if k == "9" {
                    self.tool_select("image", window, cx);
                } else if k != "enter" && k != "space" {
                    self.client
                        .send("ui.key", json!({"key":k,"shift":m.shift,"alt":m.alt}));
                }
            }
        }
    }
    fn release_modifiers(&self, modifiers: gpui::Modifiers) {
        for (key, released) in [
            ("Control", !modifiers.control && !modifiers.platform),
            ("Alt", !modifiers.alt),
        ] {
            if released {
                self.client.send("ui.key",json!({"key":key,"phase":"up","ctrl":modifiers.control||modifiers.platform,"alt":modifiers.alt,"shift":modifiers.shift}));
            }
        }
    }
    fn commit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.dialog, Some(Dialog::Help)) {
            self.set_interface("shortcutsOpen", false);
        }
        match self.dialog.take() {
            Some(Dialog::Color {picker,key}) => {
                let value=picker.read(cx).color();
                if key=="viewBackgroundColor" {self.client.send("run_action",json!({"name":"changeViewBackgroundColor","data":{"viewBackgroundColor":value}}));}
                else {self.style(&key,json!(value));}
                self.eyedropper=false;
            },
            Some(Dialog::Text {
                input, session_id, ..
            }) => {
                let text = input.read(cx).content.to_string();
                self.client
                    .send("update_text", json!({"sessionId":session_id,"text":text}));
                self.client
                    .send("finish_text_edit", json!({"sessionId":session_id}));
            }
            Some(Dialog::Unsaved(action)) => {
                self.after_save = Some(action);
                self.client.send("save", json!({}));
            }
            Some(Dialog::Mermaid{input})=>self.client.send("import_mermaid",json!({"definition":input.read(cx).content.as_ref(),"x":self.pointer.0,"y":self.pointer.1})),
            Some(Dialog::Action { form, name }) => {
                match form.read(cx).value(cx) {
                    Ok(data) => self
                        .client
                        .send("run_action", json!({"name":name,"data":data})),
                    Err(error) => {self.error=Some(error.to_string());self.dialog=Some(Dialog::Action{form,name});cx.notify();return;},
                }
            }
            Some(Dialog::Property {
                input,
                key,
                string_value,
            }) => {
                let text = input.read(cx).content.to_string();
                let value = if string_value {
                    Ok(json!(text))
                } else {
                    serde_json::from_str::<Value>(&text)
                };
                match value {
                    Ok(value) => {
                        if ["x", "y", "width", "height", "angle", "name", "crop", "link"]
                            .contains(&key.as_str())
                        {
                            self.client.send("update_elements", json!({"updates": self.ids().into_iter().map(|id| json!({"id":id,"fields":{key.clone():value.clone()}})).collect::<Vec<_>>() }));
                        } else {
                            self.style(&key, value);
                        }
                    }
                    Err(error) => self.error = Some(format!("Invalid property value: {error}")),
                }
            }
            _ => {}
        }
        self.focus.focus(window, cx);
        cx.notify();
    }
    fn open(&mut self, method: &'static str, cx: &mut Context<Self>) {
        let prompt = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: None,
        });
        let client = self.client.clone();
        let position = self.pointer;
        cx.spawn(async move |editor, cx| match prompt.await {
            Ok(Ok(Some(paths))) => {
                if let Some(path) = paths.first() {
                    if method == "import_file" {
                        let path = path.clone();
                        let _ = editor
                            .update(cx, |e, cx| e.request_pending(PendingAction::Open(path), cx));
                    } else {
                        client.send(method, json!({"path":path,"x":position.0,"y":position.1}));
                    }
                }
            }
            Ok(Err(e)) => {
                let _ = editor.update(cx, |ed, cx| {
                    ed.error = Some(e.to_string());
                    cx.notify();
                });
            }
            _ => {}
        })
        .detach();
    }
    fn save_as(&mut self, format: &str, cx: &mut Context<Self>) {
        let directory = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_default();
        let prompt = cx.prompt_for_new_path(&directory, Some(&format!("drawing.{format}")));
        let client = self.client.clone();
        let format = format.to_owned();
        let ids = if self.export_selected {
            Some(self.ids())
        } else {
            None
        };
        cx.spawn(async move |editor, cx| match prompt.await {
            Ok(Ok(Some(path))) => {
                if !path
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case(&format))
                {
                    let _ = editor.update(cx, |e, cx| {
                        e.error = Some(format!("Choose a .{format} filename"));
                        cx.notify();
                    });
                    return;
                }
                let mut params = json!({"path":path,"format":format});
                if let Some(ids) = ids {
                    params["ids"] = json!(ids);
                }
                client.send(
                    if format == "excalidraw" {
                        "save"
                    } else {
                        "export_file"
                    },
                    params,
                );
            }
            Ok(Err(e)) => {
                let _ = editor.update(cx, |ed, cx| {
                    ed.error = Some(e.to_string());
                    cx.notify();
                });
            }
            _ => {}
        })
        .detach();
    }
    fn inspector(&self, cx: &mut Context<Self>) -> gpui::Div {
        properties::inspector(self, cx)
    }
    fn drop_files(&mut self, paths: &[PathBuf], position: (f64, f64), cx: &mut Context<Self>) {
        if self.dialog.is_some() || self.interface("viewMode") {
            return;
        }
        for (index, path) in paths.iter().enumerate() {
            self.drop_request = self.drop_request.wrapping_add(1);
            self.drop_positions.insert(
                self.drop_request,
                (
                    position.0 + index as f64 * 20.,
                    position.1 + index as f64 * 20.,
                ),
            );
            self.client
                .send_with_context("inspect_file", json!({"path":path}), self.drop_request);
        }
        cx.notify();
    }
    fn request_pending(&mut self, action: PendingAction, cx: &mut Context<Self>) {
        self.pending_check = Some(action);
        self.client.send("get_state", json!({}));
        cx.notify();
    }
    fn request_close(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if matches!(self.dialog, Some(Dialog::Text { .. })) {
            self.commit(window, cx);
        }
        self.request_pending(PendingAction::Close, cx);
        false
    }
    fn open_document(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        self.status = "Opening drawing".into();
        let (sender, receiver) = async_channel::bounded(1);
        std::thread::spawn(move || {
            let result = std::process::Command::new("bun")
                .arg(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("agent/cli.ts"))
                .arg("--file")
                .arg(path)
                .arg("gui")
                .output()
                .map_err(|e| e.to_string())
                .and_then(|output| {
                    if output.status.success() {
                        Ok(())
                    } else {
                        Err(String::from_utf8_lossy(&output.stderr).into_owned())
                    }
                });
            let _ = sender.send_blocking(result);
        });
        cx.spawn(async move |editor, cx| {
            if let Ok(result) = receiver.recv().await {
                let _ = editor.update(cx, |e, cx| {
                    match result {
                        Ok(()) => {
                            e.after_save = Some(PendingAction::Close);
                            e.resume_after_save = true;
                        }
                        Err(error) => e.error = Some(format!("Could not open drawing: {error}")),
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }
}
impl Render for Editor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(submit) = self.pending_submit.take() {
            match submit {
                Submit::Dialog => self.commit(window, cx),
                Submit::Search => {
                    if let Some(id) = self.search_results["matches"][0]["id"].as_str() {
                        self.client.send("select", json!({"ids":[id]}));
                        self.client
                            .send("run_action", json!({"name":"zoomToFitSelectionInViewport"}));
                    }
                }
                Submit::Command => {
                    if let Some(name) = self
                        .filtered_actions(cx)
                        .get(self.command_index)
                        .and_then(|a| a["name"].as_str())
                        .map(str::to_owned)
                    {
                        self.invoke_action(&name, window, cx);
                        self.set_interface("commandPaletteOpen", false);
                    }
                }
            }
        }
        if self.interface("laserActive") && !self.laser_frame_pending {
            self.laser_frame_pending = true;
            let editor = cx.weak_entity();
            window.on_next_frame(move |_, cx| {
                let _ = editor.update(cx, |e, _| e.client.send("ui.animate", json!({})));
            });
            window.request_animation_frame();
        }
        if self.resume_after_save {
            self.resume_after_save = false;
            if let Some(action) = self.after_save.take() {
                match action {
                    PendingAction::Close => window.remove_window(),
                    PendingAction::Open(path) => self.open_document(path, cx),
                }
            }
        }
        if self.focus_text {
            if let Some(Dialog::Text { input, .. }) = &self.dialog {
                input.focus_handle(cx).focus(window, cx);
            }
            if let Some(Dialog::Color { picker, .. }) = &self.dialog {
                picker.focus_handle(cx).focus(window, cx);
            }
            self.focus_text = false;
        }
        if let Some(color) = self.sampled_color.take()
            && let Some(Dialog::Color { picker, .. }) = &self.dialog
        {
            let result = picker.update(cx, |picker, cx| picker.set_color(&color, window, cx));
            if let Err(error) = result {
                self.error = Some(error.to_string());
            }
        }
        let p = self.palette();
        let layers = if let Some(Dialog::Text { id, .. }) = &self.dialog {
            self.layers
                .iter()
                .filter(|layer| layer.layer.id != *id)
                .map(|layer| {
                    self.editing_layer
                        .as_ref()
                        .filter(|editing| editing.layer.id == layer.layer.id)
                        .unwrap_or(layer)
                        .clone()
                })
                .collect::<Vec<_>>()
        } else {
            self.layers.clone()
        };
        let zoom = self.zoom as f32;
        let scroll = self.scroll;
        let store = self.bounds.clone();
        let feedback_ui = self
            .snapshot
            .as_ref()
            .map(|s| s.ui.clone())
            .unwrap_or(Value::Null);
        let selected = self.ids();
        let feedback_elements = self
            .elements()
            .iter()
            .filter(|e| selected.iter().any(|id| e["id"] == *id))
            .cloned()
            .collect::<Vec<_>>();
        let grid = self
            .snapshot
            .as_ref()
            .and_then(|s| s.ui["gridSize"].as_f64());
        let background = self
            .snapshot
            .as_ref()
            .and_then(|s| {
                s.ui["background"]
                    .as_str()
                    .or_else(|| s.document["appState"]["viewBackgroundColor"].as_str())
            })
            .and_then(|s| u32::from_str_radix(s.trim_start_matches('#'), 16).ok())
            .unwrap_or(p.bg);
        let client = self.client.clone();
        let weak = cx.weak_entity();
        let board = canvas(
            move |bounds, _, _| {
                if store.get().size!=bounds.size {
                    client.send("set_viewport",json!({"width":f64::from(bounds.size.width),"height":f64::from(bounds.size.height)}));
                }
                store.set(bounds);
            },
            move |bounds, _, window, cx| {
                window.paint_quad(fill(bounds, rgb(background)));
                if let Some(grid) = grid {
                    let spacing = grid as f32 * zoom;
                    if spacing >= 8. {
                        let mut x =
                            f32::from(bounds.left()) + (scroll.0 as f32 * zoom).rem_euclid(spacing);
                        while x < f32::from(bounds.right()) {
                            let mut y = f32::from(bounds.top())
                                + (scroll.1 as f32 * zoom).rem_euclid(spacing);
                            while y < f32::from(bounds.bottom()) {
                                window.paint_quad(fill(
                                    Bounds::new(point(px(x), px(y)), size(px(1.), px(1.))),
                                    rgb(p.border),
                                ));
                                y += spacing;
                            }
                            x += spacing;
                        }
                    }
                }
                for painted in &layers {
                    if let Err(error) = painted.paint(bounds, zoom, scroll, window) {
                        let weak=weak.clone();let message=format!("Drawing failed: {error:#}");
                        cx.defer(move|cx|{let _=weak.update(cx,|editor,cx|{if editor.error.as_ref()!=Some(&message){editor.error=Some(message);cx.notify();}});});
                    }
                }
                feedback::paint(&feedback_ui,&feedback_elements,bounds,zoom,scroll,p.accent,window);
            },
        )
        .size_full();
        let filename = self
            .snapshot
            .as_ref()
            .and_then(|s| s.file_path.as_deref())
            .and_then(|s| std::path::Path::new(s).file_stem())
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Untitled".into());
        let mut root = div()
            .id("cutboard-editor")
            .role(gpui::Role::Application)
            .aria_label("Cutboard Native")
            .size_full()
            .relative()
            .bg(rgb(p.bg))
            .text_color(rgb(p.ink))
            .font_family("Inter")
            .text_size(px(13.))
            .track_focus(&self.focus)
            .key_context("Canvas")
            .on_key_down(cx.listener(Self::key))
            .on_key_up(cx.listener(|e, event: &gpui::KeyUpEvent, _, _| {
                if event.keystroke.key == "space" {
                    e.space = false;
                }
                if ["control", "ctrl", "alt"].contains(&event.keystroke.key.as_str()) {
                    e.release_modifiers(event.keystroke.modifiers);
                }
            }))
            .on_modifiers_changed(cx.listener(|e, event: &gpui::ModifiersChangedEvent, _, _| {
                e.release_modifiers(event.modifiers);
            }))
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .child(board)
                    .debug_selector(|| "native-canvas".to_owned())
                    .on_mouse_down(MouseButton::Left, cx.listener(Self::down))
                    .on_mouse_down(MouseButton::Middle, cx.listener(Self::down))
                    .on_mouse_down(MouseButton::Right, cx.listener(Self::down))
                    .on_mouse_move(cx.listener(Self::movement))
                    .on_mouse_up(MouseButton::Left, cx.listener(Self::up))
                    .on_mouse_up_out(MouseButton::Left, cx.listener(Self::up))
                    .on_mouse_up(MouseButton::Middle, cx.listener(Self::up))
                    .on_scroll_wheel(cx.listener(Self::wheel)),
            )
            .on_drop(
                cx.listener(|editor, paths: &gpui::ExternalPaths, window, cx| {
                    let position = editor.world(window.mouse_position());
                    editor.drop_files(paths.paths(), position, cx);
                }),
            );
        let chrome = div()
            .size_full()
            .child(
                div()
                    .absolute()
                    .left_4()
                    .top_4()
                    .flex()
                    .gap_2()
                    .items_center()
                    .child(
                        self.button("menu", "Menu", self.menu)
                            .bg(rgb(p.panel))
                            .border_1()
                            .border_color(rgb(p.border))
                            .on_click(cx.listener(|e, _, _, cx| {
                                e.context_menu = None;
                                e.context_request = e.context_request.wrapping_add(1);
                                e.menu = !e.menu;
                                cx.notify();
                            })),
                    )
                    .child(filename),
            )
            .child(
                div()
                    .absolute()
                    .top_3()
                    .left(px(240.))
                    .right(px(150.))
                    .flex()
                    .justify_center()
                    .child(
                        div()
                            .occlude()
                            .flex()
                            .items_center()
                            .gap_1()
                            .p_1()
                            .bg(rgb(p.panel))
                            .border_1()
                            .border_color(rgb(p.border))
                            .rounded_lg()
                            .child(
                                self.button(
                                    "tool-lock",
                                    if self.interface("toolLocked") {
                                        "Unlock tool"
                                    } else {
                                        "Lock tool"
                                    },
                                    self.interface("toolLocked"),
                                )
                                .on_click(cx.listener(
                                    |e, _, _, _| {
                                        e.client.send(
                                            "set_tool_lock",
                                            json!({"locked":!e.interface("toolLocked")}),
                                        )
                                    },
                                )),
                            )
                            .children(TOOLS.iter().map(|(tool, name, shortcut)| {
                                self.tool_button(tool, name, shortcut).on_click(
                                    cx.listener(move |e, _, w, cx| e.tool_select(tool, w, cx)),
                                )
                            })),
                    ),
            )
            .child(
                div()
                    .absolute()
                    .top_4()
                    .right_4()
                    .flex()
                    .gap_2()
                    .child(
                        self.button("assets", "Assets", self.assets.open)
                            .debug_selector(|| "assets".to_owned())
                            .on_click(cx.listener(|e, _, _, cx| {
                                e.assets.open = !e.assets.open;
                                if e.assets.open {
                                    e.library = false;
                                    e.client.send("asset_list", json!({}));
                                }
                                cx.notify();
                            })),
                    )
                    .child(
                        self.button("library", "Library", self.library)
                            .bg(rgb(p.panel))
                            .on_click(cx.listener(|e, _, _, cx| {
                                e.library = !e.library;
                                if e.library {
                                    e.assets.open = false;
                                }
                                if e.library {
                                    e.client.send("library_get", json!({}));
                                }
                                cx.notify();
                            })),
                    ),
            )
            .child(
                div()
                    .absolute()
                    .bottom_4()
                    .left_4()
                    .occlude()
                    .flex()
                    .gap_1()
                    .bg(rgb(p.panel))
                    .rounded_lg()
                    .border_1()
                    .border_color(rgb(p.border))
                    .child(
                        self.button("minus", "-", false)
                            .on_click(cx.listener(|e, _, _, cx| {
                                e.zoom = (e.zoom / 1.2).max(0.05);
                                e.viewport();
                                cx.notify();
                            })),
                    )
                    .child(
                        self.button("zoom", format!("{}%", (self.zoom * 100.).round()), false)
                            .on_click(cx.listener(|e, _, _, cx| {
                                e.zoom = 1.;
                                e.viewport();
                                cx.notify();
                            })),
                    )
                    .child(
                        self.button("plus", "+", false)
                            .on_click(cx.listener(|e, _, _, cx| {
                                e.zoom = (e.zoom * 1.2).min(30.);
                                e.viewport();
                                cx.notify();
                            })),
                    )
                    .child(
                        self.button("undo", "Undo", false)
                            .when(self.snapshot.as_ref().is_none_or(|s| !s.can_undo), |d| {
                                d.opacity(0.4)
                            })
                            .on_click(cx.listener(|e, _, _, _| e.client.send("undo", json!({})))),
                    )
                    .child(
                        self.button("redo", "Redo", false)
                            .when(self.snapshot.as_ref().is_none_or(|s| !s.can_redo), |d| {
                                d.opacity(0.4)
                            })
                            .on_click(cx.listener(|e, _, _, _| e.client.send("redo", json!({})))),
                    ),
            )
            .child(
                div()
                    .absolute()
                    .right_4()
                    .bottom_4()
                    .flex()
                    .items_center()
                    .gap_3()
                    .child(
                        div()
                            .text_size(px(11.))
                            .text_color(rgb(p.muted))
                            .child(self.status.clone()),
                    )
                    .child(
                        self.button("help", "?", false)
                            .on_click(cx.listener(|e, _, _, _| {
                                e.set_interface("shortcutsOpen", true);
                            })),
                    ),
            );
        let selecting_link = self
            .snapshot
            .as_ref()
            .is_some_and(|s| s.ui["elementLink"].is_object());
        if !self.interface("zenMode") && !selecting_link {
            root = root.child(chrome);
            if let Some(hints) = self
                .snapshot
                .as_ref()
                .and_then(|s| s.ui["hints"].as_str())
                .filter(|hint| !hint.is_empty())
            {
                root = root.child(
                    div()
                        .absolute()
                        .top(px(65.))
                        .left(px(240.))
                        .right(px(150.))
                        .text_size(px(12.))
                        .text_color(rgb(p.muted))
                        .text_center()
                        .child(hints.to_owned()),
                );
            }
        } else if self.interface("zenMode") {
            root = root.child(
                div().absolute().bottom_4().right_4().child(
                    self.button("exit-zen", "Exit zen mode", false)
                        .on_click(cx.listener(|e, _, _, _| e.set_interface("zenMode", false))),
                ),
            );
        }
        if !self.interface("zenMode")
            && !self.interface("viewMode")
            && !selecting_link
            && self.tool() != "hand"
            && self.tool() != "laser"
        {
            root = root.child(self.inspector(cx));
        }
        if self.menu {
            let mut menu = div()
                .absolute()
                .occlude()
                .left_4()
                .top(px(62.))
                .w(px(230.))
                .p_2()
                .flex()
                .flex_col()
                .bg(rgb(p.panel))
                .rounded_lg()
                .border_1()
                .border_color(rgb(p.border));
            menu = menu
                .child(
                    self.button("open", "Open...    Ctrl+O", false)
                        .on_click(cx.listener(|e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.open("import_file", cx);
                        })),
                )
                .child(
                    self.button("save", "Save    Ctrl+S", false)
                        .on_click(cx.listener(|e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.client.send("save", json!({}));
                            cx.notify();
                        })),
                )
                .child(
                    self.button("saveas", "Save as...", false)
                        .on_click(cx.listener(|e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.save_as("excalidraw", cx);
                        })),
                )
                .child(
                    self.button("fit", "Zoom to fit    Shift+1", false)
                        .on_click(cx.listener(|e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.fit(false, cx);
                        })),
                )
                .child(
                    self.button("grid", "Toggle grid", false)
                        .on_click(cx.listener(|e, _, w, cx| {
                            let on = e
                                .snapshot
                                .as_ref()
                                .is_some_and(|s| s.ui["gridSize"].is_number());
                            e.client.send(
                                "set_viewport",
                                json!({"gridSize":if on{Value::Null}else{json!(20)}}),
                            );
                            e.menu = false;
                            e.focus.focus(w, cx);
                            cx.notify();
                        })),
                )
                .child(
                    self.button("theme", "Toggle dark mode", false)
                        .on_click(cx.listener(|e, _, w, cx| {
                            let dark = e.snapshot.as_ref().is_some_and(|s| s.ui["theme"] == "dark");
                            e.client.send(
                                "set_viewport",
                                json!({"theme":if dark{"light"}else{"dark"}}),
                            );
                            e.menu = false;
                            e.focus.focus(w, cx);
                            cx.notify();
                        })),
                );
            menu = menu.child(self.button("export", "Export image...", false).on_click(
                cx.listener(|e, _, w, cx| {
                    e.menu = false;
                    e.focus.focus(w, cx);
                    e.export_open = true;
                    cx.notify();
                }),
            ));
            menu = menu.child(
                self.button("mermaid", "Mermaid diagram...", false)
                    .on_click(cx.listener(|e, _, w, cx| {
                        e.menu = false;
                        e.focus.focus(w, cx);
                        let input =
                            cx.new(|cx| TextInput::new("flowchart LR\n  A[Start] --> B[Done]", cx));
                        input.focus_handle(cx).focus(w, cx);
                        e.dialog = Some(Dialog::Mermaid { input });
                        cx.notify();
                    })),
            );
            for (key, label) in [
                ("zenMode", "Zen mode"),
                ("viewMode", "View mode"),
                ("statsOpen", "Statistics"),
                ("searchOpen", "Search"),
                ("commandPaletteOpen", "Find an action"),
            ] {
                menu = menu.child(
                    self.button(format!("menu-{key}"), label, self.interface(key))
                        .on_click(cx.listener(move |e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.set_interface(key, !e.interface(key));
                            cx.notify();
                        })),
                );
            }
            root = root.child(menu);
        }
        if self.library {
            root = root.child(self.library_panel(cx));
        }
        if self.context_menu.is_some() {
            root = root.child(self.context_panel(cx));
        }
        let selected_ids = self.ids();
        if !selecting_link
            && self.dialog.is_none()
            && selected_ids.len() == 1
            && let Some(element) = self.elements().iter().find(|element| {
                selected_ids[0] == element["id"]
                    && element["link"]
                        .as_str()
                        .is_some_and(|link| !link.is_empty())
            })
            && let Some(bounds) = self
                .snapshot
                .as_ref()
                .and_then(|s| s.ui["selectionBounds"].as_array())
                .filter(|bounds| bounds.len() == 4)
        {
            let id = element["id"].as_str().unwrap_or_default().to_owned();
            let x = ((bounds[2].as_f64().unwrap_or(0.) + self.scroll.0) * self.zoom + 8.)
                .clamp(8., (f64::from(self.bounds.get().size.width) - 100.).max(8.));
            let y = ((bounds[1].as_f64().unwrap_or(0.) + self.scroll.1) * self.zoom).max(80.);
            root = root.child(
                div()
                    .absolute()
                    .left(px(x as f32))
                    .top(px(y as f32))
                    .bg(rgb(p.panel))
                    .border_1()
                    .border_color(rgb(p.border))
                    .rounded_md()
                    .child(
                        self.button("follow-link", "Open link", false)
                            .on_click(cx.listener(move |e, _, w, cx| {
                                e.focus.focus(w, cx);
                                e.client.send("follow_link", json!({"id":id}));
                            })),
                    ),
            );
        }
        if selecting_link {
            root = root.child(self.element_link_panel(window, cx));
        } else {
            self.element_link_input = None;
        }
        if self.assets.open {
            root = root.child(self.assets_panel(window, cx));
        }
        if let Some(error) = &self.error {
            root = root.child(
                div()
                    .absolute()
                    .bottom(px(62.))
                    .occlude()
                    .left(px(240.))
                    .right_4()
                    .p_3()
                    .bg(rgb(p.panel))
                    .border_1()
                    .border_color(rgb(0xe03131))
                    .rounded_md()
                    .text_color(rgb(0xe03131))
                    .child(error.clone())
                    .id("error")
                    .on_click(cx.listener(|e, _, _, cx| {
                        e.error = None;
                        cx.notify();
                    })),
            );
        }
        if let Some(Dialog::Text {
            input, id, x, y, ..
        }) = &self.dialog
        {
            let element = self.elements().iter().find(|e| e["id"] == *id);
            let x = element.and_then(|e| e["x"].as_f64()).unwrap_or(*x);
            let y = element.and_then(|e| e["y"].as_f64()).unwrap_or(*y);
            let width = element
                .and_then(|e| e["width"].as_f64())
                .unwrap_or(240.)
                .max(120.);
            let font_size = element.and_then(|e| e["fontSize"].as_f64()).unwrap_or(20.) as f32
                * self.zoom as f32;
            let family = text_input::native_font_family(
                element.and_then(|e| e["fontFamily"].as_u64()).unwrap_or(5),
            );
            let line_height = element
                .and_then(|e| e["lineHeight"].as_f64())
                .unwrap_or(1.25) as f32;
            let align = match element.and_then(|e| e["textAlign"].as_str()) {
                Some("center") => gpui::TextAlign::Center,
                Some("right") => gpui::TextAlign::Right,
                _ => gpui::TextAlign::Left,
            };
            if input.read(cx).font_size != font_size
                || input.read(cx).font_family != family
                || input.read(cx).line_height != line_height
                || input.read(cx).text_align != align
            {
                input.update(cx, |i, cx| {
                    i.font_size = font_size;
                    i.font_family = family;
                    i.line_height = line_height;
                    i.text_align = align;
                    cx.notify();
                });
            }
            let color = self
                .snapshot
                .as_ref()
                .and_then(|s| s.ui["editingTextColor"].as_str())
                .and_then(|c| gpui::Rgba::try_from(c).ok())
                .unwrap_or_else(|| rgb(p.ink));
            let opacity = element.and_then(|e| e["opacity"].as_f64()).unwrap_or(100.) as f32 / 100.;
            root = root.child(
                div()
                    .absolute()
                    .left(px(((x + self.scroll.0) * self.zoom) as f32))
                    .occlude()
                    .top(px(((y + self.scroll.1) * self.zoom) as f32))
                    .w(px((width * self.zoom) as f32 + 12.))
                    .min_h(px(30.))
                    .text_color(color)
                    .opacity(opacity)
                    .child(input.clone()),
            );
        }
        root = root.child(self.auxiliary_panels(window, cx));
        if self.interface("shortcutsOpen") && self.dialog.is_none() {
            self.dialog = Some(Dialog::Help);
        }
        if !self.interface("shortcutsOpen") && matches!(self.dialog, Some(Dialog::Help)) {
            self.dialog = None;
        }
        if let Some(dialog) = &self.dialog {
            let (title, input) = match dialog {
                Dialog::Text { input, .. } => ("Edit text", Some(input.clone())),
                Dialog::Property { input, .. } => ("Edit property", Some(input.clone())),
                Dialog::Action { .. } => ("Change property", None),
                Dialog::Color { .. } => ("Choose color", None),
                Dialog::Mermaid { input } => ("Mermaid diagram", Some(input.clone())),
                Dialog::Help => ("Keyboard shortcuts", None),
                Dialog::Unsaved(_) => ("Save changes?", None),
            };
            let mut modal = div()
                .w(px(500.))
                .p_5()
                .bg(rgb(p.panel))
                .rounded_lg()
                .border_1()
                .border_color(rgb(p.border))
                .flex()
                .flex_col()
                .gap_4()
                .child(title);
            if let Dialog::Action { form, .. } = dialog {
                modal = modal.child(form.clone());
            }
            if let Dialog::Color { picker, .. } = dialog {
                modal = modal.child(picker.clone());
            }
            if let Some(input) = input {
                modal = modal.child(
                    div()
                        .border_1()
                        .border_color(rgb(p.border))
                        .rounded_md()
                        .child(input),
                );
            } else if matches!(dialog, Dialog::Help) {
                modal=modal.child("V Select   R Rectangle   D Diamond   O Ellipse\nA Arrow   L Line   P Draw   T Text   E Eraser\nSpace + drag to pan. Ctrl + wheel to zoom.\nShift+1 Fit drawing. Shift+2 Fit selection.\nCtrl+Z Undo. Ctrl+Shift+Z Redo.\nCtrl+G Group. Ctrl+Shift+G Ungroup.\nCtrl+D Duplicate. Ctrl+/ Find an action. Ctrl+F Search. Ctrl+K Link.");
            }
            if let Dialog::Unsaved(action) = dialog {
                let save_action = action.clone();
                let discard_action = action.clone();
                modal = modal.child("Your drawing has unsaved changes.").child(
                    div()
                        .flex()
                        .justify_end()
                        .gap_2()
                        .child(
                            self.button("unsaved-cancel", "Cancel", false)
                                .on_click(cx.listener(|e, _, w, cx| e.cancel_dialog(w, cx))),
                        )
                        .child(
                            self.button("unsaved-discard", "Discard", false)
                                .debug_selector(|| "unsaved-discard".to_owned())
                                .on_click(cx.listener(move |e, _, _, cx| {
                                    e.dialog = None;
                                    e.after_save = Some(discard_action.clone());
                                    let mut params = json!({});
                                    if let Some(revision) = e.discard_revision {
                                        params["expectedRevision"] = json!(revision);
                                    }
                                    e.client.send("discard_changes", params);
                                    cx.notify();
                                })),
                        )
                        .child(
                            self.button("unsaved-save", "Save", true)
                                .on_click(cx.listener(move |e, _, _, cx| {
                                    e.dialog = None;
                                    e.after_save = Some(save_action.clone());
                                    e.client.send("save", json!({}));
                                    cx.notify();
                                })),
                        ),
                );
            }
            if !matches!(dialog, Dialog::Unsaved(_)) {
                modal = modal.child(
                    div()
                        .flex()
                        .justify_end()
                        .gap_2()
                        .child(self.button("cancel", "Cancel", false).on_click(cx.listener(
                            |e, _, w, cx| {
                                e.cancel_dialog(w, cx);
                            },
                        )))
                        .child(
                            self.button("done", "Done", true)
                                .debug_selector(|| "dialog-done".to_owned())
                                .on_click(cx.listener(|e, _, w, cx| e.commit(w, cx))),
                        ),
                );
            }
            if !matches!(dialog, Dialog::Text { .. }) && !self.eyedropper {
                root = root.child(
                    div()
                        .absolute()
                        .inset_0()
                        .occlude()
                        .flex()
                        .items_center()
                        .justify_center()
                        .bg(gpui::rgba(0x00000044))
                        .child(modal),
                );
            }
        }
        if self.eyedropper {
            root = root.child(
                div()
                    .absolute()
                    .top(px(65.))
                    .left(px(240.))
                    .p_2()
                    .bg(rgb(p.panel))
                    .child("Click the canvas to sample a color. Esc to cancel."),
            );
        }
        root
    }
}
fn main() -> anyhow::Result<()> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let arg = |key: &str| {
        args.windows(2)
            .find(|a| a[0] == key)
            .map(|a| PathBuf::from(&a[1]))
    };
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "Cutboard Native\n\ncutboard-native [--socket PATH] [--file DRAWING.excalidraw]\n\nAgent commands: bun run agent/cli.ts --help"
        );
        return Ok(());
    }
    let socket = ipc::ensure_service(arg("--socket").as_deref(), arg("--file").as_deref())?;
    let (client, events) = ipc::Client::start(socket);
    let app = gpui_platform::application();
    text_input::register_fonts(&app.text_system())?;
    app.with_assets(assets::Assets).run(move |cx: &mut App| {
        text_input::bind_keys(cx);
        let bounds = Bounds::centered(None, size(px(1440.), px(900.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(gpui::TitlebarOptions {
                    title: Some("Cutboard Native".into()),
                    ..Default::default()
                }),
                app_id: Some("dev.akshar.CutboardNative".into()),
                ..Default::default()
            },
            move |window, cx| {
                let editor = cx.new(|cx| Editor::new(client, events, window, cx));
                let weak = editor.downgrade();
                window.on_window_should_close(cx, move |window, cx| {
                    weak.update(cx, |e, cx| e.request_close(window, cx))
                        .unwrap_or(true)
                });
                editor
            },
        )
        .expect("Could not open Cutboard Native");
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
    });
    Ok(())
}
