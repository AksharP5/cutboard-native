mod action_form;
#[cfg(test)]
mod arrow_label_tests;
#[cfg(test)]
mod arrow_projection_tests;
mod asset_panel;
mod assets;
mod browser_color_chooser;
mod browser_dialogs;
mod browser_downloads;
mod browser_file_chooser;
mod browser_fullscreen;
mod browser_input;
mod browser_option_menu;
mod browser_popups;
#[cfg(test)]
mod camera_tests;
#[cfg(test)]
mod canvas_projection_tests;
mod chart_panel;
mod color_picker;
mod contact_input;
mod cursor_hint;
mod embeds;
mod engine_identity;
mod feedback;
mod font_picker;
#[cfg(test)]
mod font_picker_tests;
mod grid;
mod ipc;
mod launch_ready;
mod library_panel;
mod locale;
mod native_context;
mod opacity_slider;
mod panels;
#[cfg(test)]
mod pen_tests;
mod project_panel;
#[cfg(test)]
mod project_tests;
mod properties;
mod properties_generated;
#[cfg(test)]
#[path = "../vendor/gpui/tests/raw_touch.rs"]
mod raw_touch_tests;
mod render;
mod runtime;
mod text_drafts;
mod text_input;
mod text_recovery;
mod tool_strip;
mod tooltip;
#[cfg(test)]
mod touch_tests;
mod viewport;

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
mod drawing_feedback_tests;
#[cfg(test)]
mod elbow_tests;
#[cfg(test)]
mod embed_tests;
#[cfg(test)]
mod generation_tests;
#[cfg(test)]
mod grid_tests;
#[cfg(test)]
mod native_tests;
#[cfg(test)]
mod scroll_tests;
#[cfg(test)]
mod shape_actions_tests;
#[cfg(test)]
mod tool_lock_tests;
mod tools_generated;
use tools_generated::{TOGGLE_TOOLS, TOOL_SHORTCUTS, TOOLS};

const UI_FONT_ID: u64 = 10;

