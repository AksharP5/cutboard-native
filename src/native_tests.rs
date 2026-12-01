use super::*;
use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};
use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub(super) struct Service {
    child: Child,
    pub(super) directory: PathBuf,
    pub(super) socket: PathBuf,
}

pub(super) struct QuitOnDrop(pub(super) TestAppContext);

impl Drop for QuitOnDrop {
    fn drop(&mut self) {
        self.0.quit();
    }
}

impl Service {
    pub(super) fn start() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "cutboard-native-test-{}-{nonce}",
            std::process::id()
        ));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .unwrap();
        let socket = directory.join("engine.sock");
        let child = Command::new("bun")
            .env("XDG_DATA_HOME", directory.join("data"))
            .env("XDG_STATE_HOME", directory.join("state"))
            .arg("--tsconfig-override")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tsconfig.json"))
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("engine/server.ts"))
            .arg("--socket")
            .arg(&socket)
            .arg("--file")
            .arg(directory.join("drawing.excalidraw"))
            .arg("--no-autosave")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let service = Self {
            child,
            directory,
            socket,
        };
        let start = Instant::now();
        while ipc::request(&service.socket, "ping", json!({})).is_err() {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "Native test engine did not start"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        service
    }

    pub(super) fn editor(
        &self,
        client: ipc::Client,
        events: async_channel::Receiver<ipc::Event>,
        window: &mut Window,
        cx: &mut Context<Editor>,
    ) -> Editor {
        let mut editor = Editor::new(client, events, window, cx);
        editor.text_recovery = text_recovery::RecoveryState::at(self.directory.join("text-drafts"));
        editor
    }

    pub(super) fn client(&self) -> (ipc::Client, async_channel::Receiver<ipc::Event>) {
        ipc::Client::start_for_test(
            self.socket.clone(),
            self.directory.join("state"),
            self.directory.join("data"),
        )
    }

    pub(super) fn call(&self, method: &str, params: Value) -> Value {
        ipc::request(&self.socket, method, params).unwrap()
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        if let Ok(state) = ipc::request(&self.socket, "ping", json!({}))
            && state["filePath"].as_str() == self.directory.join("drawing.excalidraw").to_str()
            && let Some(pid) = state["enginePid"].as_u64()
            && pid != u64::from(self.child.id())
        {
            // A reconnect may have replaced this test's original child daemon.
            unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.directory);
    }
}

pub(super) fn draw(cx: &mut VisualTestContext, _: &Entity<Editor>) {
    cx.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

pub(super) fn wait_for(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    description: &str,
    condition: impl Fn(&Editor) -> bool,
) {
    let start = Instant::now();
    loop {
        cx.run_until_parked();
        if cx.read_entity(editor, |editor, _| condition(editor)) {
            draw(cx, editor);
            return;
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "Timed out waiting for {description}; UI error: {:?}",
            cx.read_entity(editor, |editor, _| editor.error.clone())
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn native_arrow_nudge_release_repairs_bindings_in_one_undo() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[
            {"id":"left","type":"rectangle","x":0,"y":100,"width":100,"height":80},
            {"id":"right","type":"rectangle","x":300,"y":100,"width":100,"height":80}
        ]}),
    );
    let connection = service.call(
        "connect",
        json!({"fromId":"left","toId":"right","label":"Attached label"}),
    );
    let arrow = connection["arrowId"].as_str().unwrap().to_owned();
    service.call("select", json!({"ids":["left","right",arrow]}));
    service.call("save", json!({}));
    let before = service.call("get_scene", json!({}));
    let binding = before["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["id"] == arrow)
        .unwrap()["startBinding"]["fixedPoint"]
        .clone();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(184),
        Some("native_nudge_release"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    wait_for(cx, &editor, "connected diagram selection", |editor| {
        editor.ids().len() == 3
    });
    cx.update(|window, cx| editor.update(cx, |editor, cx| editor.focus.focus(window, cx)));
    let keystroke = gpui::Keystroke::parse("right").unwrap();
    cx.simulate_event(gpui::KeyDownEvent {
        keystroke: keystroke.clone(),
        is_held: false,
        prefer_character_input: false,
    });
    wait_for(cx, &editor, "single source nudge", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == "left" && element["x"].as_f64() == Some(1.))
    });
    cx.simulate_event(gpui::KeyUpEvent { keystroke });
    wait_for(cx, &editor, "source binding repair on release", |editor| {
        editor.elements().any(|element| {
            element["id"] == arrow && element["startBinding"]["fixedPoint"] != binding
        })
    });
    let moved = service.call("get_scene", json!({}));
    service.call("undo", json!({}));
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&before)
    );
    service.call("redo", json!({}));
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&moved)
    );
}

#[test]
fn native_style_shortcuts_preserve_clipboard_elements_and_one_step_history() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"source","type":"rectangle","x":300,"y":200,"width":100,"height":80,
         "strokeColor":"#e03131","backgroundColor":"#ffc9c9","strokeWidth":4,"strokeStyle":"dashed","roughness":2,"opacity":70},
        {"id":"target","type":"rectangle","x":600,"y":200,"width":100,"height":80,
         "strokeColor":"#1971c2","backgroundColor":"transparent","strokeWidth":1,"strokeStyle":"solid","roughness":0,"opacity":100}
    ]}));
    service.call("select", json!({"ids":["source"]}));
    service.call("run_action", json!({"name":"copyStyles"}));
    service.call("select", json!({"ids":["target"]}));
    service.call("run_action", json!({"name":"pasteStyles"}));
    let expected = element_content(&service.call("get_scene", json!({})));
    service.call("undo", json!({}));
    let baseline = element_content(&service.call("get_scene", json!({})));
    service.call("select", json!({"ids":["source"]}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(185);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("native_style_shortcuts"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("native_style_shortcuts"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    wait_for(cx, &editor, "source style selection", |editor| {
        editor.ids() == ["source"]
    });
    cx.update(|window, cx| {
        cx.write_to_clipboard(ClipboardItem::new_string("Keep clipboard".into()));
        editor.update(cx, |editor, cx| editor.focus.focus(window, cx));
    });
    let revision = cx.read_entity(&editor, |editor, _| {
        editor.snapshot.as_ref().unwrap().revision
    });
    cx.simulate_keystrokes("ctrl-alt-c");
    wait_for(cx, &editor, "source copy-style shortcut", |editor| {
        editor.snapshot.as_ref().unwrap().revision > revision
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        baseline
    );
    service.call("select", json!({"ids":["target"]}));
    wait_for(cx, &editor, "target style selection", |editor| {
        editor.ids() == ["target"]
    });
    cx.simulate_keystrokes("ctrl-alt-v");
    wait_for(cx, &editor, "source paste-style shortcut", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == "target" && element["strokeColor"] == "#e03131")
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        expected
    );
    assert_eq!(
        cx.read_from_clipboard()
            .and_then(|item| item.text())
            .as_deref(),
        Some("Keep clipboard")
    );
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        draw(cx, &editor);
        std::fs::create_dir_all(&directory).unwrap();
        cx.update(|window, _| window.render_to_image().unwrap())
            .save(PathBuf::from(directory).join("native-style-shortcuts.png"))
            .unwrap();
    }
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo restores target styles", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == "target" && element["strokeColor"] == "#1971c2")
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        baseline
    );
    cx.simulate_keystrokes("ctrl-shift-z");
    wait_for(cx, &editor, "redo restores pasted styles", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == "target" && element["strokeColor"] == "#e03131")
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        expected
    );
}

pub(super) fn click(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
    draw(cx, editor);
    let bounds = cx
        .debug_bounds(selector)
        .unwrap_or_else(|| panic!("Native control {selector} was not rendered"));
    cx.simulate_click(bounds.center(), Modifiers::none());
}

pub(super) fn element_content(scene: &Value) -> Value {
    let mut elements = scene["elements"].clone();
    for element in elements.as_array_mut().unwrap() {
        let element = element.as_object_mut().unwrap();
        for key in ["version", "versionNonce", "updated", "index"] {
            element.remove(key);
        }
    }
    elements
}

#[test]
fn native_text_tool_uses_the_latest_idle_canvas_pointer() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[
            {"id":"old","type":"rectangle","x":400,"y":300,"width":160,"height":100},
            {"id":"current","type":"rectangle","x":700,"y":300,"width":160,"height":100}
        ]}),
    );
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("ui.pointer", json!({"phase":"move","x":480,"y":350}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(29),
        Some("native_text_stationary_pointer"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "stationary pointer initial state", |e| {
        e.tool() == "selection" && e.elements().count() == 2
    });
    cx.simulate_mouse_move(
        point(px(780.), px(350.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    assert_eq!(cx.read_entity(&editor, |e, _| e.pointer), (780., 350.));
    for (activation, scroll, target) in [
        ("t", 0., "current"),
        ("8", 300., "old"),
        ("toolbar", 0., "current"),
    ] {
        if activation != "t" {
            cx.simulate_keystrokes("v");
            wait_for(cx, &editor, "selection before stationary text", |e| {
                e.tool() == "selection"
            });
            service.call("set_viewport", json!({"scrollX":scroll}));
            wait_for(cx, &editor, "pan under the stationary pointer", |e| {
                e.scroll.0 == scroll
            });
        }
        if activation == "toolbar" {
            draw(cx, &editor);
            let text_button = cx.debug_bounds("text").unwrap().center();
            for position in [point(px(-20.), px(-20.)), text_button] {
                cx.simulate_mouse_move(position, MouseButton::Left, Modifiers::none());
                assert_eq!(
                    cx.read_entity(&editor, |e, _| e.canvas_pointer),
                    Some(point(px(780.), px(350.))),
                    "Leaving the canvas must retain its last source hover position"
                );
            }
            click(cx, &editor, "text");
        } else {
            cx.simulate_keystrokes(activation);
        }
        wait_for(cx, &editor, "stationary text tool", |e| e.tool() == "text");
        assert_eq!(
            cx.read_entity(&editor, |e, _| {
                e.snapshot.as_ref().unwrap().ui["textToolHover"].clone()
            }),
            json!({"type":"container","elementId":target}),
            "Text activation {activation} must use the current canvas pointer"
        );
        assert!(cx.read_entity(&editor, |e, _| {
            e.text_feedback_layer.is_some()
                && e.dialog.is_none()
                && !e.snapshot.as_ref().unwrap().dirty
        }));
    }
}

#[test]
fn native_text_drag_sets_width_and_reset_keeps_the_editor_and_caret() {
    native_text_wrap_reset(false);
}

#[test]
fn native_text_edit_alt_w_toggles_wrap_and_keeps_the_caret() {
    native_text_wrap_reset(true);
}

fn native_text_wrap_reset(use_shortcut: bool) {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(21),
        Some("native_text_width"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "text width initial state", |e| {
        e.snapshot.is_some()
    });
    click(cx, &editor, "text");
    wait_for(cx, &editor, "text width tool", |e| e.tool() == "text");
    let start = point(px(500.), px(300.));
    let end = point(px(660.), px(300.));
    cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(end, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "source text width preview before release",
        |e| {
            e.dialog.is_none()
                && e.text_feedback_layer.is_some()
                && e.snapshot
                    .as_ref()
                    .is_some_and(|s| s.ui["textSizing"]["width"] == 160.)
        },
    );
    cx.simulate_mouse_up(end, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "text width editor after release", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    let session = cx.read_entity(&editor, |e, _| match &e.dialog {
        Some(Dialog::Text { session_id, .. }) => session_id.clone(),
        _ => unreachable!(),
    });
    let content = "A sentence long enough to wrap within the width I dragged";
    cx.simulate_input(content);
    wait_for(cx, &editor, "text width and wrapped source content", |e| {
        e.elements().any(|element| {
            element["originalText"] == content
                && element["width"] == 160.
                && element["autoResize"] == false
                && element["text"]
                    .as_str()
                    .is_some_and(|text| text.contains('\n'))
        })
    });
    let reset = cx.read_entity(&editor, |e, _| {
        let text = e
            .elements()
            .find(|element| element["type"] == "text")
            .unwrap();
        e.bounds.get().origin
            + point(
                px(((text["x"].as_f64().unwrap() + 160. + 16. + e.scroll.0) * e.zoom) as f32),
                px(((text["y"].as_f64().unwrap()
                    + text["height"].as_f64().unwrap() / 2.
                    + e.scroll.1)
                    * e.zoom) as f32),
            )
    });
    if use_shortcut {
        cx.simulate_keystrokes("alt-w");
    } else {
        cx.simulate_click(reset, Modifiers::none());
    }
    wait_for(
        cx,
        &editor,
        "source reset preserves the live text session",
        |e| {
            matches!(&e.dialog, Some(Dialog::Text { session_id, .. }) if session_id == &session)
                && e.elements().any(|element| {
                    element["originalText"] == content
                        && element["autoResize"] == true
                        && element["width"].as_f64().unwrap_or(0.) > 160.
                })
        },
    );
    cx.simulate_input(" and keep typing");
    wait_for(cx, &editor, "typing continues at the retained caret", |e| {
        e.elements()
            .any(|element| element["originalText"] == format!("{content} and keep typing"))
    });
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "text width edit completed", |e| {
        e.dialog.is_none()
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "undo typing after width reset", |e| {
        e.elements()
            .any(|element| element["originalText"] == content && element["autoResize"] == true)
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "source reset checkpoint groups original creation, sizing, and pre-reset typing",
        |e| e.elements().next().is_none(),
    );
}

#[test]
fn native_frame_title_at_low_zoom_selects_and_renames_without_creating_text() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"frame","type":"frame","name":"Roadmap","x":2000,"y":1600,"width":800,"height":600,"children":[]}]}));
    service.call("set_viewport", json!({"zoom":0.25,"scrollX":0,"scrollY":0}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(22),
        Some("native_frame_title"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "frame at low zoom", |e| {
        e.zoom == 0.25 && e.elements().any(|element| element["id"] == "frame")
    });
    let position = cx.read_entity(&editor, |e, _| {
        e.bounds.get().origin + point(px(505.), px(388.))
    });
    cx.simulate_click(position, Modifiers::none());
    wait_for(cx, &editor, "low zoom title selects its frame", |e| {
        e.ids() == ["frame"] && !e.pending_text
    });
    cx.simulate_event(MouseDownEvent {
        position,
        button: MouseButton::Left,
        modifiers: Modifiers::none(),
        click_count: 2,
        first_mouse: false,
    });
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "title opens frame-name input",
        |e| matches!(&e.dialog, Some(Dialog::Property { key, ids, .. }) if key == "name" && ids == &["frame"]),
    );
    cx.simulate_input("  Plan  ");
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "frame name committed", |e| {
        e.dialog.is_none() && e.elements().any(|element| element["name"] == "Plan")
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo restores the frame name", |e| {
        e.elements().any(|element| element["name"] == "Roadmap")
    });
    cx.simulate_event(MouseDownEvent {
        position,
        button: MouseButton::Left,
        modifiers: Modifiers::none(),
        click_count: 2,
        first_mouse: false,
    });
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "frame name reopened",
        |e| matches!(&e.dialog, Some(Dialog::Property { key, .. }) if key == "name"),
    );
    cx.simulate_input("   ");
    cx.simulate_keystrokes("escape");
    wait_for(
        cx,
        &editor,
        "Escape commits an empty frame name as the source default",
        |e| {
            e.dialog.is_none()
                && e.elements()
                    .any(|element| element["id"] == "frame" && element["name"].is_null())
        },
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "empty frame name remains undoable", |e| {
        e.elements().any(|element| element["name"] == "Roadmap")
    });
}

