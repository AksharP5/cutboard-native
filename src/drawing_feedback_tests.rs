use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, Modifiers, TestAppContext, TestDispatcher};

fn capture(cx: &mut gpui::VisualTestContext, name: &str) -> image::RgbaImage {
    let image = cx.update(|window, _| window.render_to_image().expect("GPU readback failed"));
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        image.save(directory.join(format!("{name}.png"))).unwrap();
    }
    image
}

#[test]
fn native_source_sketch_stays_transient_through_pan_and_human_history_then_captures_once() {
    autoshape(false);
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_source_sketch_gpu_preview_and_final_pixels_follow_source_opacity() {
    autoshape(true);
}

fn autoshape(gpu: bool) {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"ordinary","type":"rectangle","x":1000,"y":600,"width":80,"height":60}]}));
    service.call(
        "update_elements",
        json!({"updates":[{"id":"ordinary","fields":{"x":1100}}]}),
    );
    service.call("undo", json!({}));
    service.call("select", json!({"ids":[]}));
    service.call(
        "set_style",
        json!({"style":{"backgroundColor":"#ff0000","fillStyle":"solid","roughness":0}}),
    );
    service.call("save", json!({}));
    let before = service.call("get_state", json!({}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(84);
    let mut app = if gpu {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("native_source_sketch_gpu"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("native_source_sketch"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "saved scene", |e| {
        e.snapshot.as_ref().is_some_and(|s| !s.dirty && s.can_redo)
    });
    cx.simulate_keystrokes("shift-x");
    wait_for(cx, &editor, "source autoshape tool", |e| {
        e.tool() == "autoshape"
    });
    let points = [
        (500., 250.),
        (550., 250.),
        (600., 250.),
        (650., 250.),
        (700., 250.),
        (700., 300.),
        (700., 350.),
        (700., 400.),
        (650., 400.),
        (600., 400.),
        (550., 400.),
        (500., 400.),
        (500., 350.),
        (500., 300.),
        (500., 250.),
    ];
    let point_at = |(x, y)| point(px(x), px(y));
    cx.simulate_mouse_down(point_at(points[0]), MouseButton::Left, Modifiers::none());
    for point in points.iter().skip(1) {
        cx.simulate_mouse_move(point_at(*point), MouseButton::Left, Modifiers::none());
    }
    wait_for(cx, &editor, "transient recognized preview", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|s| s.ui["drawShapeActive"] == true)
            && e.layers.len() == 3
    });
    let pending = service.call("get_state", json!({}));
    assert_eq!(
        pending["document"]["elements"],
        before["document"]["elements"]
    );
    assert_eq!(pending["document"]["files"], before["document"]["files"]);
    assert!(pending["document"]["appState"]["newElement"].is_null());
    assert_eq!(pending["dirty"], false);
    for key in ["ctrl-z", "ctrl-shift-z", "ctrl-y"] {
        cx.simulate_keystrokes(key);
    }
    // A result on the same connection drains the actual native history requests.
    cx.update(|_, cx| editor.update(cx, |e, _| e.client.send("get_stats", json!({}))));
    wait_for(cx, &editor, "human history did not finalize sketch", |e| {
        !e.stats.is_null()
            && e.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["drawShapeActive"] == true && s.can_redo)
            && e.elements().count() == 1
    });
    if gpu {
        draw(cx, &editor);
        let image = capture(cx, "autoshape-source-preview");
        let scale = cx.update(|window, _| window.scale_factor());
        let [r, g, b, a] = image
            .get_pixel((600. * scale) as u32, (325. * scale) as u32)
            .0;
        assert!(
            r > 240 && (74..=79).contains(&g) && b == g && a == 255,
            "source pending fill must be translucent red: {r},{g},{b},{a}"
        );
    }
    cx.simulate_mouse_down(
        point_at((900., 600.)),
        MouseButton::Middle,
        Modifiers::none(),
    );
    cx.simulate_mouse_move(
        point_at((950., 625.)),
        MouseButton::Middle,
        Modifiers::none(),
    );
    cx.simulate_mouse_up(
        point_at((950., 625.)),
        MouseButton::Middle,
        Modifiers::none(),
    );
    wait_for(cx, &editor, "panned source overlay", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|s| s.ui["scrollX"] == 50 && s.ui["scrollY"] == 25)
            && e.layers.iter().any(|layer| {
                layer.layer.id != "ordinary" && layer.layer.x == -50. && layer.layer.y == -25.
            })
    });
    cx.simulate_mouse_up(point_at((550., 275.)), MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "one recognized rectangle", |e| {
        e.elements().count() == 2
            && e.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["drawShapeActive"] != true)
    });
    let scene = service.call("get_scene", json!({}));
    let recognized = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] != "ordinary" && e["isDeleted"] == false)
        .unwrap();
    for (key, value) in [("x", 500.), ("y", 250.), ("width", 200.), ("height", 150.)] {
        assert_eq!(recognized[key].as_f64(), Some(value));
    }
    assert_eq!(recognized["type"], "rectangle");
    if gpu {
        draw(cx, &editor);
        let image = capture(cx, "autoshape-source-final");
        let scale = cx.update(|window, _| window.scale_factor());
        assert_eq!(
            image
                .get_pixel((650. * scale) as u32, (350. * scale) as u32)
                .0,
            [255, 0, 0, 255]
        );
    }
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one sketch undo restores saved scene", |e| {
        e.elements().count() == 1 && e.snapshot.as_ref().is_some_and(|s| !s.dirty)
    });
    assert_eq!(cx.read_entity(&editor, |e, _| e.error.clone()), None);
}

