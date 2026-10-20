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

fn drop_file(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    path: &Path,
    position: Point<Pixels>,
) {
    let mut paths = gpui::ExternalPaths::default();
    paths.0.push(path.to_owned());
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
                .iter()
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
            .iter()
            .any(|v| v["id"] == "frame" && v["name"] == "Original frame")
            && e.elements()
                .iter()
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
                .iter()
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
                .iter()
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
                error,
            }) => {
                assert_eq!(method, "sample_color");
                assert_eq!(context, Some(3));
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
            && editor.elements().iter().any(|element| {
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
            .iter()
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
                    .iter()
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
            .iter()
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
    for index in 1..=40 {
        cx.simulate_mouse_move(
            point(
                px(600. + index as f32 * 3.),
                px(if index % 2 == 0 { 370. } else { 330. }),
            ),
            MouseButton::Left,
            Modifiers::none(),
        );
    }
    cx.simulate_mouse_up(
        point(px(720.), px(370.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "all freehand vertices", |editor| {
        editor.elements().iter().any(|element| {
            element["type"] == "freedraw"
                && element["points"]
                    .as_array()
                    .is_some_and(|points| points.len() >= 41)
        })
    });
    let scene = service.call("get_scene", json!({}));
    let stroke = &scene["elements"][0];
    assert_eq!(stroke["type"], "freedraw");
    assert!(stroke["points"].as_array().unwrap().len() >= 41);
    assert_eq!(
        stroke["points"].as_array().unwrap().len(),
        stroke["pressures"].as_array().unwrap().len()
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "single freehand undo", |editor| {
        editor
            .elements()
            .iter()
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "drop test snapshot", |editor| {
        editor
            .elements()
            .iter()
            .any(|element| element["id"] == "guard")
    });
    drop_file(cx, &editor, &image_path, point(px(800.), px(500.)));
    wait_for(cx, &editor, "plain image drop", |editor| {
        editor
            .elements()
            .iter()
            .any(|element| element["type"] == "image")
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
            .iter()
            .all(|element| element["type"] != "image" || element["isDeleted"] == true)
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
        e.elements().len() == 4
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
        e.elements().len() == 2
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        baseline["elements"]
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
        |e| e.elements().len() == 4,
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "drop removed in one undo", |e| {
        e.elements().len() == 2
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        baseline["elements"]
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
        service.call("get_scene", json!({}))["elements"],
        baseline["elements"]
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
    let (client, events) = ipc::Client::start(service.socket.clone());
    let (editor, cx) = app.add_window_view(|window, cx| Editor::new(client, events, window, cx));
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
            .iter()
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
            .iter()
            .any(|v| v["id"] == "rotated" && v["originalText"] == "ABCD")
    });
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        before["elements"]
    );
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "Enter selects the existing text", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    cx.simulate_input("X");
    wait_for(cx, &editor, "typing replaces initial selection", |e| {
        e.elements()
            .iter()
            .any(|v| v["id"] == "rotated" && v["originalText"] == "X")
    });
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "replacement committed", |e| e.dialog.is_none());
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "replacement one undo", |e| {
        e.elements()
            .iter()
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
        e.ids() == ["rotated"] && e.elements().iter().any(|v| v["id"] == "under")
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "45 degree text editor", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    let geometry = cx.read_entity(&editor, |e, cx| match &e.dialog {
        Some(Dialog::Text { input, .. }) => input.read(cx).canvas_text.unwrap(),
        _ => panic!("Missing text session"),
    });
    let corner = geometry.hit_bounds().origin + point(px(1.), px(1.));
    cx.simulate_click(corner, Modifiers::none());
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
                .iter()
                .any(|v| v["id"] == "rotated" && v["originalText"] == "ZABCD")
        },
    );
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "point edit committed", |e| e.dialog.is_none());
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "point edit one undo", |e| {
        e.elements()
            .iter()
            .any(|v| v["id"] == "rotated" && v["originalText"] == "ABCD")
    });
    if gpu {
        service.call("create_elements",json!({"elements":[{"id":"cover","type":"rectangle","x":600,"y":260,"width":230,"height":240,"backgroundColor":"#cfe2ff","fillStyle":"solid","roughness":0}]}));
        service.call("select", json!({"ids":["rotated"]}));
        wait_for(cx, &editor, "opaque cover above rotated text", |e| {
            e.ids() == ["rotated"] && e.elements().iter().any(|v| v["id"] == "cover")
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