#[test]
fn native_fast_eraser_stages_crossed_shapes_and_cancels_or_commits_one_undo() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"first","type":"rectangle","x":600,"y":300,"width":20,"height":20,"backgroundColor":"#ff0000","fillStyle":"solid"},
        {"id":"second","type":"rectangle","x":650,"y":300,"width":20,"height":20,"backgroundColor":"#0000ff","fillStyle":"solid"},
        {"id":"locked","type":"rectangle","x":600,"y":300,"width":20,"height":20,"locked":true}
    ]}));
    service.call("save", json!({}));
    let before = service.call("get_scene", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(24),
        Some("native_fast_eraser"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "eraser fixture", |e| e.elements().count() == 3);
    cx.simulate_keystrokes("e");
    wait_for(cx, &editor, "eraser shortcut", |e| e.tool() == "eraser");
    let start = point(px(550.), px(310.));
    let end = point(px(700.), px(310.));
    cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(end, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "crossed shapes staged before release", |e| {
        e.elements().count() == 3
            && e.snapshot.as_ref().is_some_and(|s| {
                s.ui["erasurePendingIds"]
                    .as_array()
                    .is_some_and(|ids| ids.len() == 2)
                    && s.ui["eraserActive"] == true
                    && !s.dirty
            })
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&before)
    );
    cx.simulate_keystrokes("escape");
    cx.simulate_mouse_up(end, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "Escape cancels the eraser preview", |e| {
        e.tool() == "selection"
            && e.elements().count() == 3
            && e.snapshot.as_ref().is_some_and(|s| {
                s.ui["eraserActive"] == false && s.ui["erasurePendingIds"] == json!([]) && !s.dirty
            })
    });
    cx.simulate_keystrokes("e");
    wait_for(cx, &editor, "eraser reused", |e| e.tool() == "eraser");
    cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(end, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(end, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "one fast stroke erases both unlocked shapes",
        |e| {
            e.tool() == "eraser"
                && e.elements().count() == 1
                && e.elements().any(|element| element["id"] == "locked")
        },
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one undo restores the complete eraser stroke",
        |e| e.elements().count() == 3 && e.snapshot.as_ref().is_some_and(|s| !s.dirty),
    );
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&before)
    );
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_frame_title_gpu_stays_above_text_tool_hover() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"frame","type":"frame","name":"Roadmap","x":500,"y":400,"width":200,"height":150,"children":[]},
        {"id":"cover","type":"rectangle","x":490,"y":365,"width":240,"height":60,"backgroundColor":"#ffffff","strokeColor":"#ffffff","fillStyle":"solid","roughness":0},
        {"id":"diamond","type":"diamond","x":500,"y":376,"width":200,"height":40,"roughness":0}
    ]}));
    service.call("set_tool", json!({"tool":"text"}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(23),
        Some("native_frame_hover_gpu"),
        platform.text_system(),
        Box::new(gpui_platform::current_headless_renderer),
        assets::Assets,
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "frame title GPU fixture", |e| {
        e.tool() == "text" && e.elements().count() == 3
    });
    let before = cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Headless GPU readback failed")
    });
    cx.simulate_mouse_move(
        point(px(600.), px(396.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "source diamond hover over the title", |e| {
        e.text_feedback_layer.is_some()
            && e.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["textToolHover"]["elementId"] == "diamond")
    });
    let after = cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Headless GPU readback failed")
    });
    let scale = cx.update(|window, _| window.scale_factor());
    let mut title_pixels = 0;
    for x in ((500. * scale) as u32)..((560. * scale) as u32) {
        for y in ((379. * scale) as u32)..((398. * scale) as u32) {
            let pixel = before.get_pixel(x, y);
            if pixel.0[..3] == [153, 153, 153] {
                title_pixels += 1;
                assert_eq!(
                    after.get_pixel(x, y),
                    pixel,
                    "text-tool hover painted over a frame title"
                );
            }
        }
    }
    assert!(
        title_pixels > 30,
        "frame title must remain visible above later opaque canvas elements"
    );
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        fs::create_dir_all(&directory).unwrap();
        before
            .save(directory.join("frame-title-before-hover-gpu.png"))
            .unwrap();
        after
            .save(directory.join("frame-title-hover-gpu.png"))
            .unwrap();
    }
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_fractional_pan_gpu_aligns_body_and_selection_to_backing_pixels() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"rectangle","type":"rectangle","x":2000,"y":1000,"width":320,"height":320,"backgroundColor":"#00ff00","fillStyle":"solid","roughness":0}]}));
    service.call("set_viewport", json!({"zoom":0.25,"scrollX":0,"scrollY":0}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(25),
        Some("native_fractional_pan_gpu"),
        platform.text_system(),
        Box::new(gpui_platform::current_headless_renderer),
        assets::Assets,
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "fractional pan fixture", |e| {
        e.zoom == 0.25 && e.ids() == ["rectangle"]
    });
    let scale = cx.update(|window, _| window.scale_factor());
    let raw = 0.3125 / (0.25 * f64::from(scale));
    service.call("set_viewport", json!({"scrollX":raw,"scrollY":-raw}));
    wait_for(cx, &editor, "fractional scroll received", |e| {
        e.scroll == (raw, -raw)
    });
    let fractional = cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Headless GPU readback failed")
    });
    service.call("set_viewport", json!({"scrollX":0,"scrollY":0}));
    wait_for(cx, &editor, "source-rounded scroll received", |e| {
        e.scroll == (0., 0.)
    });
    let rounded = cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Headless GPU readback failed")
    });
    let region = |image: &image::RgbaImage| {
        image::imageops::crop_imm(
            image,
            (480. * scale) as u32,
            (230. * scale) as u32,
            (120. * scale) as u32,
            (120. * scale) as u32,
        )
        .to_image()
    };
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        fs::create_dir_all(&directory).unwrap();
        fractional
            .save(directory.join("fractional-pan-gpu.png"))
            .unwrap();
        rounded.save(directory.join("rounded-pan-gpu.png")).unwrap();
    }
    assert_eq!(
        region(&fractional),
        region(&rounded),
        "a sub-half-pixel pan must keep source canvas content and feedback on the same backing pixels"
    );
    let pixel = 1. / (0.25 * f64::from(scale));
    service.call("set_viewport", json!({"scrollX":pixel,"scrollY":0}));
    wait_for(cx, &editor, "one backing pixel pan received", |e| {
        e.scroll == (pixel, 0.)
    });
    let moved = cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Headless GPU readback failed")
    });
    assert_ne!(
        region(&moved),
        region(&rounded),
        "a full-pixel pan must move the canvas"
    );
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_fractional_scale_gpu_snaps_element_ink_and_preserves_pinch_motion() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"rectangle","type":"rectangle","x":400.2,"y":300.2,"width":100,"height":80,"backgroundColor":"#00ff00","strokeColor":"transparent","fillStyle":"solid","roughness":0}]}));
    service.call("select", json!({"ids":[]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(27),
        Some("native_fractional_origin_gpu"),
        platform.text_system(),
        Box::new(gpui_platform::current_headless_renderer),
        assets::Assets,
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_scale_factor_change(1.5);
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "fractional element origin fixture", |e| {
        e.ids().is_empty()
            && e.layers
                .iter()
                .any(|layer| layer.layer.pixel_snap.is_some())
    });
    let snapped = cx.update(|window, _| window.render_to_image().expect("GPU readback failed"));
    cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            e.pinch = Some(PinchGesture {
                zoom: e.zoom,
                scroll: e.scroll,
                scale: 1.,
                anchor: (0., 0.),
            });
            cx.notify();
        })
    });
    draw(cx, &editor);
    let pinch = cx.update(|window, _| window.render_to_image().expect("GPU readback failed"));
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        fs::create_dir_all(&directory).unwrap();
        snapped
            .save(directory.join("element-origin-snapped-gpu.png"))
            .unwrap();
        pinch
            .save(directory.join("element-origin-pinch-gpu.png"))
            .unwrap();
    }
    // Actual source blit rounding puts this edge at backing x=600 instead of 600.3.
    let edge = snapped.get_pixel(600, 510).0;
    let moving_edge = pinch.get_pixel(600, 510).0;
    assert!(
        edge[0] < 5 && edge[1] == 255 && edge[2] < 5,
        "source-snapped edge: {edge:?}, dimensions {:?}, scale {}",
        snapped.dimensions(),
        cx.update(|window, _| window.scale_factor())
    );
    assert!(
        moving_edge[0] > 20 && moving_edge[2] > 20,
        "pinch must retain the fractional phase: {moving_edge:?}"
    );
    assert_eq!(snapped.get_pixel(650, 480), pinch.get_pixel(650, 480));
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["x"],
        400.2
    );
}

fn drop_file(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    path: &Path,
    position: Point<Pixels>,
) {
    drop_paths(cx, editor, vec![path.to_owned()], position);
}

fn drop_paths(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    paths: Vec<PathBuf>,
    position: Point<Pixels>,
) {
    let paths = gpui::ExternalPaths(paths.into());
    cx.simulate_event(gpui::FileDropEvent::Entered { position, paths });
    draw(cx, editor);
    cx.simulate_event(gpui::FileDropEvent::Pending { position });
    cx.simulate_event(gpui::FileDropEvent::Submit { position });
    cx.simulate_event(gpui::FileDropEvent::Exited);
    cx.simulate_event(gpui::FileDropEvent::Ended);
}

#[test]
fn native_canvas_text_clipboard_history_and_live_agent_updates_share_one_document() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(0),
        Some("native_editor_acceptance"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "shared engine snapshot", |editor| {
        editor.snapshot.is_some()
    });

    click(cx, &editor, "rectangle");
    wait_for(cx, &editor, "rectangle tool", |editor| {
        editor.tool() == "rectangle"
    });
    let start = point(px(500.), px(300.));
    let end = point(px(680.), px(400.));
    cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(end, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(end, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "drawn rectangle", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| state.can_undo)
            && editor.elements().any(|element| {
                element["type"] == "rectangle"
                    && element["width"] == 180.
                    && element["height"] == 100.
            })
    });
    let scene = service.call("get_scene", json!({}));
    let rectangle = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["type"] == "rectangle")
        .unwrap();
    let rectangle_id = rectangle["id"].as_str().unwrap().to_owned();
    assert_eq!(rectangle["height"], 100.);

    cx.simulate_event(MouseDownEvent {
        position: point(px(580.), px(350.)),
        button: MouseButton::Left,
        modifiers: Modifiers::none(),
        click_count: 2,
        first_mouse: false,
    });
    cx.simulate_mouse_up(
        point(px(580.), px(350.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "native text editor", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("Bound label");
    cx.simulate_keystrokes("ctrl-enter");
    wait_for(cx, &editor, "committed bound text", |editor| {
        editor.dialog.is_none()
            && editor
                .elements()
                .any(|element| element["originalText"] == "Bound label")
    });
    let scene = service.call("get_scene", json!({}));
    let text = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["type"] == "text")
        .unwrap();
    assert_eq!(text["containerId"], rectangle_id);
    let text_id = text["id"].as_str().unwrap().to_owned();
    let committed = element_content(&scene);

    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "first undo removes only bound text",
        |editor| {
            editor.elements().count() == 1
                && editor.elements().any(|element| {
                    element["id"] == rectangle_id
                        && element["type"] == "rectangle"
                        && element["width"] == 180.
                        && element["height"] == 100.
                })
        },
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "second undo leaves an empty drawing",
        |editor| {
            editor.elements().next().is_none()
                && editor
                    .snapshot
                    .as_ref()
                    .is_some_and(|state| !state.can_undo && state.can_redo)
        },
    );
    assert_eq!(service.call("get_state", json!({}))["canUndo"], false);

    cx.simulate_keystrokes("ctrl-shift-z");
    wait_for(
        cx,
        &editor,
        "first redo restores the same rectangle",
        |editor| {
            editor.elements().count() == 1
                && editor
                    .elements()
                    .any(|element| element["id"] == rectangle_id)
        },
    );
    cx.simulate_keystrokes("ctrl-shift-z");
    wait_for(
        cx,
        &editor,
        "second redo restores the same bound label",
        |editor| {
            editor.elements().count() == 2
                && editor.elements().any(|element| {
                    element["id"] == text_id
                        && element["containerId"] == rectangle_id
                        && element["originalText"] == "Bound label"
                })
        },
    );
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        committed
    );

    cx.simulate_keystrokes("ctrl-c");
    let copied = Instant::now();
    while !cx
        .read_from_clipboard()
        .and_then(|clipboard| clipboard.text())
        .is_some_and(|text| text.contains("excalidraw/clipboard"))
    {
        cx.run_until_parked();
        assert!(
            copied.elapsed() < Duration::from_secs(5),
            "Native copy did not produce a structured clipboard payload"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    cx.simulate_keystrokes("ctrl-v");
    wait_for(cx, &editor, "native clipboard paste", |editor| {
        editor
            .elements()
            .filter(|element| element["isDeleted"] != true)
            .count()
            == 4
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "shared clipboard undo", |editor| {
        editor
            .elements()
            .filter(|element| element["isDeleted"] != true)
            .count()
            == 2
    });

    let old_version = cx.read_entity(&editor, |editor, _| {
        editor
            .layers
            .iter()
            .find(|layer| layer.layer.id == rectangle_id)
            .unwrap()
            .layer
            .version
            .clone()
    });
    service.call("update_elements", json!({"updates":[{"id":rectangle_id,"fields":{"backgroundColor":"#ff0000","fillStyle":"solid"}}]}));
    wait_for(cx, &editor, "live external agent update", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == rectangle_id && element["backgroundColor"] == "#ff0000")
    });
    assert_ne!(
        cx.read_entity(&editor, |editor, _| editor
            .layers
            .iter()
            .find(|layer| layer.layer.id == rectangle_id)
            .unwrap()
            .layer
            .version
            .clone()),
        old_version
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_tool_switch_commits_last_text_and_cancels_pending_editor_handoff() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(13),
        Some("native_text_tool_switch"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "initial state", |editor| {
        editor.snapshot.is_some()
    });

    click(cx, &editor, "text");
    wait_for(cx, &editor, "text tool", |editor| editor.tool() == "text");
    cx.simulate_click(point(px(600.), px(400.)), Modifiers::none());
    wait_for(cx, &editor, "native text editor", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("Last typed characters");
    click(cx, &editor, "rectangle");
    wait_for(cx, &editor, "text committed by toolbar", |editor| {
        editor.tool() == "rectangle"
            && editor.dialog.is_none()
            && editor
                .elements()
                .any(|el| el["originalText"] == "Last typed characters")
    });
    assert!(service.call("get_state", json!({}))["ui"]["textSessionId"].is_null());
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one undo removes toolbar-committed text",
        |editor| {
            editor
                .elements()
                .all(|el| el["originalText"] != "Last typed characters")
        },
    );

    click(cx, &editor, "text");
    wait_for(cx, &editor, "text tool before pending handoff", |editor| {
        editor.tool() == "text"
    });
    cx.update(|window, cx| {
        editor.update(cx, |editor, cx| {
            editor.down(
                &MouseDownEvent {
                    position: point(px(700.), px(500.)),
                    button: MouseButton::Left,
                    modifiers: Modifiers::none(),
                    click_count: 1,
                    first_mouse: false,
                },
                window,
                cx,
            );
            assert!(editor.pending_text);
            editor.tool_select("rectangle", window, cx);
        });
    });
    wait_for(cx, &editor, "tool switch before text reply", |editor| {
        editor.tool() == "rectangle"
            && editor.dialog.is_none()
            && !editor.pending_text
            && editor.pending_text_edit.is_none()
            && !editor.drawing
    });
    assert!(service.call("get_state", json!({}))["ui"]["textSessionId"].is_null());
    assert_eq!(
        cx.read_entity(&editor, |editor, _| editor.error.clone()),
        None
    );
    assert_eq!(
        cx.read_entity(&editor, |editor, _| editor.elements().count()),
        0
    );
}

#[test]
fn native_menu_save_commits_text_and_cancelled_pickers_preserve_the_drawing() {
    let service = Service::start();
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(14),
        Some("native_menu_file_actions"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "initial state", |editor| {
        editor.snapshot.is_some()
    });
    click(cx, &editor, "text");
    wait_for(cx, &editor, "text tool", |editor| editor.tool() == "text");
    cx.simulate_click(point(px(600.), px(400.)), Modifiers::none());
    wait_for(cx, &editor, "text edit", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("Saved through the menu");
    click(cx, &editor, "menu");
    click(cx, &editor, "save");
    wait_for(cx, &editor, "menu save includes the last text", |editor| {
        editor.dialog.is_none()
            && editor
                .snapshot
                .as_ref()
                .is_some_and(|snapshot| !snapshot.dirty)
            && editor
                .elements()
                .any(|el| el["originalText"] == "Saved through the menu")
    });
    let saved: Value =
        serde_json::from_slice(&fs::read(service.directory.join("drawing.excalidraw")).unwrap())
            .unwrap();
    assert!(
        saved["elements"]
            .as_array()
            .unwrap()
            .iter()
            .any(|el| el["originalText"] == "Saved through the menu")
    );

    click(cx, &editor, "text");
    wait_for(cx, &editor, "text tool before immediate save", |editor| {
        editor.tool() == "text"
    });
    cx.update(|window, cx| {
        editor.update(cx, |editor, cx| {
            editor.down(
                &MouseDownEvent {
                    position: point(px(900.), px(600.)),
                    button: MouseButton::Left,
                    modifiers: Modifiers::none(),
                    click_count: 1,
                    first_mouse: false,
                },
                window,
                cx,
            );
            assert!(editor.pending_text);
            editor.invoke_action("saveToActiveFile", window, cx);
            editor.stats = Value::Null;
            editor.client.send("get_stats", json!({}));
        });
    });
    wait_for(cx, &editor, "save before text handoff", |editor| {
        editor.dialog.is_none()
            && !editor.pending_text
            && editor.pending_text_edit.is_none()
            && editor.stats["elements"] == 1
            && editor
                .snapshot
                .as_ref()
                .is_some_and(|snapshot| !snapshot.dirty && snapshot.ui["textSessionId"].is_null())
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    let saved: Value =
        serde_json::from_slice(&fs::read(service.directory.join("drawing.excalidraw")).unwrap())
            .unwrap();
    assert_eq!(
        saved["elements"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|element| element["isDeleted"] != true)
            .count(),
        1
    );

    service.call("create_elements", json!({"elements":[{"id":"unsaved","type":"ellipse","x":800,"y":500,"width":100,"height":80}]}));
    wait_for(cx, &editor, "unsaved agent change", |editor| {
        editor.elements().any(|el| el["id"] == "unsaved")
    });
    let before = service.call("get_scene", json!({"includeDeleted":true}));
    click(cx, &editor, "menu");
    click(cx, &editor, "open");
    assert!(cx.did_prompt_for_paths());
    cx.simulate_path_prompt_response(|options| {
        assert!(options.files && !options.directories && !options.multiple);
        None
    });
    cx.run_until_parked();
    assert!(!cx.did_prompt_for_paths());
    assert_eq!(
        service.call("get_scene", json!({"includeDeleted":true}))["elements"],
        before["elements"]
    );
    assert!(
        cx.read_entity(&editor, |editor, _| editor.pending_check.is_none()
            && editor.after_save.is_none()
            && editor.error.is_none())
    );

    click(cx, &editor, "menu");
    click(cx, &editor, "saveas");
    assert!(cx.did_prompt_for_new_path());
    cx.simulate_new_path_selection(|_| None);
    cx.run_until_parked();
    assert!(!cx.did_prompt_for_new_path());
    let after = service.call("get_state", json!({}));
    assert_eq!(after["document"]["elements"], before["elements"]);
    assert_eq!(after["dirty"], true);
    assert_eq!(
        after["filePath"],
        service
            .directory
            .join("drawing.excalidraw")
            .to_str()
            .unwrap()
    );
    assert_eq!(
        serde_json::from_slice::<Value>(
            &fs::read(service.directory.join("drawing.excalidraw")).unwrap()
        )
        .unwrap(),
        saved
    );
}

#[test]
fn native_chart_paste_previews_choices_and_inserts_one_undoable_chart() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(17),
        Some("native_chart_paste"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(1000.)));
    wait_for(cx, &editor, "chart clipboard state", |e| {
        e.snapshot.is_some()
    });
    let table = "Month\tRevenue\tCosts\nJan\t12\t8\nFeb\t18\t9\nMar\t24\t10";
    cx.write_to_clipboard(ClipboardItem::new_string(table.to_owned()));
    cx.simulate_keystrokes("ctrl-v");
    wait_for(cx, &editor, "native chart choices", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|s| s.ui["chartDialog"].is_object())
    });
    assert!(cx.debug_bounds("chart-bar").is_some());
    assert!(cx.debug_bounds("chart-line").is_some());
    assert!(cx.debug_bounds("chart-radar").is_some());
    assert!(cx.debug_bounds("chart-plaintext").is_some());
    assert_eq!(service.call("get_state", json!({}))["dirty"], false);
    click(cx, &editor, "chart-shuffle");
    editor.update(cx, |e, _| {
        e.stats = Value::Null;
        e.client.send("get_stats", json!({}));
    });
    wait_for(cx, &editor, "chart previews drained", |e| {
        e.stats["elements"] == 0
    });
    let previews = [
        "chart-preview-bar",
        "chart-preview-line",
        "chart-preview-radar",
        "chart-preview-plaintext",
    ];
    let started = Instant::now();
    loop {
        cx.run_until_parked();
        draw(cx, &editor);
        if previews
            .iter()
            .all(|selector| cx.debug_bounds(selector).is_some())
        {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "chart images were not rendered"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    for selector in previews {
        let image = cx
            .debug_bounds(selector)
            .expect("chart image must be laid out");
        assert!(
            image.size.height <= px(220.),
            "{selector} overflows vertically: {image:?}"
        );
        assert!(
            image.size.width <= px(324.),
            "{selector} overflows horizontally: {image:?}"
        );
    }
    click(cx, &editor, "chart-bar");
    wait_for(cx, &editor, "chosen chart inserted", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|s| !s.ui["chartDialog"].is_object())
            && e.elements().any(|element| element["type"] == "rectangle")
    });
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .iter()
            .any(|element| element["originalText"] == "Revenue")
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "chart removed in one undo", |e| {
        e.elements().count() == 0
    });
    assert_eq!(service.call("get_state", json!({}))["dirty"], false);
    cx.simulate_keystrokes("ctrl-v");
    wait_for(cx, &editor, "chart choices reopened", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|s| s.ui["chartDialog"].is_object())
    });
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "chart choices cancelled", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|s| !s.ui["chartDialog"].is_object())
    });
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}