#[test]
fn native_cursor_hint_follows_pointer_over_chrome_dismisses_and_does_not_block_drawing() {
    cursor_hint(false);
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_cursor_hint_gpu_uses_source_icon_and_dark_island_in_both_themes() {
    cursor_hint(true);
}

fn cursor_hint(gpu: bool) {
    let service = Service::start();
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(85);
    let mut app = if gpu {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("native_cursor_hint_gpu"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("native_cursor_hint"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "saved scene", |e| e.snapshot.is_some());
    if gpu {
        cx.update(|_, cx| cx.set_reduce_motion(true));
        capture(cx, "cursor-hint-empty");
    }
    cx.simulate_mouse_move(
        point(px(600.), px(300.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.simulate_keystrokes("a");
    wait_for(cx, &editor, "source cursor hint", |e| {
        e.cursor_hint.active()
    });
    assert_eq!(
        cx.debug_bounds("cursor-hint").unwrap(),
        Bounds::new(point(px(616.), px(316.)), size(px(28.), px(28.)))
    );
    if gpu {
        for theme in ["light", "dark"] {
            service.call("set_viewport", json!({"theme":theme}));
            wait_for(cx, &editor, "hint theme", |e| {
                e.snapshot.as_ref().is_some_and(|s| s.ui["theme"] == theme)
            });
            // Digit shortcuts create a fresh source hint independently of the letter cooldown.
            let previous_nonce = cx.read_entity(&editor, |e, _| {
                e.snapshot.as_ref().unwrap().ui["cursorHint"]["nonce"].clone()
            });
            cx.simulate_keystrokes("5");
            wait_for(cx, &editor, "fresh hint pixels", |e| {
                e.cursor_hint.active()
                    && e.snapshot
                        .as_ref()
                        .is_some_and(|s| s.ui["cursorHint"]["nonce"] != previous_nonce)
            });
            let image = capture(cx, &format!("cursor-hint-{theme}"));
            let scale = cx.update(|window, _| window.scale_factor());
            let bounds = cx.debug_bounds("cursor-hint").unwrap();
            let mut background = 0;
            let mut icon = 0;
            for x in (f32::from(bounds.left()) * scale) as u32
                ..(f32::from(bounds.right()) * scale) as u32
            {
                for y in (f32::from(bounds.top()) * scale) as u32
                    ..(f32::from(bounds.bottom()) * scale) as u32
                {
                    match image.get_pixel(x, y).0 {
                        [35, 35, 41, 255] => background += 1,
                        [227, 227, 232, 255] => icon += 1,
                        _ => {}
                    }
                }
            }
            assert!(
                background > 400,
                "source dark island absent in {theme}: {background}"
            );
            assert!(icon > 5, "source icon absent in {theme}: {icon}");
        }
    }
    let menu = cx.debug_bounds("menu").unwrap().center();
    cx.simulate_mouse_move(menu, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "hint follows over occluding chrome", |e| {
        e.snapshot.as_ref().is_some_and(|s| {
            s.ui["cursorHint"]["position"]["left"].as_f64() == Some(f64::from(menu.x) + 16.)
        })
    });
    cx.simulate_click(menu, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "chrome click dismisses hint and opens menu",
        |e| e.menu && !e.cursor_hint.active(),
    );
    assert!(cx.debug_bounds("cursor-hint").is_none());
    cx.simulate_keystrokes("escape");
    cx.simulate_mouse_move(
        point(px(600.), px(300.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.simulate_keystrokes("5");
    wait_for(cx, &editor, "digit bypasses hint cooldown", |e| {
        e.cursor_hint.active()
    });
    let start = cx.debug_bounds("cursor-hint").unwrap().center();
    let end = start + point(px(100.), px(60.));
    cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
    assert!(!cx.read_entity(&editor, |e, _| e.cursor_hint.active()));
    cx.simulate_mouse_move(end, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(end, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "drawing passes through source hint", |e| {
        e.elements().count() == 1 && !e.cursor_hint.active()
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "drawing alone consumed one undo", |e| {
        e.snapshot.as_ref().is_some_and(|s| !s.dirty && !s.can_undo)
    });
    cx.simulate_keystrokes("5");
    wait_for(cx, &editor, "new finite hint", |e| e.cursor_hint.active());
    wait_for(cx, &editor, "source hint expires", |e| {
        !e.cursor_hint.active()
    });
    let state = service.call("get_state", json!({}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canUndo"], false);
    assert_eq!(state["canRedo"], true);
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}