#[derive(Clone, Copy)]
struct Palette {
    bg: u32,
    panel: u32,
    ink: u32,
    muted: u32,
    border: u32,
    selected: u32,
    accent: u32,
    canvas_control: u32,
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
                canvas_control: 0x232329,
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
                canvas_control: 0xececf4,
            }
        }
    }
}
enum Dialog {
    Browser(browser_dialogs::Open),
    BrowserFiles(browser_file_chooser::Open),
    BrowserOptions(browser_option_menu::Open),
    BrowserColor(browser_color_chooser::Open),
    Text {
        input: gpui::Entity<TextInput>,
        id: String,
        session_id: String,
        revision: u64,
        x: f64,
        y: f64,
    },
    RecoveredText {
        input: gpui::Entity<TextInput>,
        draft_id: String,
    },
    Property {
        input: gpui::Entity<TextInput>,
        key: String,
        string_value: bool,
        ids: Vec<String>,
    },
    Action {
        form: gpui::Entity<action_form::ActionForm>,
        name: String,
        ids: Vec<String>,
    },
    Color {
        picker: gpui::Entity<color_picker::ColorPicker>,
        key: String,
        ids: Vec<String>,
    },
    Mermaid {
        input: gpui::Entity<TextInput>,
    },
    Help,
    Language,
    DeleteLibrary(Vec<String>),
    Unsaved(PendingAction),
}
#[derive(Clone)]
enum PendingAction {
    Close,
    Open(PathBuf),
    NewProject(PathBuf),
    NewPage(PathBuf),
}
enum Submit {
    Browser(browser_dialogs::Decision),
    BrowserColor { epoch: u64, id: String },
    Dialog,
    Command,
    Search,
}
struct PinchGesture {
    zoom: f64,
    scroll: (f64, f64),
    scale: f64,
    anchor: (f64, f64),
}
struct BrowserRestart {
    reply: Option<(String, String)>,
    barrier: Option<u64>,
}
#[derive(serde::Deserialize, Default)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum TextInitialSelection {
    All,
    Point {
        x: f64,
        y: f64,
    },
    Range {
        start: usize,
        end: usize,
    },
    #[default]
    End,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextEditStart {
    session_id: String,
    element_id: String,
    text: String,
    revision: u64,
    #[serde(default)]
    initial_selection: TextInitialSelection,
}
struct PendingTool {
    name: String,
    previous: Option<String>,
    revision: Option<u64>,
}
struct Editor {
    client: ipc::Client,
    snapshot: Option<ipc::Snapshot>,
    launch_ready: Option<launch_ready::Signal>,
    projects: project_panel::State,
    opacity_slider: opacity_slider::State,
    layers: Vec<render::PaintedLayer>,
    editing_layer: Option<render::PaintedLayer>,
    editing_text_layer: Option<render::PaintedLayer>,
    text_feedback_layer: Option<render::PaintedLayer>,
    linear_feedback_layer: Option<render::PaintedLayer>,
    cursor_hint: cursor_hint::State,
    focus: FocusHandle,
    bounds: Rc<Cell<Bounds<Pixels>>>,
    viewport: viewport::Measurements,
    zoom: f64,
    scroll: (f64, f64),
    pan: Option<(Point<Pixels>, (f64, f64))>,
    pinch: Option<PinchGesture>,
    contacts: contact_input::State,
    pending_tool: Option<PendingTool>,
    tool_request: u64,
    viewport_request: Cell<u64>,
    pending_viewport: Cell<Option<u64>>,
    viewport_revision: u64,
    drawing: bool,
    latest_moves: bool,
    space: bool,
    menu: bool,
    more_tools: bool,
    properties_arrowhead: Option<&'static str>,
    context_menu: Option<native_context::ContextMenu>,
    context_request: u64,
    context_position: Point<Pixels>,
    library: bool,
    dialog: Option<Dialog>,
    text_recovery: text_recovery::RecoveryState,
    error: Option<String>,
    status: String,
    pointer: (f64, f64),
    canvas_pointer: Option<Point<Pixels>>,
    hint_pointer: Option<Point<Pixels>>,
    hovered_font: Option<u64>,
    font_picker: font_picker::State,
    pending_text: bool,
    pending_text_up: bool,
    pending_text_edit: Option<TextEditStart>,
    text_request: u64,
    focus_text: bool,
    actions: Vec<Value>,
    search_input: Option<gpui::Entity<TextInput>>,
    command_input: Option<gpui::Entity<TextInput>>,
    search_results: Value,
    stats: Value,
    charts: chart_panel::ChartPanel,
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
    library_state: library_panel::LibraryState,
    locale: locale::Locale,
    locale_revision: String,
    locale_requested: Option<String>,
    assets: asset_panel::AssetPanel,
    pending_color: Option<(String, Vec<String>)>,
    color_request: u64,
    eyedropper: bool,
    sampled_color: Option<String>,
    element_link_input: Option<gpui::Entity<TextInput>>,
    drop_request: u64,
    drop_positions: std::collections::HashMap<u64, (f64, f64)>,
    browser: Option<embeds::Browser>,
    browser_epoch: u64,
    browser_restart: Option<BrowserRestart>,
    browser_text: browser_input::State,
    browser_downloads: browser_downloads::State,
    browser_dialogs: browser_dialogs::State,
    browser_file_chooser: browser_file_chooser::State,
    browser_option_menu: browser_option_menu::State,
    browser_color_chooser: browser_color_chooser::State,
    popup_bounds: Rc<Cell<Bounds<Pixels>>>,
    popup_scale: Rc<Cell<f64>>,
    popup_switcher: bool,
    popup_buttons: std::collections::HashMap<MouseButton, browser_popups::Target>,
    browser_failed: bool,
    browser_fullscreen: Option<String>,
    browser_window_state: browser_fullscreen::WindowState,
    browser_fullscreen_request: Option<browser_fullscreen::Request>,
    embed_activation_token: Option<String>,
    browser_requests: std::collections::HashMap<u64, (String, String)>,
    browser_wheels: std::collections::HashMap<u64, ScrollWheelEvent>,
    pending_browser_requests: std::collections::VecDeque<(String, String, String, Value)>,
    browser_retired: Vec<std::sync::Arc<gpui::RenderImage>>,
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
        cx.spawn_in(window, async move |editor, cx| {
            while let Ok(event) = events.recv().await {
                if editor
                    .update_in(cx, |editor, window, cx| {
                        match event {
                            ipc::Event::BrowserRequest {request_id,host_token,method,mut params} => {
                                if method == "restart" && editor.browser.as_ref().is_some_and(|browser|browser.popups.selected().is_some()) {
                                    editor.client.send("ui.browser_result",json!({"requestId":request_id,"hostToken":host_token,"error":{"code":"POPUP_NOT_SELECTED","message":"Return to Canvas before restarting its browser"}}));
                                } else if method == "restart" {
                                    editor.restart_browser(Some((request_id,host_token)),window,cx);
                                } else if let Err(error) = editor.stamp_browser_request(&method,std::mem::take(&mut params)).map(|stamped| params=stamped) {
                                    editor.client.send("ui.browser_result",json!({"requestId":request_id,"hostToken":host_token,"error":{"code":"STALE_VIEW","message":error.to_string()}}));
                                } else if editor.pending_browser_requests.iter().filter(|request|embeds::reserved_control(&request.2)==embeds::reserved_control(&method)).count() >= if embeds::reserved_control(&method){4}else{32} {
                                    editor.client.send("ui.browser_result",json!({"requestId":request_id,"hostToken":host_token,"error":{"code":"BUSY","message":"The native browser request queue is full"}}));
                                } else {editor.pending_browser_requests.push_back((request_id,host_token,method,params));}
                            },
                            ipc::Event::State(state) => {
                                if editor.snapshot.as_ref().is_some_and(|snapshot|snapshot.engine_pid!=state.snapshot.engine_pid) {editor.pending_viewport.set(None);editor.viewport_revision=0;editor.invalidate_text_requests();editor.drawing=false;editor.latest_moves=false;editor.contacts.forget();editor.pending_tool=None;editor.viewport.invalidate();}
                                if editor.snapshot.as_ref().is_some_and(|current| {
                                    current.engine_pid == state.snapshot.engine_pid
                                        && current.revision > state.snapshot.revision
                                }) {
                                    return;
                                }
                                if editor.snapshot.as_ref().is_none_or(|current| current.file_path != state.snapshot.file_path) {
                                    let name = state.snapshot.file_path.as_deref()
                                        .and_then(|path| std::path::Path::new(path).file_name())
                                        .map(|name| name.to_string_lossy())
                                        .unwrap_or_else(|| "Untitled".into());
                                    window.set_window_title(&format!("{name} | Cutboard Native"));
                                }
                                if let Err(error) = editor.cursor_hint.sync(state.snapshot.engine_pid, &state.snapshot.ui["cursorHint"]) {
                                    editor.cursor_hint = cursor_hint::State::default();
                                    editor.error = Some(format!("Could not show cursor hint: {error:#}"));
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
                                    editor.preserve_ended_text(&state.snapshot, cx);
                                    editor.dialog = None;
                                }
                                editor.sync_text_recovery(&state.snapshot);
                                editor.layers = state.layers;
                                editor.editing_layer = state.editing_layer;
                                editor.editing_text_layer=state.editing_text_layer;
                                editor.text_feedback_layer=state.text_feedback_layer;
                                editor.linear_feedback_layer=state.linear_feedback_layer;
                                if let Some(revision)=state.snapshot.ui["localeRevision"].as_str()
                                    && revision!=editor.locale_revision && editor.locale_requested.as_deref()!=Some(revision) {
                                    editor.locale_requested=Some(revision.to_owned());editor.client.send("get_locales",json!({}));
                                }
                                if editor.assets.open && let Some(revision)=state.snapshot.ui["assetCatalogRevision"].as_str()
                                    && editor.assets.needs_catalog(revision) {editor.client.send("asset_list",json!({}));}
                                if editor.library && let Some(revision)=state.snapshot.ui["libraryRevision"].as_str()
                                    && editor.library_state.needs_refresh(revision) {editor.client.send("library_get",json!({}));}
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
                                let entering_view_mode=state.snapshot.ui["viewMode"]==true && !editor.interface("viewMode");
                                editor.font_picker_snapshot(&state.snapshot, state.elements_changed);
                                editor.opacity_slider_snapshot(&state.snapshot, cx);
                                if editor.pending_tool.as_ref().and_then(|tool| tool.revision).is_some_and(|revision| state.snapshot.revision >= revision) { editor.pending_tool = None; }
                                editor.snapshot = Some(state.snapshot);
                                editor.sync_camera();
                                if entering_view_mode {editor.close_mutating_controls();}
                            }
                            ipc::Event::Error(error) => {
                                editor.cancel_opacity_slider();
                                editor.dismiss_font_picker();
                                editor.cursor_hint = cursor_hint::State::default();
                                editor.browser_fullscreen_request = None;
                                editor.pending_viewport.set(None);
                                editor.viewport.invalidate();
                                editor.invalidate_text_requests();
                                editor.drawing = false;
                                editor.latest_moves = false;
                                editor.contacts.forget();
                                editor.pending_tool = None;
                                editor.drop_positions.clear();
                                editor.assets.connection_error(&error);
                                editor.laser_frame_pending = false;
                                editor.after_save = None;
                                editor.pending_check = None;
                                editor.resume_after_save = false;
                                editor.error = Some(error);
                                editor.text_recovery_error("connection", None, cx);
                            }
                            ipc::Event::CommandError {method,context,code,error}=> {
                                if matches!(method.as_str(), "set_tool" | "select_magicframe_tool" | "ui.key") && context == Some(editor.tool_request) { editor.pending_tool = None; }
                                let opacity_handled = editor.opacity_slider_error(&method, context, code.as_deref());
                                let asset_handled = editor.assets.command_error(&method, &error, context);
                                if matches!(method.as_str(), "project_list" | "project_create" | "page_create") { editor.project_error(context); }
                                if method=="ui.embed_fullscreen" { editor.browser_fullscreen_request=None; }
                                if ["save","discard_changes","get_state"].contains(&method.as_str()) {editor.after_save=None;editor.pending_check=None;editor.resume_after_save=false;}
                                if ["ui.pointer","ui.pointer_moves","ui.key"].contains(&method.as_str()) && (context==Some(editor.text_request) || context.is_none() && !editor.pending_text) {editor.invalidate_text_requests();editor.drawing=false;editor.latest_moves=false;}
                                if method=="set_viewport" && context==editor.pending_viewport.get() {
                                    editor.pending_viewport.set(None);
                                    if let Some(snapshot)=&editor.snapshot {
                                        editor.zoom=snapshot.ui["zoom"].as_f64().unwrap_or(editor.zoom);
                                        editor.scroll=(snapshot.ui["scrollX"].as_f64().unwrap_or(editor.scroll.0),snapshot.ui["scrollY"].as_f64().unwrap_or(editor.scroll.1));
                                    }
                                }
                                if method=="inspect_file" && let Some(context)=context {editor.drop_positions.remove(&context);}
                                if method=="get_color_palette" && context==Some(editor.color_request) {editor.pending_color=None;}
                                if method=="get_locales" {editor.locale_requested=None;}
                                if method=="ui.animate" {editor.laser_frame_pending=false;}
                                if !opacity_handled && !asset_handled { editor.error=Some(format!("{method}: {error}")); }
                                editor.text_recovery_error(&method,context,cx);
                            }
                            ipc::Event::Result {
                                method,
                                value,
                                context,
                            } => {
                                if matches!(method.as_str(), "set_tool" | "select_magicframe_tool" | "ui.key") && context == Some(editor.tool_request) {
                                    if let Some(revision) = value["revision"].as_u64().filter(|revision| editor.snapshot.as_ref().is_none_or(|snapshot| snapshot.revision < *revision)) {
                                        if let Some(tool) = &mut editor.pending_tool { tool.revision = Some(revision); }
                                    } else { editor.pending_tool = None; }
                                }
                                editor.opacity_slider_result(&method, &value, context, cx);
                                if value["browserFullscreen"].is_object() { editor.browser_fullscreen_result(&value, context); }
                                if value["browserPointer"].is_object() {
                                    editor.send_browser("pointer", value["browserPointer"].clone());
                                }
                                if value["browserKey"].is_object() {
                                    editor.send_browser("key", value["browserKey"].clone());
                                }
                                editor.text_recovery_result(&method, &value, context);
                                if method.starts_with("asset_") {
                                    editor.assets.result(&method, &value, context);
                                    if method == "asset_import" {
                                        editor.client.send("asset_list", json!({}));
                                    }
                                }
                                match method.as_str() {
                                    "project_list" | "project_create" | "page_create" => editor.project_result(&method, value.clone(), context, cx),
                                    "get_font_picker" => editor.font_catalog_result(value.clone(), context),
                                    "set_viewport" if context==editor.pending_viewport.get()=> {
                                        editor.pending_viewport.set(None);
                                        editor.viewport_revision=value["revision"].as_u64().unwrap_or(0);
                                        editor.sync_camera();
                                    },
                                    "ui.animate" => editor.laser_frame_pending = false,
                                    "generation_claim" => {
                                        if let Some(job_id) = value["jobId"].as_str() {
                                            editor.client.send("generation_cancel", json!({"jobId": job_id}));
                                        }
                                    },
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
                                    "get_locales"|"set_language"=> {
                                        match editor.locale.update(&value) {
                                            Ok(())=>{
                                                editor.locale_revision=value["localeRevision"].as_str().unwrap_or("").to_owned();
                                                if editor.locale_requested.as_deref()==Some(editor.locale_revision.as_str()) {editor.locale_requested=None;}
                                                editor.client.send("get_actions",json!({}));
                                                if let Some(warnings)=value["warnings"].as_array() && let Some(warning)=warnings.first().and_then(Value::as_str) {editor.error=Some(warning.to_owned());}
                                            },
                                            Err(error)=>editor.error=Some(format!("Cannot load language: {error}")),
                                        }
                                    },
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
                                    "paste"|"add_images" => {
                                        if let Some(warnings) = value["warnings"].as_array() {
                                            let message = warnings.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n");
                                            if !message.is_empty() { editor.error = Some(message); }
                                        }
                                    },
                                    "follow_link" if value["kind"]=="external" => {if let Some(url)=value["url"].as_str() {cx.open_url(url);}},
                                    "get_color_palette" if context==Some(editor.color_request) && editor.dialog.is_none() && !editor.pending_text && !editor.interface("viewMode") => {
                                        if let Some((key,ids)) = editor.pending_color.take() {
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
                                                    editor.dialog=Some(Dialog::Color {picker,key,ids});
                                                    editor.focus_text=true;
                                                },
                                                Err(error) => editor.error=Some(error.to_string()),
                                            }
                                        }
                                    },
                                    "sample_color" if context==Some(editor.color_request) && matches!(editor.dialog,Some(Dialog::Color{..})) => editor.sampled_color=value["color"].as_str().map(str::to_owned),
                                    "inspect_file" => {
                                        if let (Some(path),Some(position))=(value["path"].as_str(),context.and_then(|context|editor.drop_positions.remove(&context))) {
                                            if editor.interface("viewMode") {return;}
                                            match value["kind"].as_str() {
                                                Some("scene")=>editor.request_pending(PendingAction::Open(PathBuf::from(path)),cx),
                                                Some("library")=>editor.client.send("library_import",json!({"path":path})),
                                                Some("image")=>editor.client.send("add_image",json!({"path":path,"x":position.0,"y":position.1,"positioning":"cursor"})),
                                                _=>editor.error=Some("This file cannot be opened".into()),
                                            }
                                        }
                                    },
                                    "get_stats" => editor.stats = value.clone(),
                                    "chart_preview" => editor.charts.result(&value),
                                    "library_get" => editor.library_state.result(&value),
                                    _ => {}
                                }
                                if (method == "ui.pointer"||method=="ui.key")
                                    && context == Some(editor.text_request)
                                    && editor.pending_text
                                {
                                    if method == "ui.pointer" && matches!(value["pointerPhase"].as_str(), Some("up" | "cancel")) {
                                        editor.pending_text_up = false;
                                    }
                                    editor.pending_text = editor.pending_text_up;
                                    if value["pointerMode"].is_string() {
                                        editor.latest_moves = value["pointerMode"]=="latest";
                                    }
                                    if value["sessionId"].is_string() {
                                        editor.queue_native_text(&value);
                                    } else if value["textAutoResize"] == true {
                                        editor.drawing = false;
                                        editor.focus_text = matches!(editor.dialog, Some(Dialog::Text { .. }));
                                    } else if let Some(id)=value["editFrameId"].as_str() {
                                        editor.start_property("name",json!(value["name"].as_str().unwrap_or("")),vec![id.to_owned()],cx);
                                    }
                                }
                                if context.is_none() && method=="run_action" && value["sessionId"].is_string() {editor.queue_native_text(&value);}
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
                        editor.sync_browser(window, cx);
                        editor.sync_browser_fullscreen(window);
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
        client.send("get_locales", json!({}));
        Self {
            client,
            snapshot: None,
            layers: vec![],
            editing_layer: None,
            editing_text_layer: None,
            text_feedback_layer: None,
            linear_feedback_layer: None,
            cursor_hint: cursor_hint::State::default(),
            focus,
            bounds: Rc::new(Cell::new(Bounds::default())),
            viewport: viewport::Measurements::default(),
            zoom: 1.,
            scroll: (0., 0.),
            pan: None,
            pinch: None,
            contacts: contact_input::State::new(window, cx),
            pending_tool: None,
            tool_request: 0,
            viewport_request: Cell::new(0),
            pending_viewport: Cell::new(None),
            viewport_revision: 0,
            drawing: false,
            latest_moves: false,
            space: false,
            menu: false,
            more_tools: false,
            properties_arrowhead: None,
            context_menu: None,
            context_request: 0,
            context_position: Point::default(),
            library: false,
            dialog: None,
            text_recovery: text_recovery::RecoveryState::new(),
            error: None,
            status: "Connecting to document".into(),
            launch_ready: None,
            projects: Default::default(),
            opacity_slider: opacity_slider::State::new(window, cx),
            pointer: (0., 0.),
            canvas_pointer: None,
            hint_pointer: None,
            hovered_font: None,
            font_picker: Default::default(),
            pending_text: false,
            pending_text_up: false,
            pending_text_edit: None,
            text_request: 0,
            focus_text: false,
            actions: vec![],
            search_input: None,
            command_input: None,
            search_results: Value::Null,
            stats: Value::Null,
            charts: chart_panel::ChartPanel::default(),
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
            library_state: Default::default(),
            locale: Default::default(),
            locale_revision: String::new(),
            locale_requested: None,
            assets: Default::default(),
            pending_color: None,
            color_request: 0,
            eyedropper: false,
            sampled_color: None,
            element_link_input: None,
            drop_request: 0,
            drop_positions: Default::default(),
            browser: None,
            browser_epoch: 0,
            browser_restart: None,
            browser_text: Default::default(),
            browser_downloads: Default::default(),
            browser_dialogs: Default::default(),
            browser_file_chooser: Default::default(),
            browser_option_menu: Default::default(),
            browser_color_chooser: Default::default(),
            popup_bounds: Default::default(),
            popup_scale: Default::default(),
            popup_switcher: false,
            popup_buttons: Default::default(),
            browser_failed: false,
            browser_fullscreen: None,
            browser_window_state: Default::default(),
            browser_fullscreen_request: None,
            embed_activation_token: None,
            browser_requests: Default::default(),
            browser_wheels: Default::default(),
            pending_browser_requests: Default::default(),
            browser_retired: Vec::new(),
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
    fn freehand_input(&self) -> bool {
        self.pending_tool
            .as_ref()
            .map_or_else(|| self.tool() == "freedraw", |tool| tool.name == "freedraw")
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
    fn shape_action(&self, key: &str) -> bool {
        self.snapshot
            .as_ref()
            .is_some_and(|snapshot| snapshot.ui["shapeActions"][key] == true)
    }
    fn elements(&self) -> impl Iterator<Item = &Value> {
        self.snapshot
            .as_ref()
            .and_then(|s| s.document["elements"].as_array())
            .into_iter()
            .flatten()
            .filter(|element| element["isDeleted"] != true)
    }
    fn world(&self, pos: Point<Pixels>) -> (f64, f64) {
        let o = self.bounds.get().origin;
        (
            f64::from(pos.x - o.x) / self.zoom - self.scroll.0,
            f64::from(pos.y - o.y) / self.zoom - self.scroll.1,
        )
    }
    fn browser_event(
        &mut self,
        epoch: u64,
        event: embeds::Event,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if epoch != self.browser_epoch {
            return false;
        }
        let Some(browser) = &mut self.browser else {
            return false;
        };
        let mut fatal = self.browser_restart.is_some()
            || matches!(&event, embeds::Event::Error(_) | embeds::Event::Frame(_));
        let result = match event {
            embeds::Event::Ready => {
                browser.ready = true;
                browser
                    .client
                    .send("ime_subscribe", json!({"enabled":true}))
                    .and_then(|_| browser.client.send("download_list", json!({})))
                    .map(|id| {
                        self.browser_downloads
                            .track(id, browser_downloads::Request::List)
                    })
                    .and_then(|_| {
                        let id = browser.client.send("dialog_list", json!({}))?;
                        self.browser_dialogs
                            .track(id, browser_dialogs::Request::List);
                        browser.client.send("popup_list", json!({}))?;
                        let id = browser.client.send("file_chooser_list", json!({}))?;
                        self.browser_file_chooser.track_list(id);
                        let id = browser.client.send("option_menu_list", json!({}))?;
                        self.browser_option_menu.track_list(id);
                        let id = browser.client.send("color_chooser_list", json!({}))?;
                        self.browser_color_chooser.track_list(id);
                        browser.request_audio(None)
                    })
            }
            embeds::Event::Fullscreen(id) => {
                self.browser_fullscreen = id;
                if self.browser_fullscreen.is_some() {
                    self.focus.focus(window, cx);
                }
                Ok(())
            }
            embeds::Event::Ime(metadata) => self.browser_text.receive(metadata),
            embeds::Event::Download(download) => self.receive_download(download),
            embeds::Event::Dialogs(dialogs) => {
                self.browser_dialogs.replace(dialogs);
                Ok(())
            }
            embeds::Event::FileChoosers(records) => {
                self.browser_file_chooser.replace(records);
                Ok(())
            }
            embeds::Event::OptionMenus(records) => {
                self.browser_option_menu.replace(records);
                Ok(())
            }
            embeds::Event::ColorChoosers(records) => {
                self.browser_color_chooser.replace(records);
                Ok(())
            }
            embeds::Event::Popups(update) => {
                let selected = update.selected_popup_id.clone();
                if browser.popups.target.as_ref() != Some(&update.target) {
                    self.popup_buttons.clear();
                }
                let result = browser.receive_popups(update);
                if selected.is_some() && self.dialog.is_none() {
                    self.focus.focus(window, cx);
                }
                result
            }
            embeds::Event::PopupError(error) => {
                self.error = Some(format!("Browser page: {error}"));
                Ok(())
            }
            embeds::Event::Audio(audio) => {
                browser.audio = Some(audio);
                Ok(())
            }
            embeds::Event::Frame(frame) => browser.receive_frame(frame),
            embeds::Event::Result { id, result } => {
                let loading = browser.receive_result(id);
                fatal = result.is_err() && (loading || self.browser_restart.is_some());
                if self
                    .browser_restart
                    .as_ref()
                    .and_then(|restart| restart.barrier)
                    == Some(id)
                {
                    match result {
                        Ok(_) => {
                            self.finish_browser_restart(None);
                            Ok(())
                        }
                        Err(error) => Err(anyhow::anyhow!("{error}")),
                    }
                } else if browser.audio_request == Some(id) {
                    browser.audio_request = None;
                    match result {
                        Ok(value) => serde_json::from_value(value)
                            .map(|audio| browser.audio = Some(audio))
                            .map_err(Into::into),
                        Err(error) => Err(anyhow::anyhow!("{error}")),
                    }
                } else if let Some(request) = self.browser_downloads.complete(id) {
                    self.download_result(request, result)
                } else if let Some(request) = self.browser_dialogs.complete(id) {
                    self.browser_dialog_result(request, result, window, cx)
                } else if let Some(request) = self.browser_file_chooser.complete(id) {
                    self.browser_file_chooser_result(request, result)
                } else if let Some(request) = self.browser_option_menu.complete(id) {
                    self.browser_option_menu_result(request, result)
                } else if let Some(request) = self.browser_color_chooser.complete(id) {
                    self.browser_color_chooser_result(request, result)
                } else if let Some(event) = self.browser_wheels.remove(&id) {
                    if result.as_ref().is_ok_and(|result| {
                        result.as_str().is_some_and(|id| {
                            self.snapshot
                                .as_ref()
                                .is_some_and(|state| state.ui["activeEmbedId"] == id)
                        })
                    }) {
                        let position = event.position - self.bounds.get().origin;
                        let delta = event.delta.pixel_delta(px(20.));
                        self.send_browser("scroll",json!({"x":f64::from(position.x),"y":f64::from(position.y),"deltaX":-f64::from(delta.x),"deltaY":-f64::from(delta.y),"shift":event.modifiers.shift,"ctrl":event.modifiers.control,"alt":event.modifiers.alt,"meta":event.modifiers.platform}));
                    } else {
                        self.canvas_wheel(&event, cx);
                    }
                    Ok(())
                } else if let Some((request_id, host_token)) = self.browser_requests.remove(&id) {
                    self.client.send("ui.browser_result", match result {
                        Ok(result) => json!({"requestId":request_id,"hostToken":host_token,"result":result}),
                        Err(error) => json!({"requestId":request_id,"hostToken":host_token,"error":error}),
                    });
                    Ok(())
                } else {
                    // Native events captured for a retired presentation are cancelled, never replayed.
                    match result {
                        Err(error)
                            if matches!(
                                error["code"].as_str(),
                                Some("STALE_VIEW" | "POPUP_NOT_SELECTED")
                            ) =>
                        {
                            Ok(())
                        }
                        result => result
                            .map(|_| ())
                            .map_err(|error| anyhow::anyhow!("{error}")),
                    }
                }
            }
            embeds::Event::Error(error) => Err(anyhow::anyhow!(error)),
        };
        if let Err(error) = result {
            if fatal {
                self.fail_browser(&error.to_string());
            }
            self.error = Some(format!("Embedded browser failed: {error:#}"));
        }
        self.sync_browser(window, cx);
        self.sync_browser_fullscreen(window);
        cx.notify();
        true
    }

    fn sync_browser(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let retired = std::mem::take(&mut self.browser_retired);
        if !retired.is_empty() {
            window.on_next_frame(move |window, _| {
                for image in retired {
                    let _ = window.drop_image(image);
                }
            });
        }
        let visible = self
            .snapshot
            .as_ref()
            .and_then(|state| state.ui["embeds"].as_array())
            .is_some_and(|plans| plans.iter().any(|plan| plan["visible"] == true));
        if self.browser.is_none() && visible && !self.browser_failed {
            match embeds::Browser::start() {
                Ok((browser, events)) => {
                    self.browser = Some(browser);
                    self.browser_epoch = self.browser_epoch.wrapping_add(1);
                    let epoch = self.browser_epoch;
                    cx.spawn_in(window, async move |editor, cx| {
                        while let Ok(event) = events.recv().await {
                            if !editor
                                .update_in(cx, |editor, window, cx| {
                                    editor.browser_event(epoch, event, window, cx)
                                })
                                .unwrap_or(false)
                            {
                                break;
                            }
                        }
                    })
                    .detach();
                }
                Err(error) => {
                    self.fail_browser(&error.to_string());
                    self.error = Some(format!("Embedded browser failed: {error:#}"));
                }
            }
        }
        let empty = json!([]);
        let plans = self
            .snapshot
            .as_ref()
            .map(|state| &state.ui["embeds"])
            .unwrap_or(&empty);
        if let Some(browser) = &mut self.browser {
            browser.retire_images(window);
            let active = self
                .snapshot
                .as_ref()
                .and_then(|state| state.ui["activeEmbedId"].as_str());
            let size = window.viewport_size();
            if let Err(error) = browser.sync(
                f64::from(size.width),
                f64::from(size.height),
                f64::from(window.scale_factor()),
                plans,
                active,
                self.dialog.is_none() && self.focus.is_focused(window),
            ) {
                // A partial activation can already have reached the page.
                self.fail_browser(&error.to_string());
                self.error = Some(format!("Embedded browser failed: {error:#}"));
            }
        }
        self.dispatch_fullscreen_request();
        if let Some(restart) = &mut self.browser_restart
            && restart.barrier.is_none()
            && let Some(browser) = &self.browser
            && browser.loaded()
        {
            match browser.client.send("evaluate", json!({"script":"null"})) {
                Ok(id) => restart.barrier = Some(id),
                Err(error) => {
                    self.fail_browser(&error.to_string());
                    self.error = Some(format!("Embedded browser failed: {error:#}"));
                }
            }
        }
        let identity = self.browser.as_ref().and_then(|browser| {
            let target = browser.popups.target.as_ref()?;
            let id = target.popup_id.as_ref().or(browser.active_id.as_ref())?;
            Some((target.generation, id.clone(), browser.ime_boundary))
        });
        let target = self
            .browser
            .as_ref()
            .and_then(|browser| browser.popups.target.clone());
        self.browser_text.sync(identity, target);
        let page_ready = self
            .browser
            .as_ref()
            .is_some_and(|browser| browser.loaded())
            || self.browser.is_none()
            || self.browser_failed;
        for _ in 0..self.pending_browser_requests.len() {
            let Some((request_id, host_token, method, params)) =
                self.pending_browser_requests.pop_front()
            else {
                break;
            };
            if page_ready
                || embeds::global_control(&method)
                    && self.browser.as_ref().is_some_and(|browser| browser.ready)
                || params["popupId"].is_string()
                    && self.browser.as_ref().is_some_and(|browser| browser.ready)
            {
                self.browser_request(request_id, host_token, method, params);
            } else {
                self.pending_browser_requests
                    .push_back((request_id, host_token, method, params));
            }
        }
        let pending = self
            .snapshot
            .as_ref()
            .map(|state| &state.ui["pendingEmbedActivation"]);
        let token = pending.and_then(|pending| pending["token"].as_str());
        if token != self.embed_activation_token.as_deref() {
            self.embed_activation_token = token.map(str::to_owned);
            if let Some(pending) = pending
                && let (Some(id), Some(token), Some(ready_at)) =
                    (pending["id"].as_str(), token, pending["readyAt"].as_f64())
            {
                let (id, token) = (id.to_owned(), token.to_owned());
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs_f64()
                    * 1000.;
                let delay =
                    std::time::Duration::from_millis((ready_at - now).max(0.).ceil() as u64);
                cx.spawn(async move |editor, cx| {
                    cx.background_executor().timer(delay).await;
                    let _ = editor.update(cx, |editor, _| {
                        if editor.embed_activation_token.as_deref() == Some(&token) {
                            editor
                                .client
                                .send("set_active_embed", json!({"id":id,"activationToken":token}));
                        }
                    });
                })
                .detach();
            }
        }
    }

    fn send_browser(&mut self, method: &str, params: Value) {
        if let Some(browser) = &self.browser
            && browser.loaded()
        {
            let result = if matches!(method, "pointer" | "key" | "scroll" | "ime" | "focus") {
                browser.popups.input(params, None)
            } else {
                Ok(params)
            };
            if let Err(error) = result.and_then(|params| browser.client.send(method, params)) {
                self.error = Some(format!("Embedded browser input failed: {error:#}"));
            }
        }
    }

    fn browser_focused(&self, window: &Window) -> bool {
        !self.browser_failed
            && self.dialog.is_none()
            && self.focus.is_focused(window)
            && self.browser.as_ref().is_some_and(|browser| {
                browser.loaded()
                    && (if browser.popups.selected().is_some() {
                        self.popup_presented() && self.popup_input_ready()
                    } else {
                        browser.active_id.as_deref().is_some_and(|id| {
                            self.snapshot
                                .as_ref()
                                .is_some_and(|state| state.ui["activeEmbedId"] == id)
                        })
                    })
            })
    }

    fn discard_browser(&mut self, reason: &str) {
        self.browser_epoch = self.browser_epoch.wrapping_add(1);
        self.browser_fullscreen = None;
        self.browser_fullscreen_request = None;
        self.browser_text.sync(None, None);
        self.browser_downloads.clear();
        self.browser_dialogs.clear();
        self.browser_file_chooser.clear();
        self.browser_option_menu.clear();
        self.browser_color_chooser.clear();
        self.popup_switcher = false;
        self.popup_buttons.clear();
        if let Some(mut browser) = self.browser.take() {
            self.browser_retired
                .append(&mut browser.take_retired_images());
        }
        self.browser_wheels.clear();
        for (_, (request_id, host_token)) in self.browser_requests.drain() {
            self.client.send("ui.browser_result",json!({"requestId":request_id,"hostToken":host_token,"error":{"code":"BROWSER_DISCONNECTED","message":format!("The browser disconnected. The operation outcome is unknown; inspect before retrying. {reason}")}}));
        }
        for (request_id, host_token, _, _) in self.pending_browser_requests.drain(..) {
            self.client.send("ui.browser_result",json!({"requestId":request_id,"hostToken":host_token,"error":{"code":"BROWSER_DISCONNECTED","message":format!("The browser closed before this request was dispatched. {reason}")}}));
        }
    }

    fn finish_browser_restart(&mut self, error: Option<&str>) {
        let Some(restart) = self.browser_restart.take() else {
            return;
        };
        if let Some((request_id, host_token)) = restart.reply {
            let result = match error {
                Some(message) => {
                    json!({"requestId":request_id,"hostToken":host_token,"error":{"code":"BROWSER_RESTART_FAILED","message":message}})
                }
                None => {
                    json!({"requestId":request_id,"hostToken":host_token,"result":{"restarted":true}})
                }
            };
            self.client.send("ui.browser_result", result);
        }
    }

    fn fail_browser(&mut self, error: &str) {
        self.browser_failed = true;
        self.discard_browser(error);
        self.finish_browser_restart(Some(error));
        self.client.send("set_active_embed", json!({"id":null}));
    }

    fn restart_browser(
        &mut self,
        reply: Option<(String, String)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let rejection = if self.browser_restart.is_some() {
            Some(("BUSY", "The embedded browser is already restarting"))
        } else if !self
            .snapshot
            .as_ref()
            .and_then(|state| state.ui["embeds"].as_array())
            .is_some_and(|plans| plans.iter().any(|plan| plan["visible"] == true))
        {
            Some((
                "BROWSER_NOT_VISIBLE",
                "Bring embedded content into view before restarting its browser",
            ))
        } else {
            None
        };
        if let Some((code, message)) = rejection {
            if let Some((request_id, host_token)) = reply {
                self.client.send("ui.browser_result",json!({"requestId":request_id,"hostToken":host_token,"error":{"code":code,"message":message}}));
            } else {
                self.error = Some(message.into());
            }
            return;
        }
        self.discard_browser("The browser was explicitly restarted");
        self.browser_failed = false;
        self.error = None;
        self.browser_restart = Some(BrowserRestart {
            reply,
            barrier: None,
        });
        self.sync_browser(window, cx);
        let epoch = self.browser_epoch;
        cx.spawn(async move |editor, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_secs(20))
                .await;
            let _ = editor.update(cx, |editor, cx| {
                if editor.browser_epoch == epoch && editor.browser_restart.is_some() {
                    let message =
                        "The embedded browser did not finish restarting within 20 seconds";
                    editor.fail_browser(message);
                    editor.error = Some(message.into());
                    cx.notify();
                }
            });
        })
        .detach();
        cx.notify();
    }
    fn browser_request(
        &mut self,
        request_id: String,
        host_token: String,
        method: String,
        mut params: Value,
    ) {
        let outcome = (|| -> anyhow::Result<u64> {
            let global = embeds::global_control(&method);
            let browser = self
                .browser
                .as_ref()
                .filter(|browser| {
                    if global || params["popupId"].is_string() {
                        browser.ready
                    } else {
                        browser.loaded()
                    }
                })
                .ok_or_else(|| {
                    anyhow::anyhow!(if self.browser.is_none() {
                        "The embedded browser is unavailable. Open embedded content first"
                    } else {
                        "The embedded browser is still loading"
                    })
                })?;
            if global {
                return browser.client.send(&method, params);
            }
            if matches!(method.as_str(), "popup_inspect" | "popup_screenshot") {
                let id = params["popupId"]
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("Browser page read has no target"))?;
                anyhow::ensure!(
                    browser.popups.records.iter().any(|popup| popup.id == id),
                    "The browser page no longer exists"
                );
                return browser.client.send(&method, params);
            }
            if matches!(method.as_str(), "pointer" | "key" | "scroll" | "ime") {
                let stamp: browser_popups::Target =
                    serde_json::from_value(params["target"].clone())?;
                anyhow::ensure!(
                    browser.popups.target.as_ref() == Some(&stamp),
                    "The browser presentation changed before input was dispatched"
                );
                if params["popupId"].is_string() {
                    anyhow::ensure!(
                        stamp.popup_id.as_deref() == params["popupId"].as_str(),
                        "The selected browser page changed"
                    );
                    return browser.client.send(&method, params);
                }
                anyhow::ensure!(
                    stamp.popup_id.is_none(),
                    "Return to Canvas before using the embedded drawing page"
                );
            }
            let target = params["id"]
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("Browser input has no target"))?;
            let read_only = matches!(method.as_str(), "inspect" | "screenshot");
            if read_only
                && !self.snapshot.as_ref().is_some_and(|state| {
                    state.ui["embeds"].as_array().is_some_and(|embeds| {
                        embeds
                            .iter()
                            .any(|embed| embed["id"] == target && embed["locked"] == false)
                    })
                })
            {
                anyhow::bail!("The embed changed before its browser preview was read");
            }
            if !read_only
                && (browser.active_id.as_deref() != Some(target)
                    || !self
                        .snapshot
                        .as_ref()
                        .is_some_and(|state| state.ui["activeEmbedId"] == target))
            {
                anyhow::bail!("The active embed changed before browser input was dispatched");
            }
            if method == "fullscreen" {
                anyhow::ensure!(
                    browser.popups.selected().is_none(),
                    "Return to Canvas before changing its fullscreen state"
                );
                return browser.client.send(&method, params);
            }
            params
                .as_object_mut()
                .ok_or_else(|| anyhow::anyhow!("Invalid browser input"))?
                .remove("id");
            if method == "inspect" {
                return browser.client.send("evaluate",json!({"script":"({viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},fullscreenId:window.cutboardEmbeds.fullscreenId(),frames:[...document.querySelectorAll('.embed')].map(container=>{const iframe=container.querySelector('iframe');const rect=iframe.getBoundingClientRect();return {id:container.dataset.id,visible:container.style.display!=='none',url:iframe.getAttribute('src'),title:iframe.title,bounds:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}}})})"}));
            }
            browser.client.send(&method, params)
        })();
        match outcome {
            Ok(id) => {self.browser_requests.insert(id,(request_id,host_token));},
            Err(error) => self.client.send("ui.browser_result",json!({"requestId":request_id,"hostToken":host_token,"error":{"code":"BROWSER_NOT_READY","message":format!("{error:#}")}})),
        }
    }
    fn scene_center(&self) -> (f64, f64) {
        self.world(self.bounds.get().center())
    }
    fn sync_camera(&mut self) {
        if self.pan.is_some()
            || self.pinch.is_some()
            || self.drawing && !self.contacts.active()
            || self.pending_viewport.get().is_some()
        {
            return;
        }
        let Some(snapshot) = self
            .snapshot
            .as_ref()
            .filter(|snapshot| snapshot.revision >= self.viewport_revision)
        else {
            return;
        };
        self.zoom = snapshot.ui["zoom"].as_f64().unwrap_or(self.zoom);
        self.scroll = (
            snapshot.ui["scrollX"].as_f64().unwrap_or(self.scroll.0),
            snapshot.ui["scrollY"].as_f64().unwrap_or(self.scroll.1),
        );
    }
    fn viewport(&self) {
        let request = self.viewport_request.get().wrapping_add(1);
        self.viewport_request.set(request);
        self.pending_viewport.set(Some(request));
        self.client.send_viewport(
            json!({"zoom":self.zoom,"scrollX":self.scroll.0,"scrollY":self.scroll.1,"width":f64::from(self.bounds.get().size.width),"height":f64::from(self.bounds.get().size.height)}),
            request,
        );
    }
    fn style(&self, key: &str, value: Value) {
        if self.interface("viewMode") {
            return;
        }
        self.client.send("set_style", json!({"style":{key:value}}));
    }
    fn focus_active_text(&self, window: &mut Window, cx: &mut App) {
        if let Some(Dialog::Text { input, .. }) = &self.dialog {
            input.focus_handle(cx).focus(window, cx);
        }
    }
    fn preview_font(&mut self, family: Option<u64>) {
        self.hovered_font = family;
        self.client
            .send("preview_font", json!({"fontFamily":family}));
    }
    fn edit_property(&mut self, key: &str, _window: &mut Window, cx: &mut Context<Self>) {
        let ids = self.ids();
        let value = if matches!(key, "x" | "y" | "width" | "height") {
            let Some(position) = self
                .snapshot
                .as_ref()
                .and_then(|s| s.ui["inspectorPosition"].as_object())
            else {
                return;
            };
            position.get(key).cloned().unwrap_or(Value::Null)
        } else {
            self.elements()
                .find(|e| ids.iter().any(|id| e["id"] == *id))
                .and_then(|e| e.get(key))
                .or_else(|| self.snapshot.as_ref().and_then(|s| s.ui["style"].get(key)))
                .cloned()
                .unwrap_or(Value::Null)
        };
        self.start_property(key, value, ids, cx);
    }
    fn start_property(
        &mut self,
        key: &str,
        value: Value,
        ids: Vec<String>,
        cx: &mut Context<Self>,
    ) {
        if self.interface("viewMode") {
            return;
        }
        self.commit_text(cx);
        self.color_request = self.color_request.wrapping_add(1);
        self.pending_color = None;
        self.sampled_color = None;
        self.eyedropper = false;
        let content = if matches!(key, "x" | "y" | "width" | "height") && value.is_null() {
            String::new()
        } else {
            value
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| value.to_string())
        };
        if ["strokeColor", "backgroundColor", "viewBackgroundColor"].contains(&key) {
            self.pending_color = Some((key.to_owned(), ids));
            self.client.send_with_context(
                "get_color_palette",
                json!({"color":content}),
                self.color_request,
            );
            return;
        }
        let input = cx.new(|cx| {
            let mut input = TextInput::new(&content, cx);
            input.single_line = true;
            if key == "name" {
                input.initial_selection = Some(text_input::InitialSelection::All);
            }
            input
        });
        cx.subscribe(&input, |e, _, _: &text_input::TextInputEvent, cx| {
            e.pending_submit = Some(Submit::Dialog);
            cx.notify();
        })
        .detach();
        self.focus_text = true;
        self.dialog = Some(Dialog::Property {
            input,
            key: key.to_owned(),
            string_value: value.is_string()
                || ["name", "strokeColor", "backgroundColor", "link"].contains(&key),
            ids,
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
        let label = match label.as_ref() {
            "Cancel" => self.locale.text("buttons.cancel", &label),
            "Close" => self.locale.text("buttons.close", &label),
            "Done" => self.locale.text("buttons.done", &label),
            "Confirm" => self.locale.text("buttons.confirm", &label),
            "Menu" => self.locale.text("buttons.menu", &label),
            "Undo" => self.locale.text("buttons.undo", &label),
            "Redo" => self.locale.text("buttons.redo", &label),
            "Remove" => self.locale.text("buttons.remove", &label),
            _ => self.locale.label(&label),
        };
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
            .when(self.locale.rtl(), |d| d.text_right())
            .cursor_pointer()
            .when(active, |d| d.bg(rgb(p.selected)))
            .hover(move |d| d.bg(rgb(p.selected)))
            .child(label)
    }
    fn icon_button(
        &self,
        id: impl Into<gpui::ElementId>,
        label: &str,
        icon: &str,
        active: bool,
    ) -> gpui::Stateful<gpui::Div> {
        self.button(id, "", active)
            .aria_label(self.locale.label(label))
            .tooltip(tooltip::builder(self.locale.label(label)))
            .size(px(36.))
            .p_0()
            .flex()
            .items_center()
            .justify_center()
            .child(
                gpui::svg()
                    .path(format!("icons/chrome-{icon}.svg"))
                    .size(px(20.))
                    .text_color(rgb(self.palette().ink)),
            )
    }
    fn tool_button(
        &self,
        tool: &'static str,
        name: &'static str,
        shortcut: &'static str,
    ) -> gpui::Stateful<gpui::Div> {
        let p = self.palette();
        let name = self.locale.tool(tool, name);
        let shortcuts = TOOL_SHORTCUTS
            .iter()
            .find(|(kind, _, _)| *kind == tool)
            .map_or_else(
                || shortcut.to_owned(),
                |(_, letter, number)| match (*letter, *number) {
                    ("", number) => number.to_owned(),
                    (letter, "") => letter.to_owned(),
                    (letter, number) => format!(
                        "{letter} {} {number}",
                        self.locale.text("helpDialog.or", "or")
                    ),
                },
            );
        let hint = if shortcuts.is_empty() {
            name.to_string()
        } else {
            format!("{name} {shortcuts}")
        };
        div()
            .debug_selector(move || tool.to_owned())
            .id(tool)
            .occlude()
            .role(gpui::Role::Button)
            .aria_label(format!("{name} {shortcut}"))
            .aria_description(shortcuts)
            .tooltip(tooltip::builder(hint))
            .aria_selected(self.tool() == tool)
            .focusable()
            .tab_stop(true)
            .size(px(36.))
            .relative()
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
            .when(tool != "hand" && !shortcut.is_empty(), |button| {
                button.child(
                    div()
                        .absolute()
                        .bottom(px(2.))
                        .right(px(3.))
                        .text_size(px(10.))
                        .text_color(rgb(p.muted))
                        .debug_selector(move || format!("tool-shortcut:{tool}"))
                        .child(shortcut),
                )
            })
    }
    fn tool_select(&mut self, tool: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.finish_contacts();
        self.cancel_opacity_slider();
        self.dismiss_font_picker();
        if self.interface("viewMode") && !matches!(tool, "hand" | "laser") {
            return;
        }
        self.commit_text(cx);
        if tool == "text" {
            self.seed_pointer(window.modifiers());
        }
        self.invalidate_text_requests();
        self.drawing = false;
        self.more_tools = false;
        self.projects.open = false;
        self.properties_arrowhead = None;
        cx.notify();
        self.latest_moves = false;
        if tool == "image" {
            self.request_tool("set_tool", json!({"tool":"selection"}), "selection");
            self.open("add_image", cx);
            return;
        }
        match tool {
            "magicframe" => self.request_tool("select_magicframe_tool", json!({}), tool),
            _ => self.request_tool("set_tool", json!({"tool":tool}), tool),
        }
        self.focus.focus(window, cx);
    }
    fn request_tool(&mut self, method: &'static str, params: Value, tool: &str) {
        let current = self
            .pending_tool
            .as_ref()
            .map_or_else(|| self.tool(), |tool| tool.name.as_str())
            .to_owned();
        let previous = self.pending_tool.as_ref().map_or_else(
            || {
                self.snapshot
                    .as_ref()
                    .and_then(|state| {
                        state.document["appState"]["activeTool"]["lastActiveTool"]["type"].as_str()
                    })
                    .map(str::to_owned)
            },
            |tool| tool.previous.clone(),
        );
        let escape = method == "ui.key" && params["key"] == "Escape";
        let returning = TOGGLE_TOOLS.contains(&current.as_str())
            && (escape || method == "ui.key" && current == tool);
        let (name, previous) = if returning {
            (previous.unwrap_or_else(|| "selection".into()), None)
        } else if TOGGLE_TOOLS.contains(&tool) && current != tool {
            (tool.to_owned(), Some(current))
        } else {
            (tool.to_owned(), previous)
        };
        self.invalidate_text_requests();
        self.tool_request = self.text_request;
        self.pending_tool = Some(PendingTool {
            name,
            previous,
            revision: None,
        });
        self.client
            .send_with_context(method, params, self.tool_request);
    }
    fn seed_pointer(&self, modifiers: gpui::Modifiers) {
        if self.drawing || self.pan.is_some() {
            return;
        }
        let Some(position) = self.canvas_pointer else {
            return;
        };
        let (x, y) = self.world(position);
        self.client.send_pointer_move(json!({"phase":"move","x":x,"y":y,"shift":modifiers.shift,"alt":modifiers.alt,"ctrl":modifiers.control||modifiers.platform}));
    }
    fn invalidate_text_requests(&mut self) {
        self.pending_text = false;
        self.pending_text_up = false;
        self.pending_text_edit = None;
        self.text_request = self.text_request.wrapping_add(1);
    }
    fn queue_native_text(&mut self, value: &Value) {
        self.drawing = false;
        match serde_json::from_value(value.clone()) {
            Ok(start) => self.pending_text_edit = Some(start),
            Err(error) => self.error = Some(format!("Invalid text session: {error}")),
        }
    }
    fn start_native_text(&mut self, start: TextEditStart, cx: &mut Context<Self>) {
        let TextEditStart {
            session_id: session,
            element_id: id,
            text,
            revision,
            initial_selection,
        } = start;
        let (session, id, text) = (session.as_str(), id.as_str(), text.as_str());
        let element = self.elements().find(|e| e["id"] == id);
        let x = element
            .and_then(|e| e["x"].as_f64())
            .unwrap_or(self.pointer.0);
        let y = element
            .and_then(|e| e["y"].as_f64())
            .unwrap_or(self.pointer.1);
        let font_size = element.and_then(|e| e["fontSize"].as_f64()).unwrap_or(20.) as f32;
        let font_family = text_input::drawing_font_family(
            element.map(|e| &e["fontFamily"]).unwrap_or(&Value::Null),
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
            input.initial_selection = match initial_selection {
                TextInitialSelection::All => Some(text_input::InitialSelection::All),
                TextInitialSelection::Point { x, y } => Some(text_input::InitialSelection::Point(
                    self.bounds.get().origin
                        + point(
                            px(((x + self.scroll.0) * self.zoom) as f32),
                            px(((y + self.scroll.1) * self.zoom) as f32),
                        ),
                )),
                TextInitialSelection::Range { start, end } => {
                    Some(text_input::InitialSelection::Range(start..end))
                }
                TextInitialSelection::End => None,
            };
            input
        });
        let session = session.to_owned();
        let observed_session = session.clone();
        let submitted_session = session.clone();
        cx.subscribe(&input,move|editor,_,_:&text_input::TextInputEvent,cx| {
            if matches!(&editor.dialog,Some(Dialog::Text{session_id,..})if session_id==&submitted_session){editor.pending_submit=Some(Submit::Dialog);cx.notify();}
        }).detach();
        let mut previous = text.to_owned();
        cx.observe(&input, move |editor, input, cx| {
            if !matches!(&editor.dialog,Some(Dialog::Text{session_id,..})if session_id==&observed_session) {
                return;
            }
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
        if matches!(
            self.dialog,
            Some(
                Dialog::Browser(_)
                    | Dialog::BrowserFiles(_)
                    | Dialog::BrowserOptions(_)
                    | Dialog::BrowserColor(_)
            )
        ) {
            return;
        }
        self.eyedropper = false;
        self.pending_color = None;
        self.color_request = self.color_request.wrapping_add(1);
        self.sampled_color = None;
        self.invalidate_text_requests();
        if matches!(self.dialog, Some(Dialog::Text { .. })) {
            self.commit(window, cx);
            return;
        }
        if matches!(&self.dialog, Some(Dialog::Property { key, .. }) if key == "name") {
            self.commit(window, cx);
            return;
        }
        if matches!(self.dialog, Some(Dialog::RecoveredText { .. })) {
            self.dismiss_text_recovery(cx);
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
        if self.contacts.active() {
            return;
        }
        if self.eyedropper {
            let (x, y) = self.world(event.position);
            self.client
                .send_with_context("sample_color", json!({"x":x,"y":y}), self.color_request);
            self.eyedropper = false;
            cx.notify();
            return;
        }
        if matches!(self.dialog, Some(Dialog::Text { .. })) {
            if event.button == MouseButton::Left && !self.space {
                if let Some(Dialog::Text {
                    input, session_id, ..
                }) = &self.dialog
                {
                    self.client.send(
                        "update_text",
                        json!({"sessionId":session_id,"text":input.read(cx).content.as_ref()}),
                    );
                }
            } else {
                self.commit(window, cx);
            }
        } else if self.dialog.is_some() {
            return;
        }
        self.error = None;
        self.menu = false;
        self.projects.open = false;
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
        self.invalidate_text_requests();
        self.pending_text = true;
        self.client.send_with_context("ui.pointer",json!({"phase":"down","x":x,"y":y,"button":0,"shift":event.modifiers.shift,"alt":event.modifiers.alt,"ctrl":event.modifiers.control,"clickCount":event.click_count}),self.text_request);
    }
    fn movement(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.contacts.active() {
            return;
        }
        if self.opacity_slider_move(event, cx) {
            cx.stop_propagation();
            return;
        }
        if self.font_drag_move(event.position, cx) {
            return;
        }
        self.canvas_pointer = Some(event.position);
        self.pointer = self.world(event.position);
        // A release over controls or outside the window never reaches `up`.
        if event.pressed_button.is_none() && self.pan.take().is_some() {
            self.viewport();
            cx.notify();
        }
        if let Some((start, pan)) = self.pan {
            self.scroll = (
                pan.0 + f64::from(event.position.x - start.x) / self.zoom,
                pan.1 + f64::from(event.position.y - start.y) / self.zoom,
            );
            self.viewport();
            cx.notify();
            return;
        }
        let idle_hover = self.dialog.is_none()
            && !self.interface("viewMode")
            && (self.tool() == "text"
                || matches!(self.tool(), "selection" | "lasso")
                    && (self.linear_feedback_layer.is_some()
                        || self
                            .snapshot
                            .as_ref()
                            .is_some_and(|s| s.ui["arrowLabelDrag"].is_object())));
        if self.drawing
            || idle_hover
            || self
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["multiElementId"].is_string())
        {
            let params = json!({"phase":"move","x":self.pointer.0,"y":self.pointer.1,"shift":event.modifiers.shift,"alt":event.modifiers.alt,"ctrl":event.modifiers.control});
            // Alt can turn a box selection into a sampled lasso during the drag.
            if (self.latest_moves || idle_hover && !self.drawing)
                && !(self.drawing
                    && matches!(self.tool(), "selection" | "lasso")
                    && event.modifiers.alt)
            {
                self.client.send_pointer_move(params);
            } else if self.drawing && self.freehand_input() {
                self.client.send_sampled_pointer_move(params);
            } else {
                self.client.send("ui.pointer", params);
            }
        }
    }
    fn arrow_label_cursor(&self) -> Option<gpui::CursorStyle> {
        if self.dialog.is_some()
            || self.interface("viewMode")
            || !matches!(self.tool(), "selection" | "lasso")
            || self.space
            || self.pan.is_some()
        {
            return None;
        }
        match self.snapshot.as_ref()?.ui["arrowLabelDrag"]["cursor"].as_str()? {
            "grab" => Some(gpui::CursorStyle::OpenHand),
            "grabbing" => Some(gpui::CursorStyle::ClosedHand),
            _ => None,
        }
    }
    fn up(&mut self, event: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.contacts.active() {
            return;
        }
        if self.pan.take().is_some() {
            self.viewport();
            cx.notify();
            return;
        }
        if !self.drawing {
            return;
        }
        self.drawing = false;
        self.pending_text = true;
        self.pending_text_up = true;
        let (x, y) = self.world(event.position);
        self.client.send_with_context("ui.pointer",json!({"phase":"up","x":x,"y":y,"shift":event.modifiers.shift,"alt":event.modifiers.alt,"ctrl":event.modifiers.control}),self.text_request);
    }
    fn wheel(&mut self, event: &ScrollWheelEvent, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(browser) = &self.browser
            && browser.loaded()
            && browser.active_id.is_some()
        {
            let position = event.position - self.bounds.get().origin;
            match browser.client.send("evaluate",json!({"script":format!("window.cutboardEmbeds.hit({},{})",f64::from(position.x),f64::from(position.y))})) {
                Ok(id)=>{self.browser_wheels.insert(id,event.clone());},
                Err(error)=>self.error=Some(format!("Browser scroll failed: {error:#}")),
            }
            return;
        }
        self.canvas_wheel(event, cx);
    }
    fn canvas_wheel(&mut self, event: &ScrollWheelEvent, cx: &mut Context<Self>) {
        if self.contacts.active() {
            return;
        }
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
    fn pinch(&mut self, event: &gpui::PinchEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.contacts.active() {
            return;
        }
        if event.phase == gpui::TouchPhase::Cancelled {
            if let Some(gesture) = self.pinch.take() {
                self.zoom = gesture.zoom;
                self.scroll = gesture.scroll;
                self.viewport();
                cx.notify();
            }
            return;
        }
        if event.phase == gpui::TouchPhase::Ended {
            self.pinch = None;
            return;
        }
        if self.pinch.is_none() {
            if self.drawing {
                self.client.send("cancel_gesture", json!({}));
                self.drawing = false;
                self.latest_moves = false;
            }
            self.pinch = Some(PinchGesture {
                zoom: self.zoom,
                scroll: self.scroll,
                scale: 1.,
                anchor: self.world(event.position),
            });
        }
        let gesture = self.pinch.as_mut().expect("Pinch gesture was initialized");
        gesture.scale = (gesture.scale + f64::from(event.delta)).max(0.001);
        self.zoom = (gesture.zoom * gesture.scale).clamp(0.05, 30.);
        let position = event.position - self.bounds.get().origin;
        self.scroll = (
            f64::from(position.x) / self.zoom - gesture.anchor.0,
            f64::from(position.y) / self.zoom - gesture.anchor.1,
        );
        self.viewport();
        cx.notify();
    }
    fn fit(&self) {
        self.client.send("run_action", json!({"name":"zoomToFit"}));
    }
    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(
            self.dialog,
            Some(
                Dialog::Browser(_)
                    | Dialog::BrowserFiles(_)
                    | Dialog::BrowserOptions(_)
                    | Dialog::BrowserColor(_)
            )
        ) {
            return;
        }
        if self.browser_focused(window) {
            let stroke = &event.keystroke;
            if self.browser_text.composing()
                && stroke.key_char.is_some()
                && !stroke.modifiers.control
                && !stroke.modifiers.alt
                && !stroke.modifiers.platform
            {
                return;
            }
            self.send_presented_input("key", json!({"phase":"down","key":stroke.key_char.as_deref().unwrap_or(&stroke.key),"shift":stroke.modifiers.shift,"ctrl":stroke.modifiers.control,"alt":stroke.modifiers.alt,"meta":stroke.modifiers.platform}));
            cx.stop_propagation();
            return;
        }
        if self.popup_presented() && self.dialog.is_none() {
            if event.keystroke.key == "tab" {
                if event.keystroke.modifiers.shift {
                    window.focus_prev(cx);
                } else {
                    window.focus_next(cx);
                }
            }
            cx.stop_propagation();
            return;
        }
        if let Some(id) = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.ui["chartDialog"]["id"].as_str())
        {
            if event.keystroke.key == "escape" {
                self.client.send("chart_close", json!({"dialogId":id}));
            }
            return;
        }
        if self.opacity_slider_key(event, window, cx) {
            cx.stop_propagation();
            return;
        }
        let k = event.keystroke.key.as_str();
        let m = event.keystroke.modifiers;
        let query_focused = self
            .search_input
            .as_ref()
            .is_some_and(|i| i.focus_handle(cx).is_focused(window))
            || self
                .command_input
                .as_ref()
                .is_some_and(|i| i.focus_handle(cx).is_focused(window))
            || self.library
                && self
                    .library_state
                    .input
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
        if self.font_picker_key(event, query_focused, window, cx) {
            return;
        }
        if k == "escape" && self.projects.open {
            self.projects.open = false;
            self.focus.focus(window, cx);
            cx.notify();
            return;
        }
        if k == "escape" && self.properties_arrowhead.take().is_some() {
            self.focus.focus(window, cx);
            cx.notify();
            return;
        }
        if k == "escape" && self.more_tools {
            self.more_tools = false;
            self.focus.focus(window, cx);
            cx.notify();
            return;
        }
        if k == "tab" {
            if m.shift {
                window.focus_prev(cx);
            } else {
                window.focus_next(cx);
            }
            cx.stop_propagation();
            return;
        }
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
            if k.eq_ignore_ascii_case("w")
                && m.alt
                && !m.shift
                && !m.control
                && !m.platform
                && let Some(Dialog::Text {
                    id,
                    input,
                    session_id,
                    ..
                }) = &self.dialog
                && input.focus_handle(cx).is_focused(window)
                && self
                    .elements()
                    .any(|element| element["id"] == *id && element["containerId"].is_null())
            {
                self.client.send(
                    "update_text",
                    json!({"sessionId":session_id,"text":input.read(cx).content.as_ref()}),
                );
                self.client.send("ui.key", json!({"key":k,"alt":true}));
                window.prevent_default();
                cx.stop_propagation();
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
                    self.save_current(cx);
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
        if self.interface("viewMode")
            && ((m.control || m.platform)
                && matches!(k, "z" | "y" | "g" | "d" | "a" | "x" | "v" | "k")
                || matches!(k, "delete" | "backspace" | "enter" | "9"))
        {
            return;
        }
        if m.control || m.platform {
            match k {
                "s" => {
                    if m.shift {
                        self.save_as("excalidraw", cx);
                    } else {
                        self.save_current(cx);
                    }
                }
                "o" => self.open("import_file", cx),
                "z" | "y" => self.client.send(
                    "ui.key",
                    json!({"key":k,"ctrl":true,"shift":m.shift,"alt":m.alt}),
                ),
                "g" => self.client.send(
                    "run_action",
                    json!({"name":if m.shift{"ungroup"}else{"group"}}),
                ),
                "d" => self
                    .client
                    .send("run_action", json!({"name":"duplicateSelection"})),
                "a" => self.client.send("run_action", json!({"name":"selectAll"})),
                "c" | "v" if m.alt => self.client.send(
                    "ui.key",
                    json!({"key":k,"ctrl":true,"shift":m.shift,"alt":true}),
                ),
                "c" | "x" => self
                    .client
                    .send(if k == "c" { "copy" } else { "cut" }, json!({})),
                "v" => self.paste_clipboard(m.shift, cx),
                "k" => self.set_interface("hyperlinkOpen", true),
                "f" => self.set_interface("searchOpen", true),
                "/" => self.set_interface("commandPaletteOpen", true),
                "p" if m.shift => self.set_interface("commandPaletteOpen", true),
                "0" => self.client.send("run_action", json!({"name":"resetZoom"})),
                "=" | "+" => self.client.send("run_action", json!({"name":"zoomIn"})),
                "-" => self.client.send("run_action", json!({"name":"zoomOut"})),
                _ => self.client.send(
                    "ui.key",
                    json!({"key":k,"ctrl":true,"shift":m.shift,"alt":m.alt}),
                ),
            }
            return;
        }
        match k {
            "space" if self.focus.is_focused(window) && !self.contacts.active() && !self.space => {
                self.space = true;
                self.client.send("ui.key", json!({"key":"space","phase":"down"}));
            },
            "escape" => {
                self.invalidate_text_requests();
                self.menu = false;
                self.context_menu = None;
                self.context_request = self.context_request.wrapping_add(1);
                self.library = false;
                self.export_open = false;
                self.assets.open = false;
                self.client.send("set_interface",json!({"searchOpen":false,"statsOpen":false,"hyperlinkOpen":false,"shapeSwitchOpen":false,"shortcutsOpen":false,"commandPaletteOpen":false}));
                if self.drawing {
                    self.client.send("ui.key", json!({"key":"Escape"}));
                } else {
                    self.request_tool("ui.key", json!({"key":"Escape"}), "selection");
                }
                cx.notify();
            }
            "delete" | "backspace" => self.client.send(
                "ui.key",
                json!({"key":if k=="delete"{"Delete"}else{"Backspace"}}),
            ),
            "?" => {
                self.set_interface("shortcutsOpen", true);
            }
            "left" | "right" | "up" | "down" => self.client.send(
                "ui.key",
                json!({"key":format!("Arrow{}{}",&k[..1].to_uppercase(),&k[1..]),"shift":m.shift,"alt":m.alt}),
            ),
            "enter"=>{self.invalidate_text_requests();self.pending_text=true;self.client.send_with_context("ui.key",json!({"key":"Enter","shift":m.shift,"alt":m.alt}),self.text_request);}
            _ => {
                if k == "9" {
                    self.tool_select("image", window, cx);
                } else if k != "enter" && k != "space" {
                    self.seed_pointer(m);
                    if matches!(k, "a" | "l" | "5" | "6")
                        && let Some(position) = self.hint_pointer
                    {
                        self.client.send_cursor_hint_move(json!({
                            "phase":"move", "x":f64::from(position.x), "y":f64::from(position.y)
                        }));
                    }
                    let params = json!({"key":k,"shift":m.shift,"alt":m.alt});
                    let shortcut = TOOL_SHORTCUTS.iter().find(|(_, letter, number)| {
                        let shifted = letter.strip_prefix("Shift+");
                        m.shift == shifted.is_some() && (k.eq_ignore_ascii_case(shifted.unwrap_or(letter)) || k == *number)
                    });
                    if let Some((tool, _, _)) = shortcut && !m.alt && !self.drawing && !self.interface("viewMode") {
                        self.request_tool("ui.key", params, tool);
                    } else {
                        self.client.send("ui.key", params);
                    }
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
    fn release_space(&mut self) {
        if !self.space {
            return;
        }
        self.space = false;
        self.client
            .send("ui.key", json!({"key":"space","phase":"up"}));
    }
    fn commit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(
            self.dialog,
            Some(
                Dialog::Browser(_)
                    | Dialog::BrowserFiles(_)
                    | Dialog::BrowserOptions(_)
                    | Dialog::BrowserColor(_)
            )
        ) {
            return;
        }
        self.pending_submit = None;
        if self.interface("viewMode") {
            self.close_mutating_controls();
        }
        if self.commit_text(cx) {
            self.focus.focus(window, cx);
            cx.notify();
            return;
        }
        if matches!(self.dialog, Some(Dialog::Help)) {
            self.set_interface("shortcutsOpen", false);
        }
        match self.dialog.take() {
            Some(Dialog::RecoveredText {input,draft_id}) => self.keep_recovered_text(&draft_id, input.read(cx).content.as_ref()),
            Some(Dialog::DeleteLibrary(ids))=>self.client.send("library_remove",json!({"ids":ids})),
            Some(Dialog::Color {picker,key,ids}) => {
                let value=picker.read(cx).color();
                if key=="viewBackgroundColor" {self.client.send("run_action",json!({"name":"changeViewBackgroundColor","data":{"viewBackgroundColor":value}}));}
                else {self.client.send("set_style",json!({"ids":ids,"style":{key:value}}));}
                self.eyedropper=false;
                self.color_request=self.color_request.wrapping_add(1);
                self.sampled_color=None;
            },
            Some(Dialog::Unsaved(action)) => {
                self.after_save = Some(action);
                self.client.send("save", json!({}));
            }
            Some(Dialog::Mermaid{input})=>self.client.send("import_mermaid",json!({"definition":input.read(cx).content.as_ref(),"x":self.pointer.0,"y":self.pointer.1})),
            Some(Dialog::Action { form, name, ids }) => {
                match form.read(cx).value(cx) {
                    Ok(data) => self
                        .client
                        .send("run_action", json!({"name":name,"data":data,"expectedSelection":ids})),
                    Err(error) => {self.error=Some(error.to_string());self.dialog=Some(Dialog::Action{form,name,ids});cx.notify();return;},
                }
            }
            Some(Dialog::Property {
                input,
                key,
                string_value,
                ids,
            }) => {
                let text = input.read(cx).content.to_string();
                let value = if key == "name" {
                    Ok(if text.trim().is_empty() { Value::Null } else { json!(text.trim()) })
                } else if string_value {
                    Ok(json!(text))
                } else {
                    serde_json::from_str::<Value>(&text)
                };
                match value {
                    Ok(value) => {
                        if matches!(key.as_str(), "x" | "y") {
                            self.client.send("set_position", json!({"ids":ids,"property":key,"value":value}));
                        } else if matches!(key.as_str(), "width" | "height") {
                            self.client.send("set_dimension", json!({"ids":ids,"property":key,"value":value}));
                        } else if ["angle", "name", "crop", "link"]
                            .contains(&key.as_str())
                        {
                            self.client.send("update_elements", json!({"updates": ids.into_iter().map(|id| json!({"id":id,"fields":{key.clone():value.clone()}})).collect::<Vec<_>>() }));
                        } else {
                            self.client.send("set_style",json!({"ids":ids,"style":{key:value}}));
                        }
                    }
                    Err(error) => {
                        self.error = Some(format!("Invalid property value: {error}"));
                        self.dialog=Some(Dialog::Property{input,key,string_value,ids});
                        cx.notify();
                        return;
                    },
                }
            }
            _ => {}
        }
        self.focus.focus(window, cx);
        cx.notify();
    }
    fn close_mutating_controls(&mut self) {
        self.finish_contacts();
        self.cancel_opacity_slider();
        self.dismiss_font_picker();
        self.properties_arrowhead = None;
        self.eyedropper = false;
        self.pending_color = None;
        self.color_request = self.color_request.wrapping_add(1);
        self.sampled_color = None;
        let closes = match &self.dialog {
            Some(
                Dialog::Property { .. }
                | Dialog::Color { .. }
                | Dialog::Mermaid { .. }
                | Dialog::RecoveredText { .. }
                | Dialog::DeleteLibrary(_),
            ) => true,
            Some(Dialog::Action { name, .. }) => !self.can_invoke_action(name),
            _ => false,
        };
        if closes {
            self.dialog = None;
            self.focus_text = false;
            self.pending_submit = None;
        }
        self.drawing = false;
        self.latest_moves = false;
        self.invalidate_text_requests();
    }
    fn commit_text(&mut self, cx: &App) -> bool {
        if !matches!(self.dialog, Some(Dialog::Text { .. })) {
            return false;
        }
        let context = self.track_text_commit(cx);
        let Some(Dialog::Text {
            input, session_id, ..
        }) = self.dialog.take()
        else {
            unreachable!()
        };
        let text = input.read(cx).content.to_string();
        if let Some(context) = context {
            self.client.send_with_context(
                "update_text",
                json!({"sessionId":session_id,"text":text}),
                context,
            );
            self.client.send_with_context(
                "finish_text_edit",
                json!({"sessionId":session_id}),
                context,
            );
        } else {
            self.client
                .send("update_text", json!({"sessionId":session_id,"text":text}));
            self.client
                .send("finish_text_edit", json!({"sessionId":session_id}));
        }
        true
    }
    fn open(&mut self, method: &'static str, cx: &mut Context<Self>) {
        self.prepare_file_action(cx);
        let prompt = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: method == "add_image",
            prompt: None,
        });
        let position = if method == "add_image" {
            self.scene_center()
        } else {
            self.pointer
        };
        cx.spawn(async move |editor, cx| match prompt.await {
            Ok(Ok(Some(paths))) => {
                if method == "add_image" && paths.len() > 1 {
                    let _ = editor.update(cx, |e, _| {
                        if !e.interface("viewMode") {
                            e.client.send(
                                "add_images",
                                json!({"paths":paths,"x":position.0,"y":position.1}),
                            );
                        }
                    });
                    return;
                }
                if let Some(path) = paths.first() {
                    if method == "import_file" {
                        let path = path.clone();
                        let _ = editor
                            .update(cx, |e, cx| e.request_pending(PendingAction::Open(path), cx));
                    } else {
                        let mut params = json!({"path":path,"x":position.0,"y":position.1});
                        if method == "add_image" {
                            params["positioning"] = json!("cursor");
                        }
                        let _ = editor.update(cx, |e, _| {
                            if !e.interface("viewMode") {
                                e.client.send(method, params);
                            }
                        });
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
    fn prepare_file_action(&mut self, cx: &App) {
        self.finish_contacts();
        self.cancel_opacity_slider();
        let pending = self.pending_text || self.pending_text_edit.is_some();
        self.commit_text(cx);
        self.invalidate_text_requests();
        if pending {
            self.drawing = false;
            self.latest_moves = false;
            self.client.send("finalize", json!({}));
        }
    }
    fn save_current(&mut self, cx: &App) {
        self.prepare_file_action(cx);
        self.client.send("save", json!({}));
    }
    fn save_as(&mut self, format: &str, cx: &mut Context<Self>) {
        self.prepare_file_action(cx);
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
        if paths.len() > 1 {
            self.client.send(
                "add_images",
                json!({"paths":paths,"x":position.0,"y":position.1}),
            );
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
        self.prepare_file_action(cx);
        if matches!(self.dialog, Some(Dialog::RecoveredText { .. })) {
            self.dismiss_text_recovery(cx);
        }
        if !self.text_recovery_can_close() {
            cx.notify();
            return;
        }
        self.pending_check = Some(action);
        self.client.send("get_state", json!({}));
        cx.notify();
    }
    fn request_close(&mut self, _: &mut Window, cx: &mut Context<Self>) -> bool {
        self.request_pending(PendingAction::Close, cx);
        false
    }
    fn finish_document_action(
        &mut self,
        action: PendingAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if matches!(self.dialog, Some(Dialog::Text { .. }))
            || self.pending_text
            || self.pending_text_edit.is_some()
        {
            self.request_pending(action, cx);
            return;
        }
        if matches!(self.dialog, Some(Dialog::RecoveredText { .. })) {
            self.dismiss_text_recovery(cx);
        }
        if !self.text_recovery_can_close() {
            return;
        }
        match action {
            PendingAction::Close => window.remove_window(),
            PendingAction::Open(path) => self.open_document(path, cx),
            PendingAction::NewProject(path) => self.create_project(&path, cx),
            PendingAction::NewPage(path) => self.create_page(&path, cx),
        }
    }
    fn open_document(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        self.status = "Opening drawing".into();
        let (sender, receiver) = async_channel::bounded(1);
        std::thread::spawn(move || {
            let result = (|| -> anyhow::Result<()> {
                let runtime = runtime::locate()?;
                let output = std::process::Command::new(runtime.bun())
                    .arg("--tsconfig-override")
                    .arg(runtime.root().join("tsconfig.json"))
                    .arg(runtime.root().join("agent/cli.ts"))
                    .arg("--file")
                    .arg(path)
                    .arg("gui")
                    .arg("--wait-ready")
                    .output()?;
                if output.status.success() {
                    Ok(())
                } else {
                    anyhow::bail!("{}", String::from_utf8_lossy(&output.stderr));
                }
            })()
            .map_err(|error| format!("{error:#}"));
            let _ = sender.send_blocking(result);
        });
        cx.spawn(async move |editor, cx| {
            if let Ok(result) = receiver.recv().await {
                let _ = editor.update(cx, |e, cx| {
                    e.document_opened(result, cx);
                });
            }
        })
        .detach();
    }

    fn document_opened(&mut self, result: Result<(), String>, cx: &mut Context<Self>) {
        match result {
            // The current drawing remains editable while the destination starts.
            Ok(()) => self.request_pending(PendingAction::Close, cx),
            Err(error) => self.error = Some(format!("Could not open drawing: {error}")),
        }
        cx.notify();
    }
}
impl Render for Editor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.snapshot.is_some()
            && let Some(signal) = self.launch_ready.take()
        {
            window.on_next_frame(move |_, _| signal.ready());
        }
        if self.font_picker.open && !matches!(self.dialog, None | Some(Dialog::Text { .. })) {
            self.dismiss_font_picker();
        }
        self.sync_browser(window, cx);
        self.sync_browser_dialog(window, cx);
        self.sync_browser_file_chooser(window, cx);
        self.sync_browser_option_menu(window, cx);
        self.sync_browser_color_chooser(window, cx);
        self.sync_contacts();
        self.sync_browser_fullscreen(window);
        if self.browser_fullscreen.is_some() {
            return self.fullscreen_browser_view(window, cx);
        }
        self.viewport.begin_frame();
        let chart_dialog = self
            .snapshot
            .as_ref()
            .map(|snapshot| snapshot.ui["chartDialog"].clone())
            .unwrap_or(Value::Null);
        let theme = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.ui["theme"].as_str())
            .unwrap_or("light");
        self.charts.sync(&chart_dialog, theme, &self.client);
        if self.pending_text_edit.as_ref().is_some_and(|start| {
            self.snapshot
                .as_ref()
                .is_some_and(|snapshot| snapshot.revision >= start.revision)
        }) {
            let start = self.pending_text_edit.take().expect("Text edit was ready");
            if self.snapshot.as_ref().is_some_and(|snapshot| {
                snapshot.ui["textSessionId"] == start.session_id
                    && snapshot.ui["editingTextGeometry"].is_object()
            }) {
                self.start_native_text(start, cx);
            }
        }
        if let Some(submit) = self.pending_submit.take() {
            match submit {
                Submit::Browser(decision) => self.respond_browser_dialog(decision, window, cx),
                Submit::BrowserColor { epoch, id } => self.finish_browser_color(epoch, &id, cx),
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
        if (self.interface("laserActive") || self.interface("eraserActive"))
            && !self.laser_frame_pending
        {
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
                self.finish_document_action(action, window, cx);
            }
        }
        self.sync_browser_dialog(window, cx);
        self.sync_browser_file_chooser(window, cx);
        self.sync_browser_option_menu(window, cx);
        self.sync_browser_color_chooser(window, cx);
        let recovery_panel = self.recover_text_panel(window, cx);
        if self.focus_text {
            if let Some(
                Dialog::Text { input, .. }
                | Dialog::Property { input, .. }
                | Dialog::RecoveredText { input, .. },
            ) = &self.dialog
            {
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
        let rotated_text = self.snapshot.as_ref().is_some_and(|s| {
            s.ui["editingTextGeometry"]["angle"]
                .as_f64()
                .is_some_and(|a| a.abs() > 1e-7)
        });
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
        let (frame_titles, layers): (Vec<_>, Vec<_>) = layers
            .into_iter()
            .partition(|layer| matches!(layer.layer.kind, Some(ipc::LayerKind::FrameTitle)));
        let rotated_input = if rotated_text && let Some(Dialog::Text { input, .. }) = &self.dialog {
            Some(input.clone())
        } else {
            None
        };
        let glyph_layer = rotated_input.as_ref().and(self.editing_text_layer.clone());
        let text_feedback_layer = self.text_feedback_layer.clone();
        let linear_feedback_layer = self.linear_feedback_layer.clone();
        let browser_presentation = self.browser.as_ref().map(embeds::Browser::presentation);
        let browser_input = (self.browser_focused(window) && self.browser_text.enabled())
            .then(|| (self.focus.clone(), cx.entity()));
        let zoom = self.zoom as f32;
        let scroll = self.scroll;
        let snap_origins = self.pinch.is_none();
        let store = self.bounds.clone();
        let feedback_ui = self
            .snapshot
            .as_ref()
            .map(|s| s.ui.clone())
            .unwrap_or_default();
        let grid = self
            .snapshot
            .as_ref()
            .map(|state| serde_json::from_value::<Vec<grid::Line>>(state.ui["gridLines"].clone()))
            .transpose();
        let grid = match grid {
            Ok(lines) => lines.unwrap_or_default(),
            Err(error) => {
                self.error = Some(format!("Invalid grid: {error}"));
                Vec::new()
            }
        };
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
        let viewport = self.viewport.clone();
        let weak = cx.weak_entity();
        let board = canvas(
            move |bounds, window, cx| {
                store.set(bounds);
                viewport.set_canvas(bounds);
                viewport.set_scale(f64::from(window.scale_factor()));
                let viewport = viewport.clone();
                let client = client.clone();
                window.defer(cx, move |_, _| {
                    if let Some(params) = viewport.take_changed() {
                        client.send("set_viewport", params);
                    }
                });
                window.insert_hitbox(bounds, gpui::HitboxBehavior::Normal)
            },
            move |bounds, hitbox, window, cx| {
                let contact_target = weak.clone();
                window.on_raw_touch(&hitbox, move |event, window, cx| {
                    contact_target.update(cx, |editor, cx| editor.raw_contact(event, window, cx)).unwrap_or(false)
                });
                let pointer_target = weak.clone();
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, _, cx| {
                    if phase != gpui::DispatchPhase::Capture || !bounds.contains(&event.position) {
                        return;
                    }
                    let _ = pointer_target.update(cx, |editor, _| {
                        editor.hint_pointer = Some(event.position);
                        if editor.cursor_hint.active() {
                            editor.client.send_cursor_hint_move(json!({
                                "phase":"move", "x":f64::from(event.position.x), "y":f64::from(event.position.y)
                            }));
                        }
                    });
                });
                if let Some((focus, entity)) = &browser_input {
                    window.handle_input(
                        focus,
                        gpui::ElementInputHandler::new(bounds, entity.clone()),
                        cx,
                    );
                }
                let canvas_scroll = viewport::canvas_scroll(
                    scroll,
                    f64::from(zoom),
                    f64::from(window.scale_factor()),
                );
                window.paint_quad(fill(bounds, rgb(background)));
                let result = (|| -> anyhow::Result<()> {
                    grid::paint(&grid, bounds, window)?;
                    for painted in &layers {
                        painted.paint(bounds, zoom, canvas_scroll, snap_origins, window)?;
                    }
                    if let Some(presentation) = &browser_presentation {
                        presentation.paint(bounds, window)?;
                    }
                    feedback::paint(
                        &feedback_ui,
                        bounds,
                        zoom,
                        scroll,
                        canvas_scroll,
                        p.accent,
                        window,
                    );
                    if let Some(layer) = &text_feedback_layer {
                        layer.paint(bounds, zoom, canvas_scroll, false, window)?;
                    }
                    if let Some(layer) = &linear_feedback_layer {
                        layer.paint(bounds, zoom, scroll, false, window)?;
                    }
                    for title in &frame_titles {
                        title.paint(bounds, zoom, scroll, false, window)?;
                    }
                    if let Some(input) = &rotated_input {
                        input.read(cx).paint_canvas_selection(window);
                    }
                    if let Some(layer) = &glyph_layer {
                        layer.paint(bounds, zoom, scroll, false, window)?;
                    }
                    Ok(())
                })();
                let ack_result = browser_presentation
                    .as_ref()
                    .map_or(Ok(()), embeds::Presentation::acknowledge);
                let result = result.and(ack_result);
                if let Err(error) = result {
                    let weak = weak.clone();
                    let message = format!("Drawing failed: {error:#}");
                    cx.defer(move |cx| {
                        let _ = weak.update(cx, |editor, cx| {
                            if editor.error.as_ref() != Some(&message) {
                                editor.error = Some(message);
                                cx.notify();
                            }
                        });
                    });
                }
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
            .font_family(text_input::native_font_family(UI_FONT_ID))
            .text_size(px(13.))
            .track_focus(&self.focus)
            .key_context("Canvas")
            .on_key_down(cx.listener(Self::key))
            .on_key_up(cx.listener(Self::key_up))
            .on_modifiers_changed(cx.listener(Self::modifiers_changed))
            .capture_any_mouse_down(cx.listener(|editor, event: &MouseDownEvent, window, cx| {
                editor.font_picker_outside(event.position, window, cx);
                if editor.cursor_hint.dismiss() {
                    // The guarded opacity preview dismisses the source hint atomically.
                    if event.button != MouseButton::Left
                        || !editor.opacity_slider_hit(event.position)
                    {
                        editor
                            .client
                            .send("ui.cursor_hint", json!({"phase":"down"}));
                    }
                    cx.notify();
                }
            }))
            .capture_any_mouse_up(cx.listener(|editor, event: &MouseUpEvent, _, cx| {
                if editor.opacity_slider_up(event, cx) {
                    cx.stop_propagation();
                } else {
                    editor.font_drag_up(event.position, cx)
                }
            }))
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|editor, event: &MouseUpEvent, _, cx| {
                    if editor.opacity_slider_up(event, cx) {
                        cx.stop_propagation();
                    } else {
                        editor.font_drag_up(event.position, cx)
                    }
                }),
            )
            .on_mouse_move(cx.listener(|editor, event: &MouseMoveEvent, _, cx| {
                if editor.opacity_slider_move(event, cx) {
                    cx.stop_propagation();
                } else {
                    editor.font_drag_move(event.position, cx);
                }
            }))
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .when_some(self.arrow_label_cursor(), |canvas, cursor| {
                        canvas.cursor(cursor)
                    })
                    .child(board)
                    .debug_selector(|| "native-canvas".to_owned())
                    .on_mouse_down(MouseButton::Left, cx.listener(Self::down))
                    .on_mouse_down(MouseButton::Middle, cx.listener(Self::down))
                    .on_mouse_down(MouseButton::Right, cx.listener(Self::down))
                    .on_mouse_move(cx.listener(Self::movement))
                    .on_mouse_up(MouseButton::Left, cx.listener(Self::up))
                    .on_mouse_up_out(MouseButton::Left, cx.listener(Self::up))
                    .on_mouse_up(MouseButton::Middle, cx.listener(Self::up))
                    .on_scroll_wheel(cx.listener(Self::wheel))
                    .on_pinch(cx.listener(Self::pinch))
                    .on_drop(cx.listener(
                        |editor, drag: &library_panel::LibraryDrag, window, _| {
                            editor.insert_library(
                                drag.ids.clone(),
                                editor.world(window.mouse_position()),
                            );
                        },
                    )),
            )
            .on_drop(
                cx.listener(|editor, paths: &gpui::ExternalPaths, window, cx| {
                    if editor.popup_presented() {
                        return;
                    }
                    let position = editor.world(window.mouse_position());
                    editor.drop_files(paths.paths(), position, cx);
                }),
            );
        let (tools, tool_overflow) = self.tool_strip(window, cx);
        let chrome = div()
            .size_full()
            .child(
                div()
                    .absolute()
                    .left_4()
                    .top_4()
                    .w(px(208.))
                    .min_w_0()
                    .flex()
                    .gap_2()
                    .items_center()
                    .child(
                        self.icon_button("menu", "Menu", "menu", self.menu)
                            .debug_selector(|| "menu".into())
                            .flex_shrink_0()
                            .bg(rgb(p.canvas_control))
                            .on_click(cx.listener(|e, _, _, cx| {
                                e.projects.open = false;
                                e.context_menu = None;
                                e.context_request = e.context_request.wrapping_add(1);
                                e.menu = !e.menu;
                                cx.notify();
                            })),
                    )
                    .child(
                        self.button("pages", filename, self.projects.open)
                            .debug_selector(|| "pages".into())
                            .flex_1()
                            .min_w_0()
                            .text_ellipsis()
                            .on_click(cx.listener(|editor, _, _, cx| editor.toggle_pages(cx))),
                    ),
            )
            .child(tools)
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
                            .on_click(cx.listener(|e, _, window, cx| {
                                if e.interface("viewMode") {
                                    return;
                                }
                                e.toggle_assets(window, cx);
                            })),
                    )
                    .child(
                        self.icon_button("library", "Library", "library", self.library)
                            .debug_selector(|| "library".to_owned())
                            .bg(rgb(p.canvas_control))
                            .on_click(cx.listener(|e, _, _, cx| {
                                if e.interface("viewMode") {
                                    return;
                                }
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
                    .gap(px(10.))
                    .child(
                        div()
                            .flex()
                            .bg(rgb(p.canvas_control))
                            .rounded_lg()
                            .overflow_hidden()
                            .child(
                                self.icon_button("minus", "Zoom out", "zoom-out", false)
                                    .rounded_none()
                                    .on_click(cx.listener(|e, _, _, cx| {
                                        e.client.send("run_action", json!({"name":"zoomOut"}));
                                        cx.notify();
                                    })),
                            )
                            .child(
                                self.button(
                                    "zoom",
                                    format!("{}%", (self.zoom * 100.).round()),
                                    false,
                                )
                                .w(px(60.))
                                .h(px(36.))
                                .p_0()
                                .rounded_none()
                                .flex()
                                .items_center()
                                .justify_center()
                                .on_click(cx.listener(
                                    |e, _, _, cx| {
                                        e.client.send("run_action", json!({"name":"resetZoom"}));
                                        cx.notify();
                                    },
                                )),
                            )
                            .child(
                                self.icon_button("plus", "Zoom in", "zoom-in", false)
                                    .rounded_none()
                                    .on_click(cx.listener(|e, _, _, cx| {
                                        e.client.send("run_action", json!({"name":"zoomIn"}));
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .bg(rgb(p.canvas_control))
                            .rounded_lg()
                            .overflow_hidden()
                            .child(
                                self.icon_button("undo", "Undo", "undo", false)
                                    .rounded_none()
                                    .debug_selector(|| "undo".into())
                                    .when(self.snapshot.as_ref().is_none_or(|s| !s.can_undo), |d| {
                                        d.opacity(0.4)
                                    })
                                    .on_click(
                                        cx.listener(|e, _, w, cx| e.invoke_action("undo", w, cx)),
                                    ),
                            )
                            .child(
                                self.icon_button("redo", "Redo", "redo", false)
                                    .rounded_none()
                                    .debug_selector(|| "redo".into())
                                    .when(self.snapshot.as_ref().is_none_or(|s| !s.can_redo), |d| {
                                        d.opacity(0.4)
                                    })
                                    .on_click(
                                        cx.listener(|e, _, w, cx| e.invoke_action("redo", w, cx)),
                                    ),
                            ),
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
                    .when(
                        self.browser_downloads.rows().next().is_none()
                            || window.viewport_size().width >= px(640.),
                        |view| {
                            view.child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(rgb(p.muted))
                                    .child(self.status.clone()),
                            )
                        },
                    )
                    .when(self.browser_downloads.rows().next().is_some(), |view| {
                        view.child(
                            self.button("downloads", "Downloads", self.browser_downloads.open)
                                .debug_selector(|| "downloads".into())
                                .on_click(cx.listener(|editor, _, _, cx| {
                                    editor.browser_downloads.open = !editor.browser_downloads.open;
                                    cx.notify();
                                })),
                        )
                    })
                    .child(
                        self.icon_button("help", "Help", "help", false)
                            .bg(rgb(p.canvas_control))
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
            && self.shape_action("visible")
            && !self.projects.open
        {
            root = root.child(self.inspector(cx));
        }
        if self.projects.open && !self.interface("zenMode") {
            root = root.child(self.project_panel(window, cx));
        }
        if self.menu {
            let trigger = Bounds::new(
                point(window.rem_size(), window.rem_size()),
                size(px(36.), px(36.)),
            );
            let mut menu = div()
                .id("main-menu")
                .debug_selector(|| "main-menu".into())
                .absolute()
                .occlude()
                .left_4()
                .top(px(62.))
                .w(px(230.))
                .max_h((window.viewport_size().height - px(78.)).max(px(1.)))
                .overflow_y_scroll()
                .p_2()
                .flex()
                .flex_col()
                .bg(rgb(p.panel))
                .rounded_lg()
                .border_1()
                .border_color(rgb(p.border))
                .on_mouse_down_out(cx.listener(move |editor, event: &MouseDownEvent, _, cx| {
                    // Let the trigger's click toggle the menu after outside-press capture.
                    if !trigger.contains(&event.position) {
                        editor.menu = false;
                        cx.notify();
                    }
                }));
            menu = menu
                .child(
                    self.button("new-drawing", "New drawing...", false)
                        .debug_selector(|| "new-drawing".into())
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(|editor, _, _, cx| editor.prompt_page(cx))),
                )
                .child(
                    self.button("menu-new-project", "New project...", false)
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(|editor, _, _, cx| editor.prompt_project(true, cx))),
                )
                .child(
                    self.button("menu-open-project", "Open project...", false)
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(|editor, _, _, cx| editor.prompt_project(false, cx))),
                )
                .child(
                    self.button("open", "Open...    Ctrl+O", false)
                        .block_mouse_except_scroll()
                        .debug_selector(|| "open".into())
                        .on_click(cx.listener(|e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.open("import_file", cx);
                        })),
                )
                .child(
                    self.button("save", "Save    Ctrl+S", false)
                        .block_mouse_except_scroll()
                        .debug_selector(|| "save".into())
                        .on_click(cx.listener(|e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.save_current(cx);
                            cx.notify();
                        })),
                )
                .child(
                    self.button("saveas", "Save as...", false)
                        .block_mouse_except_scroll()
                        .debug_selector(|| "saveas".into())
                        .on_click(cx.listener(|e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.save_as("excalidraw", cx);
                        })),
                )
                .child(
                    self.button("fit", "Zoom to fit    Shift+1", false)
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(|e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.fit();
                        })),
                )
                .child(
                    self.button("grid", "Toggle grid", false)
                        .block_mouse_except_scroll()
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
                        .block_mouse_except_scroll()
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
            menu = menu.child(
                self.button("export", "Export image...", false)
                    .block_mouse_except_scroll()
                    .on_click(cx.listener(|e, _, w, cx| {
                        e.menu = false;
                        e.focus.focus(w, cx);
                        e.export_open = true;
                        cx.notify();
                    })),
            );
            menu = menu.child(
                self.button("mermaid", "Mermaid diagram...", false)
                    .block_mouse_except_scroll()
                    .on_click(cx.listener(|e, _, w, cx| {
                        if e.interface("viewMode") {
                            return;
                        }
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
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(move |e, _, w, cx| {
                            e.menu = false;
                            e.focus.focus(w, cx);
                            e.set_interface(key, !e.interface(key));
                            cx.notify();
                        })),
                );
            }
            if self
                .browser
                .as_ref()
                .is_some_and(|browser| !browser.popups.records.is_empty())
            {
                menu = menu.child(
                    self.button("browser-pages", "Browser pages", false)
                        .debug_selector(|| "browser-pages".into())
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(|editor, _, _, cx| {
                            editor.menu = false;
                            editor.popup_switcher = true;
                            cx.notify();
                        })),
                );
            }
            menu = menu.child(
                self.button(
                    "language",
                    self.locale.text("labels.language", "Language"),
                    false,
                )
                .block_mouse_except_scroll()
                .debug_selector(|| "language".into())
                .on_click(cx.listener(|e, _, w, cx| {
                    e.menu = false;
                    e.focus.focus(w, cx);
                    e.dialog = Some(Dialog::Language);
                    cx.notify();
                })),
            );
            if let Some(browser) = &self.browser {
                let audio = browser.audio;
                let waiting = browser.audio_request.is_some();
                menu = menu.child(div().text_size(px(11.)).text_color(rgb(p.muted)).child(
                    if audio.is_some_and(|audio| audio.playing_audio) {
                        "All embeds in this window, playing"
                    } else {
                        "All embeds in this window"
                    },
                ));
                menu = menu.child(
                    self.button(
                        "browser-audio-toggle",
                        match audio {
                            Some(audio) if audio.muted => "Enable browser audio",
                            Some(_) => "Mute browser audio",
                            None => "Checking browser audio",
                        },
                        audio.is_some_and(|audio| !audio.muted),
                    )
                    .block_mouse_except_scroll()
                    .debug_selector(|| "browser-audio-toggle".into())
                    .when(waiting || audio.is_none(), |button| button.opacity(0.4))
                    .on_click(cx.listener(|editor, _, _, cx| {
                        if let Some(browser) = &mut editor.browser
                            && browser.audio_request.is_none()
                            && let Some(audio) = browser.audio
                            && let Err(error) = browser.request_audio(Some(!audio.muted))
                        {
                            editor.error =
                                Some(format!("Could not change browser audio: {error:#}"));
                        }
                        cx.notify();
                    })),
                );
            }
            root = root.child(menu);
        }
        if self.library && !self.interface("viewMode") {
            root = root.child(self.library_panel(window, cx));
        }
        if self.context_menu.is_some() {
            root = root.child(self.context_panel(cx));
        }
        let selected_ids = self.ids();
        if !selecting_link
            && self.dialog.is_none()
            && selected_ids.len() == 1
            && let Some(element) = self.elements().find(|element| {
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
            let y = ((bounds[1].as_f64().unwrap_or(0.) + self.scroll.1) * self.zoom).clamp(
                80.,
                (f64::from(self.bounds.get().size.height) - 48.).max(80.),
            );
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
                            .debug_selector(|| "follow-link".into())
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
        if self.assets.open && !self.interface("viewMode") {
            root = root.child(self.assets_panel(window, cx));
        }
        let stopped_browser = self
            .browser_failed
            .then(|| "Embedded browser stopped".to_owned());
        if let Some(error) = self.error.as_ref().or(stopped_browser.as_ref()) {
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
                    .when(self.browser_failed, |banner| {
                        banner.child(
                            self.button("restart-browser", "Restart browser", false)
                                .debug_selector(|| "restart-browser".into())
                                .on_click(cx.listener(|editor, _, window, cx| {
                                    cx.stop_propagation();
                                    editor.focus.focus(window, cx);
                                    editor.restart_browser(None, window, cx);
                                })),
                        )
                    })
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
            let element = self.elements().find(|e| e["id"] == *id);
            let geometry = self.snapshot.as_ref().map(|s| &s.ui["editingTextGeometry"]);
            let style = self.snapshot.as_ref().map(|s| &s.ui["editingTextStyle"]);
            let x = geometry
                .and_then(|g| g["x"].as_f64())
                .or_else(|| element.and_then(|e| e["x"].as_f64()))
                .unwrap_or(*x);
            let y = geometry
                .and_then(|g| g["y"].as_f64())
                .or_else(|| element.and_then(|e| e["y"].as_f64()))
                .unwrap_or(*y);
            let width = geometry
                .and_then(|g| g["width"].as_f64())
                .or_else(|| element.and_then(|e| e["width"].as_f64()))
                .unwrap_or(240.);
            let canvas_text = rotated_text.then(|| text_input::CanvasText {
                bounds: Bounds::new(
                    self.bounds.get().origin
                        + point(
                            px(((x + self.scroll.0) * self.zoom) as f32),
                            px(((y + self.scroll.1) * self.zoom) as f32),
                        ),
                    size(
                        px((width * self.zoom).max(1.) as f32),
                        px(
                            (geometry.and_then(|g| g["height"].as_f64()).unwrap_or(25.) * self.zoom)
                                .max(1.) as f32,
                        ),
                    ),
                ),
                angle: geometry.and_then(|g| g["angle"].as_f64()).unwrap_or(0.) as f32,
                input_width: px((geometry
                    .and_then(|g| g["inputWidth"].as_f64())
                    .unwrap_or(width)
                    * self.zoom)
                    .max(1.) as f32),
            });
            let soft_wrap =
                element.is_some_and(|e| e["autoResize"] == false || !e["containerId"].is_null());
            let font_size = style
                .and_then(|s| s["fontSize"].as_f64())
                .or_else(|| element.and_then(|e| e["fontSize"].as_f64()))
                .unwrap_or(20.) as f32
                * self.zoom as f32;
            let family = text_input::drawing_font_family(
                style
                    .and_then(|s| s.get("fontFamily"))
                    .or_else(|| element.and_then(|e| e.get("fontFamily")))
                    .unwrap_or(&Value::Null),
            );
            let line_height = style
                .and_then(|s| s["lineHeight"].as_f64())
                .or_else(|| element.and_then(|e| e["lineHeight"].as_f64()))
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
                || input.read(cx).canvas_text != canvas_text
                || input.read(cx).soft_wrap != soft_wrap
            {
                input.update(cx, |i, cx| {
                    i.font_size = font_size;
                    i.font_family = family;
                    i.line_height = line_height;
                    i.text_align = align;
                    i.canvas_text = canvas_text;
                    i.soft_wrap = soft_wrap;
                    cx.notify();
                });
            }
            let color = self
                .snapshot
                .as_ref()
                .and_then(|s| s.ui["editingTextColor"].as_str())
                .and_then(|c| gpui::Rgba::try_from(c).ok())
                .unwrap_or_else(|| rgb(p.ink));
            let opacity = self
                .snapshot
                .as_ref()
                .and_then(|snapshot| snapshot.ui["editingTextStyle"]["opacity"].as_f64())
                .or_else(|| element.and_then(|element| element["opacity"].as_f64()))
                .unwrap_or(100.) as f32
                / 100.;
            let overlay_bounds = canvas_text.map(|g| g.hit_bounds());
            root = root.child(
                div()
                    .debug_selector(|| "inline-text".into())
                    .absolute()
                    .left(px(((x + self.scroll.0) * self.zoom) as f32))
                    .when(canvas_text.is_none(), |div| div.occlude())
                    .top(px(((y + self.scroll.1) * self.zoom) as f32))
                    .w(px((geometry
                        .and_then(|g| g["inputWidth"].as_f64())
                        .unwrap_or(width)
                        * self.zoom)
                        .max(1.) as f32))
                    .when_some(overlay_bounds, |div, bounds| {
                        div.left(bounds.left() - self.bounds.get().left())
                            .top(bounds.top() - self.bounds.get().top())
                            .w(bounds.size.width)
                            .h(bounds.size.height)
                    })
                    .when(overlay_bounds.is_none(), |div| div.min_h(px(30.)))
                    .text_color(color)
                    .opacity(opacity)
                    .child(input.clone()),
            );
        }
        root = root.child(self.auxiliary_panels(window, cx));
        root = root.child(tool_overflow);
        if self.interface("shortcutsOpen") && self.dialog.is_none() {
            self.dialog = Some(Dialog::Help);
        }
        if !self.interface("shortcutsOpen") && matches!(self.dialog, Some(Dialog::Help)) {
            self.dialog = None;
        }
        if self.popup_presented() {
            root = root.child(self.popup_overlay(window, cx));
        } else if self.popup_switcher {
            root = root.child(self.popup_list_panel(cx));
        }
        if self.browser_downloads.open {
            root = root.child(self.downloads_panel(cx));
        }
        if let Some(dialog) = &self.dialog
            && !matches!(
                dialog,
                Dialog::RecoveredText { .. }
                    | Dialog::Browser(_)
                    | Dialog::BrowserFiles(_)
                    | Dialog::BrowserOptions(_)
                    | Dialog::BrowserColor(_)
            )
        {
            let (title, input) = match dialog {
                Dialog::Text { input, .. } => ("Edit text", Some(input.clone())),
                Dialog::RecoveredText { .. }
                | Dialog::Browser(_)
                | Dialog::BrowserFiles(_)
                | Dialog::BrowserOptions(_)
                | Dialog::BrowserColor(_) => {
                    unreachable!()
                }
                Dialog::Property { input, .. } => ("Edit property", Some(input.clone())),
                Dialog::Action { .. } => ("Change property", None),
                Dialog::Color { .. } => ("Choose color", None),
                Dialog::Mermaid { input } => ("Mermaid diagram", Some(input.clone())),
                Dialog::Help => ("Keyboard shortcuts", None),
                Dialog::Language => ("Language", None),
                Dialog::DeleteLibrary(_) => ("Remove library items", None),
                Dialog::Unsaved(_) => ("Save changes?", None),
            };
            let mut modal = div()
                .debug_selector(|| "dialog".into())
                .w(px(500.))
                .max_w((window.viewport_size().width - px(32.)).max(px(1.)))
                .max_h((window.viewport_size().height - px(32.)).max(px(1.)))
                .p_5()
                .bg(rgb(p.panel))
                .rounded_lg()
                .border_1()
                .border_color(rgb(p.border))
                .flex()
                .flex_col()
                .gap_4()
                .child(div().flex_shrink_0().child(self.locale.label(title)));
            let mut body = div()
                .id("dialog-content")
                .debug_selector(|| "dialog-content".into())
                .min_h_0()
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .gap_4();
            if let Dialog::Action { form, .. } = dialog {
                body = body.child(form.clone());
            }
            if let Dialog::Color { picker, .. } = dialog {
                body = body.child(picker.clone());
            }
            if matches!(dialog, Dialog::Language) {
                body = body.child(
                    div()
                        .id("languages")
                        .max_h(px(360.))
                        .overflow_y_scroll()
                        .flex()
                        .flex_col()
                        .children(self.locale.languages().iter().map(|language| {
                            let code = language.code.clone();
                            self.button(
                                format!("language-{code}"),
                                language.label.clone(),
                                self.locale.code() == code,
                            )
                            .block_mouse_except_scroll()
                            .on_click(cx.listener(
                                move |e, _, w, cx| {
                                    e.client.send("set_language", json!({"code":code}));
                                    e.dialog = None;
                                    e.focus.focus(w, cx);
                                    cx.notify();
                                },
                            ))
                        })),
                );
            }
            if let Dialog::DeleteLibrary(ids) = dialog {
                body = body.child(self.locale.text_with(
                    "alerts.removeItemsFromsLibrary",
                    "Delete {{count}} item(s) from library?",
                    &[("count", &ids.len().to_string())],
                ));
            }
            if let Some(input) = input {
                body = body.child(
                    div()
                        .flex_shrink_0()
                        .border_1()
                        .border_color(rgb(p.border))
                        .rounded_md()
                        .child(input),
                );
            } else if matches!(dialog, Dialog::Help) {
                body=body.child("V Select   R Rectangle   D Diamond   O Ellipse\nA Arrow   L Line   P Draw   T Text   E Eraser\nSpace + drag to pan. Ctrl + wheel to zoom.\nShift+1 Fit drawing. Shift+2 Fit selection.\nCtrl+Z Undo. Ctrl+Shift+Z Redo.\nCtrl+G Group. Ctrl+Shift+G Ungroup.\nCtrl+D Duplicate. Ctrl+/ Find an action. Ctrl+F Search. Ctrl+K Link.");
            }
            modal = modal.child(body);
            if let Dialog::Unsaved(action) = dialog {
                let save_action = action.clone();
                let discard_action = action.clone();
                modal = modal.child("Your drawing has unsaved changes.").child(
                    div()
                        .flex_shrink_0()
                        .flex()
                        .justify_end()
                        .gap_2()
                        .child(
                            self.button("unsaved-cancel", "Cancel", false)
                                .debug_selector(|| "unsaved-cancel".into())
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
                        .flex_shrink_0()
                        .flex()
                        .justify_end()
                        .gap_2()
                        .child(
                            self.button("cancel", "Cancel", false)
                                .debug_selector(|| "dialog-cancel".into())
                                .on_click(cx.listener(|e, _, w, cx| e.cancel_dialog(w, cx))),
                        )
                        .child(
                            self.button(
                                "done",
                                if matches!(dialog, Dialog::DeleteLibrary(_)) {
                                    "Remove"
                                } else {
                                    "Done"
                                },
                                true,
                            )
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
        if chart_dialog["id"].is_string()
            && !matches!(
                self.dialog,
                Some(
                    Dialog::Browser(_)
                        | Dialog::BrowserFiles(_)
                        | Dialog::BrowserOptions(_)
                        | Dialog::BrowserColor(_)
                )
            )
        {
            root = root.child(chart_panel::render(self, cx));
        }
        if let Some(Dialog::Browser(open)) = &self.dialog {
            root = root.child(self.browser_dialog_panel(open, window, cx));
        }
        if let Some(Dialog::BrowserFiles(open)) = &self.dialog {
            root = root.child(self.browser_file_chooser_panel(open, window, cx));
        }
        if let Some(Dialog::BrowserOptions(open)) = &self.dialog {
            root = root.child(self.browser_option_menu_panel(open, window, cx));
        }
        if let Some(Dialog::BrowserColor(open)) = &self.dialog {
            root = root.child(self.browser_color_chooser_panel(open, window, cx));
        }
        root = root.child(self.font_picker_overlay(window, cx));
        root.children(self.cursor_hint.element())
            .child(recovery_panel)
            .child(self.browser_prompt_draft_notice(cx))
    }
}
fn main() -> anyhow::Result<()> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    if args.iter().any(|argument| argument == "--runtime-info") {
        println!(
            "{}",
            json!({"engineIdentity":serde_json::from_str::<Value>(engine_identity::REQUIRED_JSON)?,"executionOrigin":runtime::locate()?.origin()})
        );
        return Ok(());
    }
    if args.iter().any(|argument| argument == "--engine-identity") {
        println!("{}", engine_identity::REQUIRED_JSON);
        return Ok(());
    }
    let arg = |key: &str| {
        args.windows(2)
            .find(|a| a[0] == key)
            .map(|a| PathBuf::from(&a[1]))
    };
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "Cutboard Native\n\ncutboard-native [--socket PATH] [--file DRAWING.excalidraw]\n\nAgent commands: bun run start --help"
        );
        return Ok(());
    }
    let launch_ready = launch_ready::Signal::from_args(&args)?;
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
                let editor = cx.new(|cx| {
                    let mut editor = Editor::new(client, events, window, cx);
                    editor.launch_ready = launch_ready;
                    editor
                });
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