#[test]
fn native_font_hover_previews_without_committing_and_keeps_the_live_text_caret() {
    let service = Service::start();
    let content = "WWWWiiii font preview";
    service.call("create_elements", json!({"elements":[{"id":"text","type":"text","x":500,"y":300,"text":content,"fontFamily":5}]}));
    service.call("save", json!({}));
    let original = service.call("get_scene", json!({}))["elements"].clone();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(31),
        Some("native_font_preview"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(1100.)));
    wait_for(cx, &editor, "selected text for font preview", |e| {
        e.ids() == ["text"] && !e.layers.is_empty()
    });
    click(cx, &editor, "font-picker-trigger");
    super::font_picker_tests::catalog_ready(cx, &editor);
    let initial_svg = cx.read_entity(&editor, |e, _| e.layers[0].layer.svg.clone());
    let hover = |cx: &mut VisualTestContext, selector: &'static str| {
        draw(cx, &editor);
        let position = cx.debug_bounds(selector).unwrap().center();
        cx.simulate_mouse_move(position, MouseButton::Left, Modifiers::none());
    };
    for (selector, family) in [("font-row-6", 6), ("font-row-8", 8), ("font-row-6", 6)] {
        hover(cx, selector);
        wait_for(cx, &editor, "source font hover preview", |e| {
            e.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["fontPreview"]["fontFamily"] == family)
        });
        assert!(cx.read_entity(&editor, |e, _| e.layers[0].layer.svg != initial_svg));
        assert_eq!(service.call("get_scene", json!({}))["elements"], original);
        assert!(cx.read_entity(&editor, |e, _| !e.snapshot.as_ref().unwrap().dirty));
    }
    cx.simulate_mouse_move(
        point(px(900.), px(600.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(
        cx,
        &editor,
        "leaving fonts restores canonical glyphs",
        |e| {
            e.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["fontPreview"].is_null())
                && e.layers[0].layer.svg == initial_svg
        },
    );
    cx.simulate_keystrokes("escape enter");
    wait_for(cx, &editor, "live text before font preview", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    let (input, session) = cx.read_entity(&editor, |e, _| match &e.dialog {
        Some(Dialog::Text {
            input, session_id, ..
        }) => (input.clone(), session_id.clone()),
        _ => unreachable!(),
    });
    cx.simulate_keystrokes("home right right");
    click(cx, &editor, "font-picker-trigger");
    super::font_picker_tests::catalog_ready(cx, &editor);
    for preview in [true, false, true] {
        if preview {
            hover(cx, "font-row-6");
        } else {
            cx.simulate_mouse_move(
                point(px(900.), px(600.)),
                MouseButton::Left,
                Modifiers::none(),
            );
        }
        let family = if preview { 6 } else { 5 };
        wait_for(
            cx,
            &editor,
            "live native text uses source preview metrics",
            |e| {
                let Some(Dialog::Text {
                    input: current,
                    session_id,
                    ..
                }) = &e.dialog
                else {
                    return false;
                };
                current == &input
                    && session_id == &session
                    && e.snapshot
                        .as_ref()
                        .is_some_and(|s| s.ui["editingTextStyle"]["fontFamily"] == family)
            },
        );
        assert_eq!(
            cx.read_entity(&input, |input, _| input.font_family.clone()),
            text_input::native_font_family(family)
        );
        assert_eq!(service.call("get_scene", json!({}))["elements"], original);
        let width = cx.read_entity(&editor, |e, _| {
            e.snapshot.as_ref().unwrap().ui["editingTextGeometry"]["inputWidth"]
                .as_f64()
                .unwrap()
                * e.zoom
        });
        let input_width = f64::from(cx.debug_bounds("inline-text").unwrap().size.width);
        let half_device_pixel = cx.update(|window, _| 0.5 / f64::from(window.scale_factor()));
        assert!(
            (input_width - width).abs() <= half_device_pixel,
            "Native input width {input_width}, source preview width {width}"
        );
    }
    click(cx, &editor, "font-row-6");
    wait_for(cx, &editor, "font commit retains the text lease", |e| {
        matches!(&e.dialog,Some(Dialog::Text{input:current,session_id,..})if current==&input && session_id==&session)
            && e.elements().any(|element| element["fontFamily"] == 6)
    });
    cx.simulate_input("Z");
    cx.simulate_keystrokes("ctrl-enter");
    let edited = format!("{}Z{}", &content[..2], &content[2..]);
    wait_for(
        cx,
        &editor,
        "font hover and commit preserve the middle caret",
        |e| {
            e.dialog.is_none()
                && e.elements()
                    .any(|element| element["originalText"] == edited)
        },
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "later typing undoes to the font checkpoint",
        |e| {
            e.elements()
                .any(|element| element["originalText"] == content && element["fontFamily"] == 6)
        },
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one font undo restores the saved text", |e| {
        e.elements()
            .any(|element| element["originalText"] == content && element["fontFamily"] == 5)
            && !e.snapshot.as_ref().unwrap().dirty
    });
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}

#[test]
fn native_font_keyboard_preview_wraps_and_escape_preserves_the_text_editor() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"text","type":"text","x":500,"y":300,"text":"Keyboard preview","fontFamily":5}]}));
    service.call("save", json!({}));
    let original = service.call("get_scene", json!({}))["elements"].clone();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(33),
        Some("native_font_keyboard"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(1100.)));
    wait_for(cx, &editor, "keyboard font fixture", |e| {
        e.ids() == ["text"]
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "keyboard font text lease", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    let (input, session) = cx.read_entity(&editor, |e, _| match &e.dialog {
        Some(Dialog::Text {
            input, session_id, ..
        }) => (input.clone(), session_id.clone()),
        _ => unreachable!(),
    });
    click(cx, &editor, "font-picker-trigger");
    super::font_picker_tests::catalog_ready(cx, &editor);
    for (key, family) in [("down", 8), ("up", 5)] {
        cx.simulate_keystrokes(key);
        wait_for(
            cx,
            &editor,
            "keyboard font preview follows visible order",
            |e| {
                e.snapshot
                    .as_ref()
                    .is_some_and(|s| s.ui["fontPreview"]["fontFamily"] == family)
            },
        );
        assert_eq!(service.call("get_scene", json!({}))["elements"], original);
    }
    cx.simulate_keystrokes("escape");
    wait_for(
        cx,
        &editor,
        "Escape leaves the source preview without submitting text",
        |e| {
            matches!(&e.dialog, Some(Dialog::Text { input: current, session_id, .. }) if current == &input && session_id == &session)
                && e.snapshot
                    .as_ref()
                    .is_some_and(|s| s.ui["fontPreview"].is_null() && !s.dirty)
        },
    );
    assert!(cx.update(|window, cx| input.read(cx).focus_handle(cx).is_focused(window)));
    click(cx, &editor, "font-picker-trigger");
    super::font_picker_tests::catalog_ready(cx, &editor);
    cx.simulate_keystrokes("up");
    wait_for(cx, &editor, "next keyboard font preview", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|s| s.ui["fontPreview"]["fontFamily"] == 6)
    });
    cx.simulate_keystrokes("enter");
    wait_for(
        cx,
        &editor,
        "Enter commits one font while preserving the lease",
        |e| {
            matches!(&e.dialog, Some(Dialog::Text { input: current, session_id, .. }) if current == &input && session_id == &session)
                && e.elements().any(|element| element["fontFamily"] == 6)
        },
    );
    assert!(cx.update(|window, cx| input.read(cx).focus_handle(cx).is_focused(window)));
    cx.simulate_keystrokes("ctrl-enter");
    wait_for(cx, &editor, "font keyboard editor finished", |e| {
        e.dialog.is_none()
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one font keyboard undo restores saved content",
        |e| {
            e.elements().any(|element| element["fontFamily"] == 5)
                && !e.snapshot.as_ref().unwrap().dirty
        },
    );
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}

