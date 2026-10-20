use super::*;
use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};
use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

struct Service {
    child: Child,
    directory: PathBuf,
    socket: PathBuf,
}

struct QuitOnDrop(TestAppContext);

impl Drop for QuitOnDrop {
    fn drop(&mut self) {
        self.0.quit();
    }
}

impl Service {
    fn start() -> Self {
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

    fn call(&self, method: &str, params: Value) -> Value {
        ipc::request(&self.socket, method, params).unwrap()
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.directory);
    }
}

fn draw(cx: &mut VisualTestContext, _: &Entity<Editor>) {
    cx.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
    });
}

fn wait_for(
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

fn click(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
    draw(cx, editor);
    let bounds = cx
        .debug_bounds(selector)
        .unwrap_or_else(|| panic!("Native control {selector} was not rendered"));
    cx.simulate_click(bounds.center(), Modifiers::none());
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
            && editor.elements().iter().any(|element| {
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
                .iter()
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
            .iter()
            .filter(|element| element["isDeleted"] != true)
            .count()
            == 4
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "shared clipboard undo", |editor| {
        editor
            .elements()
            .iter()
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
            .iter()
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
        editor.elements().iter().any(|element| {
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
            .iter()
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
            .iter()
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
            .iter()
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
                .iter()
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
            editor.elements().iter().all(|element| {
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
                .iter()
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
            .iter()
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
            && editor.elements().iter().any(|element| {
                element["originalText"] == "Double click" && element["containerId"].is_null()
            })
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "double click text undo", |editor| {
        editor.elements().iter().all(|element| {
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "locked element snapshot", |editor| {
        !editor.elements().is_empty()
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
            .iter()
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
                .iter()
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
            .iter()
            .any(|element| element["id"] == "locked" && element["opacity"] == 100)
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
                .iter()
                .any(|element| element["strokeColor"] == "#12ab3480")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "single color undo", |editor| {
        editor
            .elements()
            .iter()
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
                .iter()
                .any(|element| element["strokeColor"] == "#ff0000")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo removes sampled color", |editor| {
        editor
            .elements()
            .iter()
            .any(|element| element["strokeColor"] == "#1e1e1e")
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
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
    let (client, events) = ipc::Client::start(service.socket.clone());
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
            Ok(ipc::Event::Error(error)) => panic!("Native queue failed: {error}"),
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
fn dropping_native_client_commits_its_text_lease_and_prevents_service_restart() {
    let mut service = Service::start();
    let created = service.call("add_text", json!({"text":"Before","x":10,"y":10}));
    let id = created["ids"][0].as_str().unwrap();
    let (client, events) = ipc::Client::start(service.socket.clone());
    let receive_result = |context| {
        let start = Instant::now();
        loop {
            match events.try_recv() {
                Ok(ipc::Event::Result {
                    value,
                    context: actual,
                    ..
                }) if actual == Some(context) => break value,
                Ok(ipc::Event::Error(error)) => panic!("Native connection failed: {error}"),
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
        "Latest draft"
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