#[test]
fn native_text_formatting_keeps_the_editor_and_container_ink() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"box","type":"rectangle","x":500,"y":300,"width":200,"height":100,"label":{"text":"Before"}}]}));
    let original = service.call("get_scene", json!({}));
    let box_color = original["elements"][0]["strokeColor"].clone();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(16),
        Some("native_text_formatting"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(1000.)));
    wait_for(cx, &editor, "bound text scene", |editor| {
        editor.elements().count() == 2
    });
    cx.simulate_event(MouseDownEvent {
        position: point(px(600.), px(350.)),
        button: MouseButton::Left,
        modifiers: Modifiers::none(),
        click_count: 2,
        first_mouse: false,
    });
    cx.simulate_mouse_up(
        point(px(600.), px(350.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "bound text editor", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("Draft");
    let input = cx.read_entity(&editor, |editor, _| match &editor.dialog {
        Some(Dialog::Text { input, .. }) => input.clone(),
        _ => panic!("Missing active text input"),
    });
    click(cx, &editor, "property:fontFamily:6");
    wait_for(cx, &editor, "font applied in place", |editor| {
        editor
            .elements()
            .any(|element| element["type"] == "text" && element["fontFamily"] == 6)
    });
    click(cx, &editor, "property:fontSize:36");
    wait_for(cx, &editor, "size applied in place", |editor| {
        editor
            .elements()
            .any(|element| element["type"] == "text" && element["fontSize"] == 36)
    });
    click(cx, &editor, "swatch:strokeColor:1");
    wait_for(cx, &editor, "ink applied in place", |editor| {
        editor
            .elements()
            .any(|element| element["type"] == "text" && element["strokeColor"] == "#e03131")
    });
    assert!(cx.read_entity(
        &editor,
        |editor, _| matches!(&editor.dialog,Some(Dialog::Text{input:current,..})if current==&input)
    ));
    assert_eq!(cx.read_entity(&input, |input, _| input.font_size), 36.);
    assert_eq!(
        cx.read_entity(&input, |input, _| input.font_family.clone()),
        text_input::native_font_family(6)
    );
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["strokeColor"],
        box_color
    );
    cx.simulate_input(" tail");
    cx.simulate_keystrokes("ctrl-enter");
    wait_for(cx, &editor, "typing after formatting commits", |editor| {
        editor.dialog.is_none()
            && editor
                .elements()
                .any(|element| element["originalText"] == "Draft tail")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "typing undoes to formatting checkpoint",
        |editor| {
            editor.elements().any(|element| {
                element["originalText"] == "Draft"
                    && element["fontFamily"] == 6
                    && element["fontSize"] == 36
                    && element["strokeColor"] == "#e03131"
            })
        },
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_clipboard_keeps_multiline_text_in_one_element() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(15),
        Some("native_text_clipboard"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "initial clipboard state", |editor| {
        editor.snapshot.is_some()
    });
    let text = "First\nSecond\n\nThird";
    cx.write_to_clipboard(ClipboardItem::new_string(text.to_owned()));
    cx.simulate_mouse_move(
        point(px(600.), px(400.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.simulate_keystrokes("ctrl-v");
    wait_for(cx, &editor, "multiline source paste", |editor| {
        editor
            .elements()
            .filter(|element| element["type"] == "text")
            .count()
            == 1
    });
    let scene = service.call("get_scene", json!({}));
    let texts = scene["elements"].as_array().unwrap();
    assert_eq!(
        texts
            .iter()
            .map(|element| element["originalText"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [text]
    );
    assert!(
        (texts[0]["x"].as_f64().unwrap() + texts[0]["width"].as_f64().unwrap() / 2. - 600.).abs()
            < 0.01
    );
    assert!(
        (texts[0]["y"].as_f64().unwrap() + texts[0]["height"].as_f64().unwrap() / 2. - 400.).abs()
            < 0.01
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo removes pasted text", |editor| {
        editor.elements().count() == 0
    });
    cx.simulate_keystrokes("ctrl-shift-v");
    wait_for(cx, &editor, "plain source paste", |editor| {
        editor.elements().count() == 1
            && editor
                .elements()
                .any(|element| element["originalText"] == text)
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo removes plain paste", |editor| {
        editor.elements().count() == 0
    });
    assert!(
        !service.call("get_state", json!({}))["dirty"]
            .as_bool()
            .unwrap()
    );
}

#[test]
fn native_saved_assets_and_image_clipboard_embed_files_and_share_undo() {
    let service = Service::start();
    let image_path = service.directory.join("red.png");
    image::RgbaImage::from_pixel(24, 16, image::Rgba([255, 0, 0, 255]))
        .save(&image_path)
        .unwrap();
    let imported = service.call(
        "asset_import",
        json!({"path":image_path,"title":"Native acceptance image","kind":"image"}),
    );
    let asset_id = imported["asset"]["id"].as_str().unwrap().to_owned();
    service.call("undo", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(2),
        Some("native_assets_acceptance"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "initial asset document", |editor| {
        editor.snapshot.is_some()
    });
    click(cx, &editor, "assets");
    wait_for(cx, &editor, "saved asset preview", |editor| {
        editor.assets.open
            && editor.assets.saved.len() == 1
            && editor.assets.saved[0]["previewDataURL"]
                .as_str()
                .is_some_and(|value| value.starts_with("data:image/png;base64,"))
    });
    click(cx, &editor, "asset-use-true-0");
    wait_for(cx, &editor, "saved asset insertion", |editor| {
        editor.elements().any(|element| {
            element["type"] == "image" && element["customData"]["asset"]["id"] == asset_id
        })
    });
    let scene = service.call("get_scene", json!({}));
    assert_eq!(scene["files"].as_object().unwrap().len(), 1);
    assert!(scene["files"].as_object().unwrap().values().all(|file| {
        file["dataURL"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,")
    }));
    click(cx, &editor, "assets-close");
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "asset undo", |editor| {
        editor
            .elements()
            .all(|element| element["isDeleted"] == true)
    });

    cx.write_to_clipboard(ClipboardItem::new_image(&gpui::Image::from_bytes(
        gpui::ImageFormat::Png,
        fs::read(&image_path).unwrap(),
    )));
    cx.simulate_keystrokes("ctrl-v");
    wait_for(cx, &editor, "native image clipboard paste", |editor| {
        editor
            .elements()
            .filter(|element| element["type"] == "image" && element["isDeleted"] != true)
            .count()
            == 1
    });
    let scene = service.call("get_scene", json!({}));
    let image = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["isDeleted"] != true)
        .unwrap();
    let file_id = image["fileId"].as_str().unwrap();
    assert_eq!(scene["files"][file_id]["mimeType"], "image/png");
    assert!(
        scene["files"][file_id]["dataURL"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,")
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "clipboard image undo", |editor| {
        editor
            .elements()
            .all(|element| element["isDeleted"] == true)
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_close_checks_queued_edits_and_discard_clears_the_shared_document() {
    let service = Service::start();
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(1),
        Some("native_close_acceptance"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    wait_for(cx, &editor, "clean saved document", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| !state.dirty)
    });
    cx.update(|window, cx| {
        let weak = editor.downgrade();
        window.on_window_should_close(cx, move |window, cx| {
            weak.update(cx, |editor, cx| editor.request_close(window, cx))
                .unwrap_or(true)
        });
    });
    editor.update(cx, |editor, _| editor.client.send("create_elements", json!({"elements":[{"id":"queued-before-close","type":"rectangle","x":10,"y":10,"width":100,"height":80}]})));
    assert!(
        !cx.simulate_close(),
        "Close must wait for the authoritative dirty-state check"
    );
    wait_for(cx, &editor, "unsaved changes prompt", |editor| {
        matches!(editor.dialog, Some(Dialog::Unsaved(PendingAction::Close)))
    });
    assert_eq!(service.call("get_state", json!({}))["dirty"], true);
    assert_eq!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    click(cx, &editor, "unsaved-discard");
    let start = Instant::now();
    while !cx.cx.windows().is_empty() {
        cx.run_until_parked();
        if !cx.cx.windows().is_empty() {
            draw(cx, &editor);
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "Discard did not close the native window"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    let discarded = service.call("get_state", json!({}));
    assert_eq!(discarded["dirty"], false);
    assert_eq!(discarded["document"]["elements"], json!([]));
    assert!(discarded["recovery"].is_null());
}

#[test]
fn native_text_pointer_targets_and_escape_follow_the_actual_hit_element() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[
            {"id":"a","type":"rectangle","x":300,"y":300,"width":160,"height":100},
            {"id":"b","type":"rectangle","x":600,"y":300,"width":160,"height":100}
        ]}),
    );
    let image_path = service.directory.join("image.png");
    image::RgbaImage::from_pixel(24, 16, image::Rgba([0, 255, 0, 255]))
        .save(&image_path)
        .unwrap();
    service.call(
        "add_image",
        json!({"path":image_path,"x":950,"y":300,"width":96}),
    );
    let scene = service.call("get_scene", json!({}));
    let image_id = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["type"] == "image")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    service.call("select", json!({"ids":["a"]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(3),
        Some("native_text_targets"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected original container", |editor| {
        editor.ids() == ["a"]
    });

    cx.simulate_keystrokes("t");
    wait_for(cx, &editor, "text tool", |editor| editor.tool() == "text");
    cx.simulate_click(point(px(650.), px(550.)), Modifiers::none());
    wait_for(cx, &editor, "free native text editor", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("Free label");
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "Escape commits free text", |editor| {
        editor.dialog.is_none()
            && editor
                .elements()
                .any(|element| element["originalText"] == "Free label")
    });
    let scene = service.call("get_scene", json!({}));
    let free = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["originalText"] == "Free label")
        .unwrap();
    assert!(
        free["containerId"].is_null(),
        "Clicking blank space must not bind to the previous selection"
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one undo removes committed free text",
        |editor| {
            editor.elements().all(|element| {
                element["originalText"] != "Free label" || element["isDeleted"] == true
            })
        },
    );
    assert_eq!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .len(),
        3
    );

    service.call("select", json!({"ids":["a"]}));
    wait_for(cx, &editor, "A selected before B hit", |editor| {
        editor.ids() == ["a"]
    });
    cx.simulate_keystrokes("t");
    wait_for(cx, &editor, "text tool for B", |editor| {
        editor.tool() == "text"
    });
    cx.simulate_click(point(px(680.), px(350.)), Modifiers::none());
    wait_for(cx, &editor, "B native text editor", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("Bound B");
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "Escape commits B label", |editor| {
        editor.dialog.is_none()
            && editor
                .elements()
                .any(|element| element["originalText"] == "Bound B")
    });
    let scene = service.call("get_scene", json!({}));
    let bound = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["originalText"] == "Bound B")
        .unwrap();
    assert_eq!(
        bound["containerId"], "b",
        "The hit container must override the previous selection"
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo removes B label", |editor| {
        editor
            .elements()
            .all(|element| element["originalText"] != "Bound B" || element["isDeleted"] == true)
    });

    cx.simulate_keystrokes("v");
    wait_for(cx, &editor, "selection tool", |editor| {
        editor.tool() == "selection"
    });
    cx.simulate_event(MouseDownEvent {
        position: point(px(650.), px(550.)),
        button: MouseButton::Left,
        modifiers: Modifiers::none(),
        click_count: 2,
        first_mouse: false,
    });
    cx.simulate_mouse_up(
        point(px(650.), px(550.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "double click blank text editor", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("Double click");
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "double click free text committed", |editor| {
        editor.dialog.is_none()
            && editor.elements().any(|element| {
                element["originalText"] == "Double click" && element["containerId"].is_null()
            })
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "double click text undo", |editor| {
        editor.elements().all(|element| {
            element["originalText"] != "Double click" || element["isDeleted"] == true
        })
    });
    cx.simulate_keystrokes("v");
    wait_for(cx, &editor, "selection before image crop", |editor| {
        editor.tool() == "selection"
    });
    cx.simulate_event(MouseDownEvent {
        position: point(px(990.), px(330.)),
        button: MouseButton::Left,
        modifiers: Modifiers::none(),
        click_count: 2,
        first_mouse: false,
    });
    cx.simulate_mouse_up(
        point(px(990.), px(330.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(
        cx,
        &editor,
        "image crop without native text editor",
        |editor| {
            editor.dialog.is_none()
                && editor
                    .snapshot
                    .as_ref()
                    .is_some_and(|state| state.ui["croppingElementId"] == image_id)
        },
    );
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .iter()
            .all(|element| element["type"] != "text")
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_locked_context_menu_and_typed_source_action_preserve_undo() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[{
            "id":"locked","type":"rectangle","x":600,"y":300,"width":160,"height":100,
            "locked":true,"backgroundColor":"#ff0000","fillStyle":"solid"
        }]}),
    );
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(4),
        Some("native_context_form"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "locked element snapshot", |editor| {
        editor.elements().next().is_some()
    });
    let position = cx.read_entity(&editor, |editor, _| {
        let origin = editor.bounds.get().origin;
        point(
            origin.x + px(((680. + editor.scroll.0) * editor.zoom) as f32),
            origin.y + px(((350. + editor.scroll.1) * editor.zoom) as f32),
        )
    });
    cx.simulate_mouse_down(position, MouseButton::Right, Modifiers::none());
    cx.simulate_mouse_up(position, MouseButton::Right, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "source locked element context menu",
        |editor| editor.context_menu.is_some(),
    );
    click(cx, &editor, "context-toggleElementLock");
    wait_for(cx, &editor, "context menu unlock", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == "locked" && element["locked"] == false)
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["locked"],
        false
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.context_menu.is_none()));

    cx.simulate_keystrokes("ctrl-/");
    wait_for(cx, &editor, "command palette", |editor| {
        editor.interface("commandPaletteOpen") && editor.command_input.is_some()
    });
    cx.simulate_input("opacity");
    draw(cx, &editor);
    cx.simulate_keystrokes("enter");
    wait_for(
        cx,
        &editor,
        "source opacity form",
        |editor| matches!(&editor.dialog, Some(Dialog::Action { name, .. }) if name == "changeOpacity"),
    );
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("37");
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "typed source opacity committed", |editor| {
        editor.dialog.is_none()
            && editor
                .elements()
                .any(|element| element["id"] == "locked" && element["opacity"] == 37)
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["opacity"],
        37
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "source opacity undo", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == "locked" && element["opacity"] == 100)
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    service.call("create_elements", json!({"elements":[{"id":"other","type":"rectangle","x":900,"y":300,"width":120,"height":80}]}));
    service.call("select", json!({"ids":["locked"]}));
    wait_for(cx, &editor, "original action target", |e| {
        e.ids() == ["locked"]
    });
    cx.update(|window, cx| editor.update(cx, |e, cx| e.invoke_action("changeOpacity", window, cx)));
    wait_for(
        cx,
        &editor,
        "pinned source form",
        |e| matches!(&e.dialog,Some(Dialog::Action{ids,..}) if ids==&["locked"]),
    );
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("63");
    let other_opacity =
        service.call("get_scene", json!({"ids":["other"]}))["elements"][0]["opacity"].clone();
    service.call("select", json!({"ids":["other"]}));
    service.call("set_style", json!({"style":{"opacity":77}}));
    wait_for(
        cx,
        &editor,
        "agent changed selection during source form",
        |e| e.ids() == ["other"],
    );
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "stale source form rejected", |e| {
        e.dialog.is_none()
            && e.error
                .as_ref()
                .is_some_and(|error| error.contains("selection changed"))
    });
    let scene = service.call("get_scene", json!({}));
    for (id, opacity) in [("locked", 100), ("other", 77)] {
        assert_eq!(
            scene["elements"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["id"] == id)
                .unwrap()["opacity"],
            opacity
        );
    }
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "rejection leaves agent edit as next undo",
        |e| {
            e.elements()
                .any(|v| v["id"] == "locked" && v["opacity"] == 100)
                && e.elements()
                    .any(|v| v["id"] == "other" && v["opacity"] == other_opacity)
        },
    );
    service.call("discard_changes", json!({}));
}

#[test]
fn native_color_hex_and_canvas_eyedropper_commit_one_undoable_draft() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[{
            "id":"color","type":"rectangle","x":600,"y":300,"width":160,"height":100,
            "strokeColor":"#1e1e1e","backgroundColor":"#ff0000","fillStyle":"solid","roughness":0
        }]}),
    );
    service.call("select", json!({"ids":["color"]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(6),
        Some("native_color"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected color element", |editor| {
        editor.ids() == ["color"]
    });
    click(cx, &editor, "edit-property:strokeColor");
    wait_for(cx, &editor, "native color picker", |editor| {
        matches!(editor.dialog, Some(Dialog::Color { .. }))
    });
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("#12ab3480");
    cx.run_until_parked();
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["strokeColor"],
        "#1e1e1e"
    );
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "hex color committed", |editor| {
        editor.dialog.is_none()
            && editor
                .elements()
                .any(|element| element["strokeColor"] == "#12ab3480")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "single color undo", |editor| {
        editor
            .elements()
            .any(|element| element["strokeColor"] == "#1e1e1e")
    });

    click(cx, &editor, "edit-property:strokeColor");
    wait_for(cx, &editor, "color picker reopened", |editor| {
        matches!(editor.dialog, Some(Dialog::Color { .. }))
    });
    click(cx, &editor, "color-eyedropper");
    wait_for(cx, &editor, "canvas eyedropper active", |editor| {
        editor.eyedropper
    });
    let position = cx.read_entity(&editor, |editor, _| {
        let origin = editor.bounds.get().origin;
        point(
            origin.x + px(((680. + editor.scroll.0) * editor.zoom) as f32),
            origin.y + px(((350. + editor.scroll.1) * editor.zoom) as f32),
        )
    });
    cx.simulate_click(position, Modifiers::none());
    let start = Instant::now();
    loop {
        cx.run_until_parked();
        draw(cx, &editor);
        if cx.read_entity(&editor, |editor, cx| matches!(&editor.dialog, Some(Dialog::Color {picker,..}) if picker.read(cx).color() == "#ff0000") && !editor.eyedropper) { break; }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "Canvas sample did not reach the picker"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["strokeColor"],
        "#1e1e1e"
    );
    click(cx, &editor, "dialog-done");
    wait_for(cx, &editor, "sampled color committed", |editor| {
        editor.dialog.is_none()
            && editor
                .elements()
                .any(|element| element["strokeColor"] == "#ff0000")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo removes sampled color", |editor| {
        editor
            .elements()
            .any(|element| element["strokeColor"] == "#1e1e1e")
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_frame_rename_and_color_dialogs_keep_their_targets_during_agent_selection() {
    let service = Service::start();
    service.call("create_elements",json!({"elements":[
            {"id":"frame","type":"frame","name":"Original frame","x":550,"y":220,"width":220,"height":140,"children":[],"strokeColor":"#654321"},
        {"id":"other","type":"rectangle","x":850,"y":300,"width":100,"height":80}
    ]}));
    service.call("select", json!({"ids":["frame"]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(11),
        Some("native_modal_targets"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected frame", |e| e.ids() == ["frame"]);
    cx.simulate_keystrokes("enter");
    wait_for(
        cx,
        &editor,
        "frame name input",
        |e| matches!(&e.dialog,Some(Dialog::Property{key,ids,..})if key=="name"&&ids==&["frame"]),
    );
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("Renamed frame");
    service.call("select", json!({"ids":["other"]}));
    service.call("set_style", json!({"style":{"opacity":63}}));
    wait_for(cx, &editor, "agent selection while renaming", |e| {
        e.ids() == ["other"]
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "original frame renamed", |e| {
        e.dialog.is_none()
            && e.elements()
                .any(|v| v["id"] == "frame" && v["name"] == "Renamed frame")
    });
    let scene = service.call("get_scene", json!({}));
    let other = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == "other")
        .unwrap();
    assert!(other["name"].is_null());
    assert_eq!(other["opacity"], 63);
    assert_eq!(
        service.call("get_selection", json!({}))["ids"],
        json!(["other"])
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "rename undo preserves agent edit", |e| {
        e.elements()
            .any(|v| v["id"] == "frame" && v["name"] == "Original frame")
            && e.elements()
                .any(|v| v["id"] == "other" && v["opacity"] == 63)
    });

    click(cx, &editor, "edit-property:strokeColor");
    wait_for(
        cx,
        &editor,
        "pinned color picker",
        |e| matches!(&e.dialog,Some(Dialog::Color{ids,..})if ids==&["other"]),
    );
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("#123456");
    service.call("select", json!({"ids":["frame"]}));
    wait_for(cx, &editor, "agent selection while picking color", |e| {
        e.ids() == ["frame"]
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "color applied to original rectangle", |e| {
        e.dialog.is_none()
            && e.elements()
                .any(|v| v["id"] == "other" && v["strokeColor"] == "#123456")
    });
    let scene = service.call("get_scene", json!({}));
    assert_eq!(
        scene["elements"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == "frame")
            .unwrap()["strokeColor"],
        "#654321"
    );
    assert_eq!(
        service.call("get_selection", json!({}))["ids"],
        json!(["frame"])
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one color undo preserves previous edits",
        |e| {
            e.elements()
                .any(|v| v["id"] == "other" && v["strokeColor"] != "#123456" && v["opacity"] == 63)
        },
    );
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_pointer_queue_preserves_command_barriers_under_backlog() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":(0..5000).map(|index| json!({
        "id":format!("queue-{index}"),"type":"rectangle","x":(index%100)*140,
        "y":(index/100)*100,"width":100,"height":70
    })).collect::<Vec<_>>()}),
    );
    service.call("select", json!({"ids":["queue-0"]}));
    let (client, events) = service.client();
    let ready = Instant::now();
    loop {
        if let Ok(ipc::Event::State(_)) = events.try_recv() {
            break;
        }
        assert!(
            ready.elapsed() < Duration::from_secs(10),
            "No initial native snapshot"
        );
        std::thread::sleep(Duration::from_millis(1));
    }
    let start = Instant::now();
    client.send(
        "ui.pointer",
        json!({"phase":"down","x":50,"y":35,"button":0}),
    );
    for index in 1..=240 {
        client.send_pointer_move(json!({"phase":"move","x":50+index,"y":35+index,"button":0}));
        if index == 120 {
            client.send_with_context("get_state", json!({}), 98);
        }
    }
    client.send(
        "ui.pointer",
        json!({"phase":"up","x":290,"y":275,"button":0}),
    );
    client.send_with_context("get_state", json!({}), 99);
    let mut moves = 0;
    let mut snapshots = 0;
    let mut intermediate = None;
    let result = loop {
        match events.try_recv() {
            Ok(ipc::Event::Result {
                method,
                value,
                context: Some(99),
            }) if method == "get_state" => break value,
            Ok(ipc::Event::Result {
                method,
                value,
                context: Some(98),
            }) if method == "get_state" => intermediate = Some(value),
            Ok(ipc::Event::Result { method, .. }) if method == "ui.pointer" => moves += 1,
            Ok(ipc::Event::State(_)) => snapshots += 1,
            Ok(ipc::Event::Error(error) | ipc::Event::CommandError { error, .. }) => {
                panic!("Native queue failed: {error}")
            }
            _ => std::thread::sleep(Duration::from_millis(1)),
        }
        assert!(
            start.elapsed() < Duration::from_secs(30),
            "Native pointer queue did not drain"
        );
    };
    eprintln!(
        "native queue: 5000 shapes,240 moves,{} executed pointer requests,{} snapshots,{:?} to get_state barrier",
        moves,
        snapshots,
        start.elapsed()
    );
    let element = result["document"]["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["id"] == "queue-0")
        .unwrap();
    assert_eq!(element["x"], 240);
    assert_eq!(element["y"], 240);
    let intermediate = intermediate.expect("get_state barrier was lost");
    let element = intermediate["document"]["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["id"] == "queue-0")
        .unwrap();
    assert_eq!(element["x"], 120);
    assert_eq!(element["y"], 120);
    service.call("undo", json!({}));
    let scene = service.call("get_scene", json!({}));
    let element = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["id"] == "queue-0")
        .unwrap();
    assert_eq!(element["x"], 0);
    assert_eq!(element["y"], 0);
    drop(events);
    drop(client);
    service.call("discard_changes", json!({}));
}

#[test]
fn mcp_eof_commits_its_draft_and_native_text_editing_can_continue() {
    use std::io::{BufRead, BufReader, Write};

    struct McpProcess(Child);
    impl Drop for McpProcess {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let service = Service::start();
    let created = service.call("add_text", json!({"text":"Before","x":400,"y":300}));
    let id = created["ids"][0].as_str().unwrap();
    let mut mcp = McpProcess(
        Command::new("bun")
            .arg("--tsconfig-override")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tsconfig.json"))
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("agent/cli.ts"))
            .args([
                "--socket",
                service.socket.to_str().unwrap(),
                "--no-start",
                "mcp",
            ])
            .env("XDG_DATA_HOME", service.directory.join("data"))
            .env("XDG_STATE_HOME", service.directory.join("state"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap(),
    );
    let mut input = mcp.0.stdin.take().unwrap();
    let output = mcp.0.stdout.take().unwrap();
    let (sender, responses) = std::sync::mpsc::channel();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(output).lines() {
            if sender.send(line).is_err() {
                break;
            }
        }
    });
    let mut sequence = 0;
    let mut request = |method: &str, params: Value| {
        sequence += 1;
        writeln!(
            input,
            "{}",
            json!({"jsonrpc":"2.0","id":sequence,"method":method,"params":params})
        )
        .unwrap();
        input.flush().unwrap();
        let line = responses
            .recv_timeout(Duration::from_secs(10))
            .unwrap()
            .unwrap();
        let response: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(response["id"], sequence);
        assert!(response["error"].is_null(), "{response}");
        assert_ne!(response["result"]["isError"], true, "{response}");
        response["result"].clone()
    };
    request(
        "initialize",
        json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"native-mcp-eof-test","version":"1"}}),
    );
    let session = request(
        "tools/call",
        json!({"name":"begin_text_edit","arguments":{"id":id}}),
    )["structuredContent"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    request(
        "tools/call",
        json!({"name":"update_text","arguments":{"sessionId":session,"text":"MCP draft"}}),
    );
    assert!(ipc::request(&service.socket, "begin_text_edit", json!({"id":id})).is_err());

    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(0),
        Some("native_mcp_eof"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "MCP-owned draft", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["textSessionId"] == session)
    });
    drop(input);
    let started = Instant::now();
    loop {
        if let Some(status) = mcp.0.try_wait().unwrap() {
            assert!(status.success(), "MCP failed after EOF: {status}");
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "MCP retained its connection after EOF"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    reader.join().unwrap();
    wait_for(cx, &editor, "released MCP text lease", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["textSessionId"].is_null())
            && editor
                .elements()
                .any(|element| element["originalText"] == "MCP draft")
    });
    cx.simulate_event(MouseDownEvent {
        position: point(px(410.), px(310.)),
        button: MouseButton::Left,
        modifiers: Modifiers::none(),
        click_count: 2,
        first_mouse: false,
    });
    cx.simulate_mouse_up(
        point(px(410.), px(310.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "native text edit after MCP EOF", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("Native continuation");
    cx.simulate_keystrokes("ctrl-enter");
    wait_for(cx, &editor, "native continuation", |editor| {
        editor.dialog.is_none()
            && editor
                .elements()
                .any(|element| element["originalText"] == "Native continuation")
    });
    for expected in ["MCP draft", "Before"] {
        cx.simulate_keystrokes("ctrl-z");
        wait_for(cx, &editor, "independent text undo", |editor| {
            editor
                .elements()
                .any(|element| element["id"] == id && element["originalText"] == expected)
        });
    }
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn dropping_native_client_commits_its_text_lease_and_prevents_service_restart() {
    let mut service = Service::start();
    let created = service.call("add_text", json!({"text":"Before","x":10,"y":10}));
    let id = created["ids"][0].as_str().unwrap();
    let (client, events) = service.client();
    let receive_result = |context| {
        let start = Instant::now();
        loop {
            match events.try_recv() {
                Ok(ipc::Event::Result {
                    value,
                    context: actual,
                    ..
                }) if actual == Some(context) => break value,
                Ok(ipc::Event::Error(error) | ipc::Event::CommandError { error, .. }) => {
                    panic!("Native connection failed: {error}")
                }
                _ => std::thread::sleep(Duration::from_millis(1)),
            }
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "Native RPC did not complete"
            );
        }
    };
    client.send_with_context("begin_text_edit", json!({"id":id}), 1);
    let session = receive_result(1)["sessionId"].as_str().unwrap().to_owned();
    client.send_with_context(
        "update_text",
        json!({"sessionId":session,"text":"Latest draft"}),
        2,
    );
    receive_result(2);
    client.send_with_context("sample_color", json!({"x":"invalid","y":0}), 3);
    let start = Instant::now();
    loop {
        match events.try_recv() {
            Ok(ipc::Event::CommandError {
                method,
                context,
                code,
                error,
            }) => {
                assert_eq!(method, "sample_color");
                assert_eq!(context, Some(3));
                assert_eq!(code.as_deref(), Some("INVALID_PARAMS"));
                assert!(!error.is_empty());
                break;
            }
            Ok(ipc::Event::Error(error)) => {
                panic!("An RPC rejection became a connection error: {error}")
            }
            _ => std::thread::sleep(Duration::from_millis(1)),
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "Expected a correlated RPC rejection"
        );
    }
    client.send_with_context(
        "update_text",
        json!({"sessionId":session,"text":"Latest draft after rejection"}),
        4,
    );
    receive_result(4);
    assert_eq!(
        service.call("get_state", json!({}))["ui"]["textSessionId"],
        session
    );
    drop(client);
    assert!(
        events.is_closed(),
        "A retained UI receiver must not keep the native client alive"
    );
    let start = Instant::now();
    loop {
        let state = service.call("get_state", json!({}));
        if state["ui"]["editingTextId"].is_null() {
            break;
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "Disconnected text lease was retained"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["originalText"],
        "Latest draft after rejection"
    );
    service.call("undo", json!({}));
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["originalText"],
        "Before"
    );
    service.child.kill().unwrap();
    service.child.wait().unwrap();
    std::thread::sleep(Duration::from_millis(1300));
    let restarted = ipc::request(&service.socket, "ping", json!({}));
    if let Ok(state) = &restarted {
        assert_eq!(
            state["filePath"],
            service
                .directory
                .join("drawing.excalidraw")
                .to_string_lossy()
                .as_ref()
        );
        // Cleanup is restricted to this test's verified private document daemon.
        std::process::Command::new("kill")
            .arg(state["enginePid"].as_u64().unwrap().to_string())
            .status()
            .unwrap();
    }
    assert!(
        restarted.is_err(),
        "A dropped native client restarted its document service"
    );
}

#[test]
fn native_multipoint_line_and_flowchart_modifier_release_use_source_transactions() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(7),
        Some("native_line_flowchart"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "line test snapshot", |editor| {
        editor.snapshot.is_some()
    });
    click(cx, &editor, "line");
    wait_for(cx, &editor, "line tool", |editor| editor.tool() == "line");
    cx.simulate_click(point(px(500.), px(300.)), Modifiers::none());
    wait_for(cx, &editor, "click-built line", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["multiElementId"].is_string())
    });
    for (x, y) in [(650., 300.), (650., 450.)] {
        cx.simulate_event(MouseMoveEvent {
            position: point(px(x), px(y)),
            pressed_button: None,
            modifiers: Modifiers::none(),
        });
        cx.simulate_click(point(px(x), px(y)), Modifiers::none());
    }
    cx.simulate_event(MouseMoveEvent {
        position: point(px(800.), px(450.)),
        pressed_button: None,
        modifiers: Modifiers::none(),
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "finalized three-point line", |editor| {
        editor.tool() == "selection"
            && editor.elements().any(|element| {
                element["type"] == "line"
                    && element["points"]
                        .as_array()
                        .is_some_and(|points| points.len() == 3)
            })
    });
    let scene = service.call("get_scene", json!({}));
    assert_eq!(
        scene["elements"][0]["points"],
        json!([[0, 0], [150, 0], [150, 150]])
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "single line undo", |editor| {
        editor
            .elements()
            .all(|element| element["isDeleted"] == true)
    });

    service.call("create_elements", json!({"elements":[{"id":"parent","type":"rectangle","x":600,"y":300,"width":160,"height":100}]}));
    wait_for(cx, &editor, "flowchart parent selected", |editor| {
        editor.ids() == ["parent"]
    });
    cx.simulate_keystrokes("ctrl-right");
    wait_for(cx, &editor, "source flowchart preview", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["flowchartActive"] == true && state.layers.len() == 3)
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    cx.simulate_event(gpui::ModifiersChangedEvent::default());
    wait_for(
        cx,
        &editor,
        "modifier release commits flowchart",
        |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["flowchartActive"] == false)
                && editor
                    .elements()
                    .filter(|element| element["isDeleted"] != true)
                    .count()
                    == 3
        },
    );
    let scene = service.call("get_scene", json!({}));
    let elements = scene["elements"].as_array().unwrap();
    let arrow = elements
        .iter()
        .find(|element| element["type"] == "arrow")
        .unwrap();
    assert_eq!(arrow["startBinding"]["elementId"], "parent");
    assert_eq!(arrow["elbowed"], true);
    assert!(
        elements
            .iter()
            .any(|element| element["id"] == arrow["endBinding"]["elementId"])
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "single flowchart undo", |editor| {
        editor
            .elements()
            .filter(|element| element["isDeleted"] != true)
            .count()
            == 1
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["id"],
        "parent"
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_rapid_draw_tool_change_retains_every_freehand_vertex() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(8),
        Some("native_rapid_draw"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "draw test snapshot", |editor| {
        editor.snapshot.is_some()
    });
    click(cx, &editor, "freedraw");
    // Begin immediately, before waiting for an authoritative tool snapshot.
    cx.simulate_mouse_down(
        point(px(600.), px(350.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    let samples = 1419;
    let queued_at = Instant::now();
    for index in 1..=samples {
        cx.simulate_mouse_move(
            point(
                px(600. + index as f32 * 0.25),
                px(350. + (index as f32 / 12.).sin() * 50.),
            ),
            MouseButton::Left,
            Modifiers::none(),
        );
    }
    cx.simulate_mouse_up(
        point(
            px(600. + samples as f32 * 0.25),
            px(350. + (samples as f32 / 12.).sin() * 50.),
        ),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "all freehand vertices", |editor| {
        editor.elements().any(|element| {
            element["type"] == "freedraw"
                && element["points"]
                    .as_array()
                    .is_some_and(|points| points.len() == samples + 2)
        })
    });
    let scene = service.call("get_scene", json!({}));
    let stroke = &scene["elements"][0];
    assert_eq!(stroke["type"], "freedraw");
    assert_eq!(stroke["points"].as_array().unwrap().len(), samples + 2);
    eprintln!(
        "FREE_DRAW_QUEUE samples={samples} elapsed_ms={:.2}",
        queued_at.elapsed().as_secs_f64() * 1000.
    );
    assert_eq!(stroke["simulatePressure"], true);
    assert!(stroke["pressures"].as_array().unwrap().is_empty());
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "single freehand undo", |editor| {
        editor
            .elements()
            .all(|element| element["isDeleted"] == true)
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_file_drop_inserts_pixels_imports_library_and_guards_scene_replacement() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[{
            "id":"guard","type":"rectangle","x":600,"y":300,"width":160,"height":100
        }]}),
    );
    let scene_path = service.directory.join("embedded.png");
    service.call(
        "run_action",
        json!({"name":"changeExportEmbedScene","data":true}),
    );
    service.call("export_file", json!({"format":"png","path":scene_path}));
    let original = service.call("get_scene", json!({}));
    let library_path = service.directory.join("items.excalidrawlib");
    fs::write(&library_path, serde_json::to_vec(&json!({
        "type":"excalidrawlib","version":2,"libraryItems":[{
            "id":"drop-library","name":"Dropped library item","status":"unpublished","created":1,
            "elements":original["elements"]
        }]
    })).unwrap()).unwrap();
    let image_path = service.directory.join("pixels.png");
    image::RgbaImage::from_pixel(16, 12, image::Rgba([0, 255, 0, 255]))
        .save(&image_path)
        .unwrap();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(9),
        Some("native_file_drop"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "drop test snapshot", |editor| {
        editor.elements().any(|element| element["id"] == "guard")
    });
    drop_file(cx, &editor, &image_path, point(px(800.), px(500.)));
    wait_for(cx, &editor, "plain image drop", |editor| {
        editor.elements().any(|element| element["type"] == "image")
    });
    let scene = service.call("get_scene", json!({}));
    let image = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["type"] == "image")
        .unwrap();
    let file = image["fileId"].as_str().unwrap();
    assert!(
        scene["files"][file]["dataURL"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,")
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "single dropped image undo", |editor| {
        editor
            .elements()
            .all(|element| element["type"] != "image" || element["isDeleted"] == true)
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        original["elements"]
    );

    drop_paths(
        cx,
        &editor,
        vec![image_path.clone(), image_path.clone()],
        point(px(800.), px(500.)),
    );
    wait_for(
        cx,
        &editor,
        "multiple dropped images selected together",
        |e| {
            e.ids().len() == 2
                && e.elements()
                    .filter(|element| element["type"] == "image")
                    .count()
                    == 2
        },
    );
    let multiple = service.call("get_scene", json!({}));
    assert_eq!(multiple["files"].as_object().unwrap().len(), 1);
    let images = multiple["elements"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|element| element["type"] == "image")
        .collect::<Vec<_>>();
    assert_ne!(images[0]["x"], images[1]["x"]);
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "multiple dropped images undo together", |e| {
        e.elements().all(|element| element["type"] != "image")
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        original["elements"]
    );
    cx.update(|_, cx| editor.update(cx, |e, cx| e.open("add_image", cx)));
    assert!(cx.did_prompt_for_paths());
    cx.simulate_path_prompt_response(|options| {
        assert!(options.files && options.multiple && !options.directories);
        Some(vec![image_path.clone(), image_path.clone()])
    });
    wait_for(
        cx,
        &editor,
        "multiple picker images selected together",
        |e| {
            e.ids().len() == 2
                && e.elements()
                    .filter(|element| element["type"] == "image")
                    .count()
                    == 2
        },
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "multiple picker images undo together", |e| {
        e.elements().all(|element| element["type"] != "image")
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        original["elements"]
    );

    drop_file(cx, &editor, &library_path, point(px(800.), px(500.)));
    let start = Instant::now();
    loop {
        cx.run_until_parked();
        if service.call("library_get", json!({}))["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == "drop-library")
        {
            break;
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "Dropped library was not imported; catalog {}, UI error {:?}",
            service.call("library_get", json!({})),
            cx.read_entity(&editor, |editor, _| editor.error.clone())
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        original["elements"]
    );
    click(cx, &editor, "library");
    let start = Instant::now();
    loop {
        cx.run_until_parked();
        draw(cx, &editor);
        if cx.debug_bounds("library-preview-drop-library").is_some() {
            break;
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "Imported library preview did not reach the native panel"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    click(cx, &editor, "library");
    drop_file(cx, &editor, &scene_path, point(px(800.), px(500.)));
    wait_for(
        cx,
        &editor,
        "editable image requests unsaved scene guard",
        |editor| matches!(&editor.dialog, Some(Dialog::Unsaved(PendingAction::Open(path))) if path == &scene_path),
    );
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        original["elements"]
    );
    assert_eq!(
        service.call("get_state", json!({}))["filePath"],
        service
            .directory
            .join("drawing.excalidraw")
            .to_string_lossy()
            .as_ref()
    );
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "scene drop cancelled", |editor| {
        editor.dialog.is_none()
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        original["elements"]
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_pinch_after_keyboard_keeps_anchor_and_cancel_restores_viewport_without_history() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(10),
        Some("native_pinch"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "pinch test snapshot", |editor| {
        editor.snapshot.is_some()
    });
    cx.simulate_keystrokes("ctrl-0");
    wait_for(cx, &editor, "keyboard viewport acknowledgement", |editor| {
        editor.pending_viewport.get().is_none()
    });
    let position = point(px(800.), px(500.));
    let anchor = cx.read_entity(&editor, |editor, _| editor.world(position));
    let pinch = |cx: &mut VisualTestContext, delta, phase| {
        cx.simulate_event(gpui::PinchEvent {
            position,
            delta,
            phase,
            modifiers: Modifiers::none(),
        })
    };
    pinch(cx, 0., gpui::TouchPhase::Started);
    pinch(cx, 0.5, gpui::TouchPhase::Moved);
    pinch(cx, 0.25, gpui::TouchPhase::Moved);
    pinch(cx, 0., gpui::TouchPhase::Ended);
    wait_for(
        cx,
        &editor,
        "pinch source viewport acknowledgement",
        |editor| {
            editor.pending_viewport.get().is_none()
                && (editor.zoom - 1.75).abs() < 1e-9
                && editor
                    .snapshot
                    .as_ref()
                    .is_some_and(|state| state.ui["zoom"] == 1.75)
        },
    );
    let (world, baseline) = cx.read_entity(&editor, |editor, _| {
        (editor.world(position), (editor.zoom, editor.scroll))
    });
    assert!((world.0 - anchor.0).abs() < 1e-9 && (world.1 - anchor.1).abs() < 1e-9);
    pinch(cx, 0., gpui::TouchPhase::Started);
    pinch(cx, 0.5, gpui::TouchPhase::Moved);
    pinch(cx, 0., gpui::TouchPhase::Cancelled);
    wait_for(
        cx,
        &editor,
        "cancelled pinch source acknowledgement",
        |editor| {
            editor.pending_viewport.get().is_none()
                && editor.zoom == baseline.0
                && editor.scroll == baseline.1
        },
    );
    let state = service.call("get_state", json!({}));
    assert_eq!(state["ui"]["zoom"], 1.75);
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canUndo"], false);
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_middle_button_pan_ends_when_released_over_controls() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(10),
        Some("native_middle_pan"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "middle pan snapshot", |editor| {
        editor.snapshot.is_some()
    });
    let menu = cx.debug_bounds("menu").unwrap().center();
    cx.simulate_mouse_down(
        point(px(800.), px(500.)),
        MouseButton::Middle,
        Modifiers::none(),
    );
    cx.simulate_mouse_move(menu, MouseButton::Middle, Modifiers::none());
    cx.simulate_mouse_up(menu, MouseButton::Middle, Modifiers::none());
    let released = cx.read_entity(&editor, |editor, _| editor.scroll);
    cx.simulate_mouse_move(point(px(900.), px(600.)), None, Modifiers::none());
    cx.run_until_parked();
    let after = cx.read_entity(&editor, |editor, _| (editor.pan.is_some(), editor.scroll));
    assert_eq!(
        after,
        (false, released),
        "an unpressed move must not keep panning"
    );
}

#[test]
fn native_shift_one_symbol_fits_the_drawing() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[{"id":"far","type":"rectangle","x":5000,"y":4000,"width":100,"height":80}]}),
    );
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(10),
        Some("native_shift_one"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "shift-one snapshot", |editor| {
        editor.snapshot.is_some()
    });
    let before = service.call("get_state", json!({}))["ui"]["scrollX"].clone();
    // Linux delivers Shift+1 on a US layout as "!" with Shift consumed.
    cx.simulate_keystrokes("!");
    wait_for(cx, &editor, "zoom to fit", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["scrollX"] != before)
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_library_search_multi_insert_drag_and_remove_keep_content_history_separate() {
    let service = Service::start();
    service.call("create_elements",json!({"elements":[
        {"id":"red","type":"rectangle","x":600,"y":300,"width":100,"height":80,"backgroundColor":"#ff0000"},
        {"id":"blue","type":"ellipse","x":800,"y":300,"width":120,"height":80,"backgroundColor":"#0000ff"}
    ]}));
    let red = service.call("library_add", json!({"ids":["red"],"name":"Red rectangle"}));
    let blue = service.call("library_add", json!({"ids":["blue"],"name":"Blue ellipse"}));
    let red_id = red["id"].as_str().unwrap().to_owned();
    let blue_id = blue["id"].as_str().unwrap().to_owned();
    let red_selector: &'static str =
        Box::leak(format!("library-preview-{red_id}").into_boxed_str());
    let blue_selector: &'static str =
        Box::leak(format!("library-preview-{blue_id}").into_boxed_str());
    service.call("save", json!({}));
    let baseline = service.call("get_scene", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(12),
        Some("native_library"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "library snapshot", |e| e.snapshot.is_some());
    click(cx, &editor, "library");
    let wait_previews = |cx: &mut VisualTestContext| {
        let start = Instant::now();
        loop {
            cx.run_until_parked();
            draw(cx, &editor);
            if cx.debug_bounds(red_selector).is_some() && cx.debug_bounds(blue_selector).is_some() {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "Library previews missing: red {red_id} {:?}, blue {blue_id} {:?}, panel {}, error {:?}, items {:?}",
                cx.debug_bounds(red_selector),
                cx.debug_bounds(blue_selector),
                cx.read_entity(&editor, |e, _| e.library),
                cx.read_entity(&editor, |e, _| e.error.clone()),
                service.call("library_get", json!({}))["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|i| (&i["id"], &i["name"]))
                    .collect::<Vec<_>>()
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    wait_previews(cx);
    click(cx, &editor, "library-search");
    cx.simulate_input("Blue");
    cx.run_until_parked();
    draw(cx, &editor);
    assert!(cx.debug_bounds(blue_selector).is_some());
    assert!(cx.debug_bounds(red_selector).is_none());
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_keystrokes("backspace");
    wait_previews(cx);
    for selector in [red_selector, blue_selector] {
        let position = cx.debug_bounds(selector).unwrap().center();
        cx.simulate_click(position, Modifiers::none());
        draw(cx, &editor);
    }
    click(cx, &editor, "library-insert-selected");
    wait_for(cx, &editor, "two library items inserted", |e| {
        e.elements().count() == 4
    });
    assert_eq!(
        service.call("get_selection", json!({}))["ids"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "multi-insert removed in one undo", |e| {
        e.elements().count() == 2
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&baseline)
    );

    draw(cx, &editor);
    let from = cx.debug_bounds(red_selector).unwrap().center();
    let to = point(px(850.), px(650.));
    cx.simulate_mouse_down(from, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(
        from + point(px(16.), px(4.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    draw(cx, &editor);
    cx.simulate_mouse_move(to, MouseButton::Left, Modifiers::none());
    draw(cx, &editor);
    cx.simulate_mouse_up(to, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "selected library items dropped on canvas",
        |e| e.elements().count() == 4,
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "drop removed in one undo", |e| {
        e.elements().count() == 2
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&baseline)
    );
    click(cx, &editor, "library-remove-selected");
    wait_for(
        cx,
        &editor,
        "library removal confirmation",
        |e| matches!(&e.dialog,Some(Dialog::DeleteLibrary(ids))if ids.len()==2),
    );
    click(cx, &editor, "dialog-done");
    let start = Instant::now();
    loop {
        cx.run_until_parked();
        if service.call("library_get", json!({}))["items"]
            .as_array()
            .unwrap()
            .is_empty()
        {
            break;
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "Library removal did not persist"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&baseline)
    );
    assert_eq!(service.call("get_state", json!({}))["dirty"], false);
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}

#[test]
fn native_rotated_text_keeps_source_glyphs_and_inverse_pointer_caret_through_one_undo() {
    rotated_text_scenario(false);
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_rotated_text_gpu_pixels_match_editing_layer_order() {
    rotated_text_scenario(true);
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_negative_line_gpu_selection_stays_around_the_actual_ink() {
    let service = Service::start();
    service.call("create_elements",json!({"elements":[{"id":"up","type":"line","x":800,"y":400,"points":[[0,0],[0,-150]],"roughness":0}]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(19),
        Some("native_negative_line_gpu"),
        platform.text_system(),
        Box::new(gpui_platform::current_headless_renderer),
        assets::Assets,
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "negative-point line selection", |e| {
        e.ids() == ["up"]
    });
    let capture = cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Headless GPU readback failed")
    });
    let scale = cx.update(|window, _| window.scale_factor());
    let blue_pixels = |top: f32, bottom: f32| {
        let xs = ((790. * scale) as u32)..((810. * scale) as u32);
        let ys = ((top * scale) as u32)..((bottom * scale) as u32);
        xs.flat_map(|x| ys.clone().map(move |y| (x, y)))
            .filter(|&(x, y)| {
                let [r, g, b, _] = capture.get_pixel(x, y).0;
                b > 150 && u16::from(b) > u16::from(r) + 30 && u16::from(b) > u16::from(g) + 30
            })
            .count()
    };
    assert!(
        blue_pixels(240., 410.) > 100,
        "selection must surround the visible upward line"
    );
    assert_eq!(
        blue_pixels(425., 570.),
        0,
        "selection must not extend below its origin"
    );
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        fs::create_dir_all(&directory).unwrap();
        capture
            .save(directory.join("negative-line-selection-gpu.png"))
            .unwrap();
    }
}

#[test]
fn native_alt_list_duplicate_hands_off_body_selection_and_source_undo_steps() {
    let service = Service::start();
    service.call("create_elements",json!({"elements":[{"id":"first","type":"text","text":"1. First","x":620,"y":320,"fontSize":24,"fontFamily":2}]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(14),
        Some("native_alt_list"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected list item", |e| e.ids() == ["first"]);
    let start = cx.read_entity(&editor, |e, _| {
        let element = e.elements().find(|v| v["id"] == "first").unwrap();
        e.bounds.get().origin
            + point(
                px(((element["x"].as_f64().unwrap()
                    + element["width"].as_f64().unwrap() / 2.
                    + e.scroll.0)
                    * e.zoom) as f32),
                px(((element["y"].as_f64().unwrap()
                    + element["height"].as_f64().unwrap() / 2.
                    + e.scroll.1)
                    * e.zoom) as f32),
            )
    });
    let end = start + point(px(120.), px(80.));
    let alt = Modifiers {
        alt: true,
        ..Modifiers::none()
    };
    cx.simulate_mouse_down(start, MouseButton::Left, alt);
    cx.simulate_mouse_move(end, MouseButton::Left, alt);
    cx.simulate_mouse_up(end, MouseButton::Left, alt);
    wait_for(cx, &editor, "duplicate list body editor", |e| {
        matches!(&e.dialog,Some(Dialog::Text{id,..})if id!="first")
            && e.elements()
                .any(|v| v["id"] != "first" && v["originalText"] == "2. First")
    });
    cx.simulate_input("Second");
    wait_for(cx, &editor, "only duplicate body replaced", |e| {
        e.elements()
            .any(|v| v["id"] != "first" && v["originalText"] == "2. Second")
    });
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "list edit committed", |e| e.dialog.is_none());
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "content undo retains advanced marker", |e| {
        e.elements()
            .any(|v| v["id"] != "first" && v["originalText"] == "2. First")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "source marker has its own undo", |e| {
        e.elements().count() == 2 && e.elements().all(|v| v["originalText"] == "1. First")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "duplicate undo retains original", |e| {
        e.elements().count() == 1
            && e.elements().next().unwrap()["id"] == "first"
            && e.elements().next().unwrap()["originalText"] == "1. First"
    });
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_save_drains_pointer_up_text_handoff_without_losing_down_caret() {
    let service = Service::start();
    service.call("create_elements",json!({"elements":[
        {"id":"first","type":"text","text":"1. First","x":620,"y":320,"fontSize":24,"fontFamily":2},
        {"id":"caret","type":"text","text":"ABCD","x":850,"y":580,"fontSize":30,"fontFamily":2}
    ]}));
    service.call("select", json!({"ids":["first"]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(14),
        Some("native_pointer_up_save"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected list item", |e| e.ids() == ["first"]);
    let start = cx.read_entity(&editor, |e, _| {
        let element = e.elements().find(|v| v["id"] == "first").unwrap();
        e.bounds.get().origin
            + point(
                px(((element["x"].as_f64().unwrap()
                    + element["width"].as_f64().unwrap() / 2.
                    + e.scroll.0)
                    * e.zoom) as f32),
                px(((element["y"].as_f64().unwrap()
                    + element["height"].as_f64().unwrap() / 2.
                    + e.scroll.1)
                    * e.zoom) as f32),
            )
    });
    let end = start + point(px(120.), px(80.));
    let alt = Modifiers {
        alt: true,
        ..Modifiers::none()
    };
    // Keep replies queued until Save has been requested after the physical UP.
    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            e.down(
                &MouseDownEvent {
                    position: start,
                    button: MouseButton::Left,
                    modifiers: alt,
                    click_count: 1,
                    first_mouse: false,
                },
                window,
                cx,
            );
            e.movement(
                &MouseMoveEvent {
                    position: end,
                    pressed_button: Some(MouseButton::Left),
                    modifiers: alt,
                },
                window,
                cx,
            );
            e.up(
                &MouseUpEvent {
                    position: end,
                    button: MouseButton::Left,
                    modifiers: alt,
                    click_count: 1,
                },
                window,
                cx,
            );
            assert!(e.pending_text && e.pending_text_up);
            e.invoke_action("saveToActiveFile", window, cx);
            e.stats = Value::Null;
            e.client.send("get_stats", json!({}));
        })
    });
    wait_for(cx, &editor, "Save commits the source UP handoff", |e| {
        e.dialog.is_none()
            && !e.pending_text
            && !e.pending_text_up
            && e.pending_text_edit.is_none()
            && e.stats["elements"] == 3
            && e.snapshot
                .as_ref()
                .is_some_and(|s| !s.dirty && s.ui["textSessionId"].is_null())
    });
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
    let saved: Value =
        serde_json::from_slice(&fs::read(service.directory.join("drawing.excalidraw")).unwrap())
            .unwrap();
    assert!(
        saved["elements"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["originalText"] == "2. First")
    );

    click(cx, &editor, "text");
    wait_for(cx, &editor, "Text tool after Save", |e| e.tool() == "text");
    let caret = cx.read_entity(&editor, |e, _| {
        let element = e.elements().find(|v| v["id"] == "caret").unwrap();
        e.bounds.get().origin
            + point(
                px(((element["x"].as_f64().unwrap() + 0.5 + e.scroll.0) * e.zoom) as f32),
                px(((element["y"].as_f64().unwrap()
                    + element["height"].as_f64().unwrap() / 2.
                    + e.scroll.1)
                    * e.zoom) as f32),
            )
    });
    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            e.down(
                &MouseDownEvent {
                    position: caret,
                    button: MouseButton::Left,
                    modifiers: Modifiers::none(),
                    click_count: 1,
                    first_mouse: false,
                },
                window,
                cx,
            );
            e.up(
                &MouseUpEvent {
                    position: caret,
                    button: MouseButton::Left,
                    modifiers: Modifiers::none(),
                    click_count: 1,
                },
                window,
                cx,
            );
            assert!(e.pending_text && e.pending_text_up);
        })
    });
    wait_for(
        cx,
        &editor,
        "DOWN caret survives its UP acknowledgement",
        |e| {
            matches!(&e.dialog,Some(Dialog::Text{id,..})if id=="caret")
                && !e.pending_text
                && !e.pending_text_up
        },
    );
    cx.simulate_input("Z");
    wait_for(cx, &editor, "typing starts at the source DOWN caret", |e| {
        e.elements()
            .any(|v| v["id"] == "caret" && v["originalText"] == "ZABCD")
    });
    cx.simulate_keystrokes("ctrl-s");
    wait_for(
        cx,
        &editor,
        "Save closes the live editor without a late reopen",
        |e| {
            e.dialog.is_none()
                && e.pending_text_edit.is_none()
                && !e.pending_text
                && e.snapshot
                    .as_ref()
                    .is_some_and(|s| !s.dirty && s.ui["textSessionId"].is_null())
        },
    );
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));

    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            e.down(
                &MouseDownEvent {
                    position: start,
                    button: MouseButton::Left,
                    modifiers: alt,
                    click_count: 1,
                    first_mouse: false,
                },
                window,
                cx,
            );
            e.movement(
                &MouseMoveEvent {
                    position: end + point(px(0.), px(120.)),
                    pressed_button: Some(MouseButton::Left),
                    modifiers: alt,
                },
                window,
                cx,
            );
            e.up(
                &MouseUpEvent {
                    position: end + point(px(0.), px(120.)),
                    button: MouseButton::Left,
                    modifiers: alt,
                    click_count: 1,
                },
                window,
                cx,
            );
            e.request_pending(
                PendingAction::Open(service.directory.join("other.excalidraw")),
                cx,
            );
            e.stats = Value::Null;
            e.client.send("get_stats", json!({}));
        });
    });
    wait_for(
        cx,
        &editor,
        "Open retains the unsaved guard after a pending text handoff",
        |e| {
            matches!(e.dialog, Some(Dialog::Unsaved(PendingAction::Open(_))))
                && e.stats["elements"] == 4
                && !e.pending_text
                && e.pending_text_edit.is_none()
        },
    );
    assert!(service.call("get_state", json!({}))["ui"]["textSessionId"].is_null());
    click(cx, &editor, "unsaved-cancel");
    assert!(cx.read_entity(&editor, |e, _| e.dialog.is_none()
        && e.pending_check.is_none()
        && e.after_save.is_none()
        && e.error.is_none()));
}

#[test]
fn native_view_mode_blocks_human_edits_and_keeps_copy_navigation_save_and_agent_edits() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"figure","type":"rectangle","x":600,"y":300,"width":160,"height":100,"backgroundColor":"#ff0000","label":{"text":"Read only"}}]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(14),
        Some("native_view_mode"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(
        cx,
        &editor,
        "selected figure and source action metadata",
        |e| {
            e.ids() == ["figure"]
                && e.actions
                    .iter()
                    .any(|a| a["name"] == "viewMode" && a["viewMode"] == true)
        },
    );
    cx.simulate_keystrokes("alt-r");
    wait_for(cx, &editor, "source view mode shortcut", |e| {
        e.interface("viewMode")
    });
    assert!(cx.read_entity(&editor, |e, _| e.ids().is_empty()));
    service.call("select", json!({"ids":["figure"]}));
    wait_for(cx, &editor, "agent selection for view-mode Copy", |e| {
        e.ids() == ["figure"]
    });
    let before = service.call("get_scene", json!({}));
    cx.update(|_, cx| {
        cx.write_to_clipboard(ClipboardItem::new_string("This must not be pasted".into()))
    });
    for key in [
        "ctrl-v",
        "ctrl-x",
        "ctrl-d",
        "ctrl-g",
        "ctrl-shift-g",
        "ctrl-z",
        "ctrl-y",
        "ctrl-shift-z",
        "ctrl-a",
        "delete",
        "backspace",
        "enter",
        "r",
        "t",
        "9",
    ] {
        cx.simulate_keystrokes(key);
    }
    click(cx, &editor, "rectangle");
    click(cx, &editor, "undo");
    click(cx, &editor, "redo");
    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            e.invoke_action("duplicateSelection", window, cx);
            e.invoke_action("changeOpacity", window, cx);
            e.paste_clipboard(false, cx);
            e.stats = Value::Null;
            e.client.send("get_stats", json!({}));
        })
    });
    wait_for(cx, &editor, "blocked edit commands drained", |e| {
        e.stats["elements"] == 2
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&before)
    );
    assert!(cx.read_entity(&editor, |e, _| e.dialog.is_none()
        && e.tool() == "selection"
        && e.ids() == ["figure"]));
    assert!(cx.read_entity(&editor, |e, cx| {
        e.filtered_actions(cx)
            .iter()
            .all(|a| a["name"] != "duplicateSelection" && a["name"] != "changeOpacity")
    }));
    cx.update(|window, cx| editor.update(cx, |e, cx| e.tool_select("laser", window, cx)));
    wait_for(cx, &editor, "laser remains available in view mode", |e| {
        e.tool() == "laser"
    });
    cx.update(|window, cx| editor.update(cx, |e, cx| e.tool_select("hand", window, cx)));
    wait_for(cx, &editor, "hand remains available in view mode", |e| {
        e.tool() == "hand"
    });
    service.call("select", json!({"ids":["figure"]}));
    wait_for(cx, &editor, "selection restored after viewing tools", |e| {
        e.ids() == ["figure"]
    });

    cx.simulate_keystrokes("ctrl-c");
    cx.update(|_, cx| {
        editor.update(cx, |e, _| {
            e.stats = Value::Null;
            e.client.send("get_stats", json!({}));
        })
    });
    wait_for(cx, &editor, "copy completed in view mode", |e| {
        e.stats["elements"] == 2
    });
    let copied = cx.update(|_, cx| cx.read_from_clipboard().and_then(|item| item.text()));
    assert!(copied.is_some_and(|text|text.contains("excalidraw/clipboard") && text.contains("Read only")));
    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            e.invoke_action("copyAsSvg", window, cx);
            e.stats = Value::Null;
            e.client.send("get_stats", json!({}));
        })
    });
    wait_for(
        cx,
        &editor,
        "SVG export remains available in view mode",
        |e| e.stats["elements"] == 2,
    );
    let exported = cx.update(|_, cx| cx.read_from_clipboard().and_then(|item| item.text()));
    assert!(exported.is_some_and(|text| text.contains("<svg")));
    let old_zoom = cx.read_entity(&editor, |e, _| e.zoom);
    cx.simulate_keystrokes("ctrl-+");
    wait_for(cx, &editor, "zoom remains available in view mode", |e| {
        e.zoom > old_zoom
    });

    service.call(
        "update_elements",
        json!({"updates":[{"id":"figure","fields":{"x":800}}]}),
    );
    wait_for(cx, &editor, "agent edit remains writable", |e| {
        e.elements().any(|v| v["id"] == "figure" && v["x"] == 800)
    });
    cx.simulate_keystrokes("ctrl-s");
    wait_for(cx, &editor, "Save remains available in view mode", |e| {
        e.snapshot.as_ref().is_some_and(|s| !s.dirty)
    });
    let saved: Value =
        serde_json::from_slice(&fs::read(service.directory.join("drawing.excalidraw")).unwrap())
            .unwrap();
    assert!(
        saved["elements"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["id"] == "figure" && v["x"] == 800)
    );
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
    cx.simulate_keystrokes("alt-r");
    wait_for(cx, &editor, "view mode can be exited", |e| {
        !e.interface("viewMode")
    });
    cx.simulate_keystrokes("ctrl-d");
    wait_for(
        cx,
        &editor,
        "editing resumes after leaving view mode",
        |e| e.elements().count() == 4,
    );
    service.call("discard_changes", json!({}));
}

#[test]
fn native_view_mode_dismisses_existing_edit_dialogs_and_late_color_requests() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"figure","type":"rectangle","x":600,"y":300,"width":160,"height":100}]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(15),
        Some("native_view_dialogs"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "source actions", |e| !e.actions.is_empty());
    let before = element_content(&service.call("get_scene", json!({})));
    for control in ["property", "action", "color"] {
        service.call("set_interface", json!({"viewMode":false}));
        service.call("select", json!({"ids":["figure"]}));
        wait_for(cx, &editor, "editing resumed", |e| {
            !e.interface("viewMode") && e.ids() == ["figure"]
        });
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| match control {
                "action" => e.invoke_action("changeOpacity", window, cx),
                "color" => e.edit_property("strokeColor", window, cx),
                _ => e.edit_property("x", window, cx),
            })
        });
        wait_for(cx, &editor, "edit dialog opened", |e| e.dialog.is_some());
        service.call("set_interface", json!({"viewMode":true}));
        wait_for(cx, &editor, "view mode closes pending edits", |e| {
            e.interface("viewMode")
                && e.dialog.is_none()
                && e.pending_color.is_none()
                && !e.eyedropper
        });
        cx.simulate_keystrokes("ctrl-enter");
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| {
                e.edit_property("strokeColor", window, cx);
                e.style("opacity", json!(5));
                e.stats = Value::Null;
                e.client.send("get_stats", json!({}));
            })
        });
        wait_for(cx, &editor, "stale edit commands drained", |e| {
            e.stats["elements"] == 1
        });
        assert_eq!(
            element_content(&service.call("get_scene", json!({}))),
            before
        );
        assert_eq!(service.call("get_state", json!({}))["dirty"], false);
        assert!(cx.read_entity(&editor, |e, _| e.dialog.is_none()
            && e.pending_color.is_none()
            && e.error.is_none()));
    }
}

fn rotated_text_scenario(gpu: bool) {
    let service = Service::start();
    service.call("create_elements",json!({"elements":[{"id":"rotated","type":"text","text":"ABCD","x":650,"y":320,"fontSize":30,"fontFamily":2,"angle":std::f64::consts::FRAC_PI_2}]}));
    let before = service.call("get_scene", json!({}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(13);
    let mut app = if gpu {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("native_rotated_text_gpu"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("native_rotated_text"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected rotated text", |e| {
        e.ids() == ["rotated"]
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "rotated native text session", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
            && e.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["editingTextGeometry"].is_object())
    });
    draw(cx, &editor);
    let geometry = cx.read_entity(&editor, |e, cx| match &e.dialog {
        Some(Dialog::Text { input, .. }) => input.read(cx).canvas_text.unwrap(),
        _ => panic!("Missing text session"),
    });
    assert!((geometry.angle - std::f32::consts::FRAC_PI_2).abs() < 1e-6);
    let center = geometry.bounds.center();
    // The left edge of this 90-degree text becomes its top edge on the canvas.
    let leading_position = point(
        center.x,
        center.y - geometry.bounds.size.width / 2. + px(0.5),
    );
    cx.simulate_click(leading_position, Modifiers::none());
    cx.simulate_input("Z");
    wait_for(cx, &editor, "typing at rotated leading caret", |e| {
        e.elements()
            .any(|v| v["id"] == "rotated" && v["originalText"] == "ZABCD")
    });
    assert!(cx.read_entity(&editor, |e, _| {
        e.editing_text_layer
            .as_ref()
            .is_some_and(|layer| layer.layer.id == "rotated")
    }));
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "rotated text committed", |e| {
        e.dialog.is_none()
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "rotated text one undo", |e| {
        e.elements()
            .any(|v| v["id"] == "rotated" && v["originalText"] == "ABCD")
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&before)
    );
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "Enter selects the existing text", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("X");
    wait_for(cx, &editor, "typing replaces initial selection", |e| {
        e.elements()
            .any(|v| v["id"] == "rotated" && v["originalText"] == "X")
    });
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "replacement committed", |e| e.dialog.is_none());
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "replacement one undo", |e| {
        e.elements()
            .any(|v| v["id"] == "rotated" && v["originalText"] == "ABCD")
    });
    service.call("create_elements",json!({"elements":[{"id":"under","type":"rectangle","x":580,"y":250,"width":250,"height":200,"backgroundColor":"#ffffff","fillStyle":"solid"}]}));
    service.call("run_action", json!({"name":"sendToBack"}));
    service.call(
        "update_elements",
        json!({"updates":[{"id":"rotated","fields":{"angle":std::f64::consts::FRAC_PI_4}}]}),
    );
    service.call("select", json!({"ids":["rotated"]}));
    wait_for(cx, &editor, "rotated text above another shape", |e| {
        e.ids() == ["rotated"] && e.elements().any(|v| v["id"] == "under")
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "45 degree text editor", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    let (input, geometry) = cx.read_entity(&editor, |e, cx| match &e.dialog {
        Some(Dialog::Text { input, .. }) => (input.clone(), input.read(cx).canvas_text.unwrap()),
        _ => panic!("Missing text session"),
    });
    let corner_submits = Rc::new(Cell::new(0));
    let submits = corner_submits.clone();
    cx.update(|_, cx| {
        cx.subscribe(&input, move |_, _: &text_input::TextInputEvent, _| {
            submits.set(submits.get() + 1);
        })
        .detach();
    });
    let corner = geometry.hit_bounds().origin + point(px(1.), px(1.));
    cx.simulate_click(corner, Modifiers::none());
    cx.run_until_parked();
    assert_eq!(
        corner_submits.get(),
        0,
        "An empty rotated corner must leave text completion to the canvas pointer handler"
    );
    wait_for(
        cx,
        &editor,
        "empty rotated corner clicks through to underlying shape",
        |e| e.dialog.is_none() && e.ids() == ["under"],
    );

    cx.simulate_keystrokes("t");
    wait_for(cx, &editor, "Text tool active", |e| e.tool() == "text");
    let center = geometry.bounds.center();
    let leading = -geometry.bounds.size.width / 2. + px(0.5);
    let leading = center
        + point(
            leading * std::f32::consts::FRAC_1_SQRT_2,
            leading * std::f32::consts::FRAC_1_SQRT_2,
        );
    cx.simulate_click(leading, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "Text tool positions the initial caret",
        |e| matches!(&e.dialog,Some(Dialog::Text{id,..})if id=="rotated"),
    );
    cx.simulate_input("Z");
    wait_for(
        cx,
        &editor,
        "Text tool preserves text after the initial point",
        |e| {
            e.elements()
                .any(|v| v["id"] == "rotated" && v["originalText"] == "ZABCD")
        },
    );
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "point edit committed", |e| e.dialog.is_none());
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "point edit one undo", |e| {
        e.elements()
            .any(|v| v["id"] == "rotated" && v["originalText"] == "ABCD")
    });
    if gpu {
        service.call("create_elements",json!({"elements":[{"id":"cover","type":"rectangle","x":600,"y":260,"width":230,"height":240,"backgroundColor":"#cfe2ff","fillStyle":"solid","roughness":0}]}));
        service.call("select", json!({"ids":["rotated"]}));
        wait_for(cx, &editor, "opaque cover above rotated text", |e| {
            e.ids() == ["rotated"] && e.elements().any(|v| v["id"] == "cover")
        });
        draw(cx, &editor);
        let before = cx.update(|window, _| {
            window
                .render_to_image()
                .expect("Headless GPU readback failed")
        });
        cx.simulate_keystrokes("enter");
        wait_for(cx, &editor, "rotated editing glyphs above the cover", |e| {
            matches!(e.dialog, Some(Dialog::Text { .. })) && e.editing_text_layer.is_some()
        });
        draw(cx, &editor);
        let after = cx.update(|window, _| {
            window
                .render_to_image()
                .expect("Headless GPU readback failed")
        });
        let scale = cx.update(|window, _| window.scale_factor());
        assert_eq!(
            before.dimensions(),
            ((1440. * scale) as u32, (900. * scale) as u32)
        );
        let bounds = geometry.hit_bounds();
        let dark_pixels = |image: &image::RgbaImage| {
            let left = (f32::from(bounds.left()) * scale).floor().max(0.) as u32;
            let right = ((f32::from(bounds.right()) * scale).ceil() as u32).min(image.width());
            let top = (f32::from(bounds.top()) * scale).floor().max(0.) as u32;
            let bottom = ((f32::from(bounds.bottom()) * scale).ceil() as u32).min(image.height());
            (left..right)
                .flat_map(|x| (top..bottom).map(move |y| (x, y)))
                .filter(|&(x, y)| {
                    image.get_pixel(x, y).0[..3]
                        .iter()
                        .all(|channel| *channel < 80)
                })
                .count()
        };
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            let directory = PathBuf::from(directory);
            fs::create_dir_all(&directory).unwrap();
            before
                .save(directory.join("rotated-covered-gpu.png"))
                .unwrap();
            after
                .save(directory.join("rotated-editing-gpu.png"))
                .unwrap();
        }
        assert!(
            dark_pixels(&after) > dark_pixels(&before) + 100,
            "Edited glyphs must paint over the later opaque shape: {} before, {} after; bounds {bounds:?}; scale {scale}",
            dark_pixels(&before),
            dark_pixels(&after)
        );
        cx.simulate_keystrokes("escape");
        wait_for(cx, &editor, "GPU text session closed", |e| {
            e.dialog.is_none()
        });
    }
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
    service.call("discard_changes", json!({}));
}

#[test]
fn native_interrupted_text_recovery_keeps_a_separate_copy_across_restart() {
    let service = Service::start();
    let id = service.call("add_text", json!({"text":"Before","x":500,"y":300}))["ids"][0]
        .as_str()
        .unwrap()
        .to_owned();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(500),
        Some("text_recovery_takeover"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected text", |e| e.ids() == [id.as_str()]);
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "active text input", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("Acknowledged text");
    wait_for(cx, &editor, "acknowledged text", |e| {
        e.elements()
            .any(|v| v["originalText"] == "Acknowledged text")
    });
    let (input, session) = cx.read_entity(&editor, |e, _| match &e.dialog {
        Some(Dialog::Text {
            input, session_id, ..
        }) => (input.clone(), session_id.clone()),
        _ => panic!("No draft"),
    });
    service.call(
        "finish_text_edit",
        json!({"sessionId":session,"takeover":true}),
    );
    service.call("update_elements",json!({"updates":[{"id":id,"fields":{"text":"Agent changed the original","originalText":"Agent changed the original"}}]}));
    cx.update(|window, cx| {
        input.update(cx, |input, cx| {
            input.set_content("Unacknowledged local text", window, cx)
        })
    });
    wait_for(cx, &editor, "recovered draft dialog", |e| {
        matches!(&e.dialog, Some(Dialog::RecoveredText { .. }))
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["originalText"],
        "Agent changed the original"
    );
    let drafts = text_drafts::TextDrafts::at(service.directory.join("text-drafts"));
    assert_eq!(
        drafts
            .list(&service.directory.join("drawing.excalidraw"))
            .unwrap()[0]
            .text,
        "Unacknowledged local text"
    );
    let recovery_input = cx.read_entity(&editor, |e, _| match &e.dialog {
        Some(Dialog::RecoveredText { input, .. }) => input.clone(),
        _ => unreachable!(),
    });
    cx.update(|window, cx| {
        recovery_input.update(cx, |input, cx| {
            input.set_content("Edited recovered draft", window, cx)
        })
    });
    click(cx, &editor, "text-recovery-later");
    assert!(cx.read_entity(&editor, |e, _| e.dialog.is_none()));
    assert_eq!(
        drafts
            .list(&service.directory.join("drawing.excalidraw"))
            .unwrap()[0]
            .text,
        "Edited recovered draft"
    );
    // Recreate the controller exactly as a newly opened native window would.
    cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            e.text_recovery =
                text_recovery::RecoveryState::at(service.directory.join("text-drafts"));
            let snapshot = e.snapshot.clone().unwrap();
            e.sync_text_recovery(&snapshot);
            cx.notify();
        })
    });
    wait_for(cx, &editor, "reloaded private draft", |e| {
        matches!(e.dialog, Some(Dialog::RecoveredText { .. }))
    });
    click(cx, &editor, "text-recovery-keep");
    wait_for(cx, &editor, "explicit recovered copy", |e| {
        e.dialog.is_none()
            && e.elements()
                .any(|v| v["originalText"] == "Edited recovered draft")
    });
    let scene = service.call("get_scene", json!({}));
    assert_eq!(scene["elements"].as_array().unwrap().len(), 2);
    assert_eq!(
        scene["elements"][0]["originalText"],
        "Agent changed the original"
    );
    let copy = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["originalText"] == "Edited recovered draft")
        .unwrap();
    assert!(copy["containerId"].is_null());
    assert!(copy["frameId"].is_null());
    assert_eq!(copy["groupIds"], json!([]));
    wait_for(cx, &editor, "cleared recovery journal", |_| {
        drafts
            .list(&service.directory.join("drawing.excalidraw"))
            .unwrap()
            .is_empty()
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one recovered-copy undo", |e| {
        e.elements().count() == 1
            && e.elements().next().unwrap()["originalText"] == "Agent changed the original"
    });
    service.call("discard_changes", json!({}));
}

#[test]
fn native_text_after_engine_crash_is_recoverable_without_replaying_it() {
    let mut service = Service::start();
    let id = service.call("add_text", json!({"text":"Before","x":500,"y":300}))["ids"][0]
        .as_str()
        .unwrap()
        .to_owned();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(501),
        Some("text_recovery_crash"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected text", |e| e.ids() == [id.as_str()]);
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "active text input", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("Acknowledged text");
    wait_for(cx, &editor, "acknowledged text", |e| {
        e.elements()
            .any(|v| v["originalText"] == "Acknowledged text")
    });
    let old_pid = service.child.id();
    let input = cx.read_entity(&editor, |e, _| match &e.dialog {
        Some(Dialog::Text { input, .. }) => input.clone(),
        _ => panic!("No draft"),
    });
    service.child.kill().unwrap();
    service.child.wait().unwrap();
    cx.update(|window, cx| {
        input.update(cx, |input, cx| {
            input.set_content("Unacknowledged text after crash", window, cx)
        })
    });
    wait_for(cx, &editor, "new engine with preserved local draft", |e| {
        e.snapshot.as_ref().is_some_and(|s| s.engine_pid != old_pid)
            && matches!(e.dialog, Some(Dialog::RecoveredText { .. }))
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["originalText"],
        "Acknowledged text"
    );
    let drafts = text_drafts::TextDrafts::at(service.directory.join("text-drafts"));
    assert_eq!(
        drafts
            .list(&service.directory.join("drawing.excalidraw"))
            .unwrap()[0]
            .text,
        "Unacknowledged text after crash"
    );
    click(cx, &editor, "text-recovery-discard");
    wait_for(cx, &editor, "explicit discard", |e| e.dialog.is_none());
    assert!(
        drafts
            .list(&service.directory.join("drawing.excalidraw"))
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn native_long_dialog_and_offscreen_link_keep_controls_inside_a_tiled_window() {
    let service = Service::start();
    service.call("create_elements",json!({"elements":[{"id":"linked","type":"rectangle","x":500,"y":1200,"width":120,"height":80,"link":"https://example.com"}]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(502),
        Some("tiled_dialogs"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(956.), px(1050.)));
    wait_for(cx, &editor, "linked selection", |e| e.ids() == ["linked"]);
    let link = cx.debug_bounds("follow-link").unwrap();
    assert!(
        link.top() >= px(80.) && link.bottom() <= px(1050.),
        "{link:?}"
    );
    let content = (0..60)
        .map(|i| format!("Node{i} --> Node{}", i + 1))
        .collect::<Vec<_>>()
        .join("\n");
    cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            let input = cx.new(|cx| TextInput::new(&content, cx));
            e.dialog = Some(Dialog::Mermaid { input });
            cx.notify();
        })
    });
    draw(cx, &editor);
    for height in [1050., 500.] {
        cx.simulate_resize(size(px(956.), px(height)));
        draw(cx, &editor);
        let modal = cx.debug_bounds("dialog").unwrap();
        let body = cx.debug_bounds("dialog-content").unwrap();
        let done = cx.debug_bounds("dialog-done").unwrap();
        assert!(
            modal.top() >= px(0.) && modal.bottom() <= px(height),
            "modal {modal:?}"
        );
        assert!(
            done.top() >= px(0.) && done.bottom() <= px(height),
            "done {done:?}"
        );
        assert!(
            body.size.height > px(100.) && body.bottom() <= done.top(),
            "body {body:?}, done {done:?}"
        );
    }
    click(cx, &editor, "dialog-cancel");
    wait_for(cx, &editor, "long dialog cancelled", |e| e.dialog.is_none());
    assert_eq!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    service.call("discard_changes", json!({}));
}

#[test]
fn native_tiled_tool_overflow_keeps_advanced_tools_and_dismissal_reachable() {
    tiled_tool_scenario(false);
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_tiled_tool_overflow_gpu_capture() {
    tiled_tool_scenario(true);
}

fn tiled_tool_scenario(gpu: bool) {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(503);
    let mut app = if gpu {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("tiled_tools_gpu"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("tiled_tools"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(956.), px(1050.)));
    wait_for(cx, &editor, "tool manifest", |e| e.snapshot.is_some());
    if gpu && let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        fs::create_dir_all(directory).unwrap();
    }
    for width in [956., 640., 480.] {
        cx.simulate_resize(size(px(width), px(1050.)));
        draw(cx, &editor);
        let strip = cx.debug_bounds("tool-strip").unwrap();
        assert!(
            strip.left() >= px(240.) && strip.right() <= px(width - 150.),
            "{strip:?}"
        );
        click(cx, &editor, "more-tools");
        assert!(cx.read_entity(&editor, |e, _| e.more_tools));
        draw(cx, &editor);
        let menu = cx.debug_bounds("more-tools-menu").unwrap();
        assert!(
            menu.left() >= px(0.) && menu.right() <= px(width),
            "{menu:?}"
        );
        assert!(
            menu.top() >= px(0.) && menu.bottom() <= px(1050.),
            "{menu:?}"
        );
        if gpu && let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            let image = cx.update(|window, _| {
                window
                    .render_to_image()
                    .expect("Headless GPU readback failed")
            });
            image
                .save(PathBuf::from(directory).join(format!("tools-{width}-gpu.png")))
                .unwrap();
        }
        click(cx, &editor, "more-tool-magicframe");
        wait_for(cx, &editor, "advanced tool selected", |e| {
            e.tool() == "magicframe" && !e.more_tools
        });
        click(cx, &editor, "more-tools");
        click(cx, &editor, "more-tools");
        assert!(cx.read_entity(&editor, |e, _| !e.more_tools));
        click(cx, &editor, "more-tools");
        cx.simulate_keystrokes("escape");
        assert!(cx.read_entity(&editor, |e, _| !e.more_tools && e.tool() == "magicframe"));
        click(cx, &editor, "more-tools");
        cx.simulate_click(point(px(width - 20.), px(700.)), Modifiers::none());
        assert!(cx.read_entity(&editor, |e, _| !e.more_tools));
    }
    if gpu {
        service.call("discard_changes", json!({}));
        service.call("run_action", json!({"name":"toggleTheme"}));
        cx.simulate_resize(size(px(956.), px(1050.)));
        wait_for(cx, &editor, "dark tool menu", |e| {
            e.snapshot.as_ref().is_some_and(|s| s.ui["theme"] == "dark")
        });
        click(cx, &editor, "more-tools");
        draw(cx, &editor);
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            cx.update(|window, _| {
                window
                    .render_to_image()
                    .expect("Headless GPU readback failed")
            })
            .save(PathBuf::from(directory).join("tools-956-dark-gpu.png"))
            .unwrap();
        }
    }
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}
#[test]
fn native_failed_text_journal_blocks_close_and_drawing_switch() {
    let service = Service::start();
    let id = service.call("add_text", json!({"text":"Saved original","x":500,"y":300}))["ids"][0]
        .as_str()
        .unwrap()
        .to_owned();
    service.call("save", json!({}));
    let blocked = service.directory.join("journal-is-a-file");
    fs::write(&blocked, b"Existing unrelated file").unwrap();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(700),
        Some("failed_text_journal"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(956.), px(600.)));
    wait_for(cx, &editor, "saved selected text", |e| {
        e.ids() == [id.as_str()]
    });
    cx.update(|_, cx| {
        editor.update(cx, |e, _| {
            e.text_recovery = text_recovery::RecoveryState::at(blocked.clone())
        })
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "active text", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    let (input, session) = cx.read_entity(&editor, |e, _| match &e.dialog {
        Some(Dialog::Text {
            input, session_id, ..
        }) => (input.clone(), session_id.clone()),
        _ => panic!("No active input"),
    });
    service.call(
        "finish_text_edit",
        json!({"sessionId":session,"takeover":true}),
    );
    cx.update(|window, cx| {
        input.update(cx, |input, cx| {
            input.set_content("RAM ONLY NEW HUMAN TEXT", window, cx)
        })
    });
    wait_for(cx, &editor, "RAM recovered text", |e| {
        matches!(e.dialog, Some(Dialog::RecoveredText { .. }))
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"][0]["originalText"],
        "Saved original"
    );
    assert_eq!(fs::read(&blocked).unwrap(), b"Existing unrelated file");
    click(cx, &editor, "text-recovery-later");
    let close_blocked = cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            assert!(!e.text_recovery_can_close());
            assert!(!e.request_close(window, cx));
            e.pending_check.is_none() && e.after_save.is_none() && !e.resume_after_save
        })
    });
    assert!(
        close_blocked,
        "Closing scheduled a continuation despite RAM-only recovery"
    );
    let open_blocked = cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            e.request_pending(
                PendingAction::Open(service.directory.join("other.excalidraw")),
                cx,
            );
            e.pending_check.is_none() && e.after_save.is_none() && !e.resume_after_save
        })
    });
    assert!(
        open_blocked,
        "Opening another drawing bypassed the RAM-only draft guard"
    );
    click(cx, &editor, "text-recovery-open");
    let input = cx.read_entity(&editor, |e, _| match &e.dialog {
        Some(Dialog::RecoveredText { input, .. }) => input.clone(),
        _ => panic!("Missing RAM-only recovery"),
    });
    cx.update(|window, cx| {
        input.update(cx, |input, cx| {
            input.set_content("Edited while Save As completed", window, cx)
        });
        editor.update(cx, |e, cx| {
            e.after_save = Some(PendingAction::Open(
                service.directory.join("other.excalidraw"),
            ));
            e.resume_after_save = true;
            cx.notify();
        });
    });
    draw(cx, &editor);
    assert!(cx.read_entity(&editor, |e, _| e.after_save.is_none()
        && !e.resume_after_save
        && e.pending_check.is_none()));
    click(cx, &editor, "text-recovery-open");
    assert_eq!(
        cx.read_entity(&editor, |e, cx| match &e.dialog {
            Some(Dialog::RecoveredText { input, .. }) => input.read(cx).content.to_string(),
            _ => panic!("Lost the edited recovery during a file transition"),
        }),
        "Edited while Save As completed"
    );
    assert_eq!(fs::read(&blocked).unwrap(), b"Existing unrelated file");
    click(cx, &editor, "text-recovery-discard");
    wait_for(cx, &editor, "RAM-only draft discarded", |e| {
        e.dialog.is_none()
    });
    assert!(cx.update(|_, cx| editor.update(cx, |e, _| e.text_recovery_can_close())));
    assert_eq!(fs::read(&blocked).unwrap(), b"Existing unrelated file");
}

#[test]
fn native_temporary_lasso_retains_queued_corners_and_never_duplicates_the_pressed_shape() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[
            {"id":"pressed","type":"rectangle","x":500,"y":300,"width":50,"height":50},
            {"id":"enclosed","type":"rectangle","x":650,"y":300,"width":20,"height":20}
        ]}),
    );
    service.call("select", json!({"ids":[]}));
    let before = service.call("get_scene", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(504),
        Some("temporary_lasso"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "unselected shapes", |e| {
        e.snapshot.is_some() && e.ids().is_empty()
    });
    let alt = Modifiers {
        alt: true,
        ..Modifiers::none()
    };
    cx.simulate_mouse_down(
        point(px(450.), px(250.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.simulate_mouse_move(
        point(px(480.), px(250.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "box mode permits coalescing", |e| {
        e.latest_moves
    });
    cx.simulate_mouse_move(point(px(480.), px(260.)), MouseButton::Left, alt);
    wait_for(cx, &editor, "box becomes temporary lasso", |e| {
        e.tool() == "lasso"
    });
    let mut previous = (450., 250.);
    for target in [(750., 250.), (750., 450.), (450., 450.), (450., 250.)] {
        for step in 1..=32 {
            let ratio = step as f32 / 32.;
            cx.simulate_mouse_move(
                point(
                    px(previous.0 + (target.0 - previous.0) * ratio),
                    px(previous.1 + (target.1 - previous.1) * ratio),
                ),
                MouseButton::Left,
                alt,
            );
        }
        previous = target;
    }
    cx.simulate_mouse_up(point(px(450.), px(250.)), MouseButton::Left, alt);
    wait_for(
        cx,
        &editor,
        "queued lasso corners enclose both shapes",
        |e| e.tool() == "selection" && e.ids().len() == 2,
    );
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&before)
    );
    let modifiers = Modifiers {
        control: true,
        alt: true,
        ..Modifiers::none()
    };
    let start = point(px(520.), px(320.));
    cx.simulate_mouse_down(start, MouseButton::Left, modifiers);
    for (x, y) in [
        (620., 250.),
        (730., 250.),
        (730., 380.),
        (620., 380.),
        (520., 320.),
    ] {
        cx.simulate_mouse_move(point(px(x), px(y)), MouseButton::Left, modifiers);
    }
    cx.simulate_mouse_up(start, MouseButton::Left, modifiers);
    wait_for(
        cx,
        &editor,
        "Ctrl Alt uses lasso over an existing shape",
        |e| e.tool() == "selection" && e.ids() == ["enclosed"],
    );
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        element_content(&before)
    );
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
    service.call("discard_changes", json!({}));
}
