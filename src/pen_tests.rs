use super::*;
use crate::native_tests::{QuitOnDrop, Service, draw, wait_for};
use gpui::{
    AppContext, Modifiers, TestAppContext, TestDispatcher, TouchEvent, TouchId, TouchPhase,
    TouchSource, VisualTestContext,
};
use std::time::{Duration, Instant};

fn pen(
    cx: &mut VisualTestContext,
    id: u64,
    phase: TouchPhase,
    position: Point<Pixels>,
    pressure: f32,
) {
    cx.simulate_event(TouchEvent {
        id: TouchId(id),
        source: TouchSource::Pen,
        phase,
        position,
        force: Some(pressure),
        timestamp: Some(Duration::from_millis(id * 100)),
        ..Default::default()
    });
}

#[test]
fn native_pen_pressure_samples_keep_capture_and_one_undo() {
    let service = Service::start();
    service.call("set_tool", json!({"tool":"freedraw"}));
    service.call(
        "run_action",
        json!({"name":"changeFreedrawMode","data":"variable"}),
    );
    service.call(
        "set_viewport",
        json!({"zoom":2,"scrollX":30,"scrollY":-40,"gridSize":20}),
    );
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(812);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("pen_pressure"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("pen_pressure"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "pressure canvas", |editor| {
        editor.tool() == "freedraw" && editor.zoom == 2.
    });
    cx.update(|window, _| window.activate_window());
    cx.run_until_parked();
    draw(cx, &editor);

    // A pen tap on toolbar chrome must remain an ordinary button tap.
    let rectangle = cx.debug_bounds("rectangle").unwrap().center();
    pen(cx, 10, TouchPhase::Started, rectangle, 0.25);
    assert!(!cx.read_entity(&editor, |editor, _| editor.contacts.active()));
    pen(cx, 10, TouchPhase::Ended, rectangle, 0.);
    wait_for(cx, &editor, "pen toolbar tap", |editor| {
        editor.tool() == "rectangle"
    });
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let pencil = cx.debug_bounds("freedraw").unwrap().center();
    cx.simulate_click(pencil, Modifiers::none());

    let queued_at = Instant::now();
    pen(cx, 11, TouchPhase::Started, point(px(600.), px(350.)), 0.25);
    assert!(cx.read_entity(&editor, |editor, _| editor.contacts.active()));
    pen(cx, 11, TouchPhase::Moved, point(px(600.), px(350.)), 1.);
    pen(cx, 11, TouchPhase::Moved, point(px(620.), px(370.)), 0.75);
    cx.simulate_event(gpui::KeyDownEvent {
        keystroke: gpui::Keystroke::parse("space").unwrap(),
        is_held: false,
        prefer_character_input: false,
    });
    assert!(!cx.read_entity(&editor, |editor, _| editor.space));
    cx.simulate_keystrokes("escape");
    // Compatibility mouse events must not move or finish the pen stroke.
    cx.simulate_mouse_move(
        point(px(900.), px(700.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.simulate_mouse_up(
        point(px(900.), px(700.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.contacts.active()));
    cx.update(|window, cx| editor.update(cx, |editor, cx| editor.toggle_assets(window, cx)));
    draw(cx, &editor);
    for index in 0..128 {
        pen(
            cx,
            11,
            TouchPhase::Moved,
            point(
                px(640. + index as f32 * 5.),
                px(390. + (index % 8) as f32 * 4.),
            ),
            if index % 2 == 0 { 0.25 } else { 0.75 },
        );
    }
    pen(cx, 11, TouchPhase::Ended, point(px(1300.), px(450.)), 0.);
    wait_for(cx, &editor, "complete sampled pressure stroke", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| state.can_undo)
            && editor.elements().any(|element| {
                element["type"] == "freedraw"
                    && element["points"]
                        .as_array()
                        .is_some_and(|points| points.len() == 131)
            })
    });
    let drawing = service.call("get_scene", json!({}));
    let stroke = &drawing["elements"][0];
    assert_eq!(drawing["elements"].as_array().unwrap().len(), 1);
    assert_eq!(
        (stroke["x"].as_f64(), stroke["y"].as_f64()),
        (Some(270.), Some(215.))
    );
    assert_eq!(stroke["points"][0], json!([0, 0]));
    assert_eq!(stroke["points"][1], json!([10, 10]));
    assert_eq!(stroke["points"][130], json!([350, 50]));
    assert_eq!(stroke["simulatePressure"], false);
    assert_eq!(stroke["strokeOptions"]["streamline"], 0.2);
    assert_eq!(stroke["pressures"].as_array().unwrap().len(), 131);
    assert_eq!(stroke["pressures"][0], 0.25);
    assert_eq!(stroke["pressures"][1], 0.75);
    assert_eq!(stroke["pressures"][129], 0.75);
    assert_eq!(stroke["pressures"][130], 0.);
    eprintln!(
        "PEN_QUEUE samples=130 elapsed_ms={:.2}",
        queued_at.elapsed().as_secs_f64() * 1000.
    );
    cx.update(|_, cx| {
        editor.update(cx, |editor, cx| {
            editor.assets.open = false;
            cx.notify();
        })
    });
    for theme in ["light", "dark"] {
        service.call("set_viewport", json!({"theme":theme}));
        wait_for(cx, &editor, "pressure stroke theme", |editor| {
            editor.snapshot.as_ref().unwrap().ui["theme"] == theme
        });
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            std::fs::create_dir_all(&directory).unwrap();
            draw(cx, &editor);
            cx.update(|window, _| window.render_to_image().unwrap())
                .save(PathBuf::from(&directory).join(format!("native-pen-{theme}.png")))
                .unwrap();
            service.call("export_file", json!({"format":"png","path":PathBuf::from(directory).join(format!("pen-export-{theme}.png"))}));
        }
    }
    service.call("undo", json!({}));
    wait_for(cx, &editor, "single pen undo", |editor| {
        editor
            .elements()
            .all(|element| element["isDeleted"] == true)
    });
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_pen_cancel_focus_cleanup_and_stale_delivery_keep_source_endpoints() {
    let service = Service::start();
    service.call("set_tool", json!({"tool":"freedraw"}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(813),
        Some("pen_cancel"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "pen cancellation canvas", |editor| {
        editor.tool() == "freedraw"
    });
    cx.update(|window, _| window.activate_window());
    cx.run_until_parked();
    draw(cx, &editor);
    pen(cx, 20, TouchPhase::Started, point(px(600.), px(350.)), 0.25);
    pen(cx, 20, TouchPhase::Moved, point(px(640.), px(390.)), 0.75);
    pen(cx, 20, TouchPhase::Cancelled, point(px(660.), px(410.)), 0.);
    wait_for(cx, &editor, "device cancellation finalizes", |editor| {
        editor.snapshot.as_ref().unwrap().can_undo
            && editor.elements().any(|element| {
                element["points"]
                    .as_array()
                    .is_some_and(|points| points.len() == 3)
            })
    });
    let scene = service.call("get_scene", json!({}));
    assert_eq!(
        scene["elements"][0]["points"],
        json!([[0, 0], [40, 40], [60, 60]])
    );
    assert_eq!(scene["elements"][0]["pressures"], json!([0.25, 0.75, 0]));
    pen(cx, 20, TouchPhase::Moved, point(px(1200.), px(700.)), 1.);
    pen(cx, 20, TouchPhase::Ended, point(px(1200.), px(700.)), 1.);
    assert_eq!(service.call("get_scene", json!({})), scene);
    service.call("undo", json!({}));
    wait_for(cx, &editor, "cancelled stroke undo", |editor| {
        editor
            .elements()
            .all(|element| element["isDeleted"] == true)
    });

    pen(cx, 21, TouchPhase::Started, point(px(700.), px(450.)), 0.25);
    pen(cx, 21, TouchPhase::Moved, point(px(740.), px(490.)), 0.75);
    cx.deactivate_window();
    assert!(cx.read_entity(&editor, |editor, _| editor.contacts.active()));
    pen(cx, 21, TouchPhase::Moved, point(px(760.), px(510.)), 0.5);
    cx.update(|window, _| window.activate_window());
    cx.run_until_parked();
    wait_for(cx, &editor, "focus missing-up cleanup", |editor| {
        !editor.contacts.active()
            && editor.snapshot.as_ref().unwrap().can_undo
            && editor.elements().any(|element| {
                element["points"]
                    .as_array()
                    .is_some_and(|points| points.len() == 4)
            })
    });
    let scene = service.call("get_scene", json!({}));
    assert_eq!(
        scene["elements"][0]["points"],
        json!([[0, 0], [40, 40], [60, 60], [0, 0]])
    );
    assert_eq!(
        scene["elements"][0]["pressures"],
        json!([0.25, 0.75, 0.5, 0.25])
    );
    pen(cx, 21, TouchPhase::Ended, point(px(1000.), px(700.)), 0.);
    assert_eq!(service.call("get_scene", json!({})), scene);
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_pen_can_start_before_tool_selection_is_acknowledged() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(814),
        Some("pen_tool_choice"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    wait_for(cx, &editor, "initial pen tool", |editor| {
        editor.snapshot.is_some()
    });
    for key in [None, Some("p"), Some("7")] {
        service.call("set_tool", json!({"tool":"selection"}));
        wait_for(cx, &editor, "base tool for rapid choice", |editor| {
            editor.tool() == "selection"
        });
        draw(cx, &editor);
        cx.update(|window, cx| {
            editor.update(cx, |editor, cx| {
                editor.tool_select("rectangle", window, cx);
                if let Some(key) = key {
                    editor.key(
                        &gpui::KeyDownEvent {
                            keystroke: gpui::Keystroke::parse(key).unwrap(),
                            is_held: false,
                            prefer_character_input: false,
                        },
                        window,
                        cx,
                    );
                } else {
                    editor.tool_select("freedraw", window, cx);
                }
                assert_eq!(editor.snapshot.as_ref().unwrap().ui["tool"], "selection");
                for (phase, x) in [
                    (TouchPhase::Started, 600.),
                    (TouchPhase::Moved, 640.),
                    (TouchPhase::Ended, 660.),
                ] {
                    assert!(editor.raw_contact(
                        &TouchEvent {
                            id: TouchId(30),
                            source: TouchSource::Pen,
                            phase,
                            position: point(px(x), px(350.)),
                            force: Some(0.5),
                            ..Default::default()
                        },
                        window,
                        cx
                    ));
                }
            })
        });
        wait_for(cx, &editor, "immediate pen stroke", |editor| {
            editor.pending_tool.is_none()
                && editor.tool() == "freedraw"
                && editor.snapshot.as_ref().unwrap().can_undo
                && editor
                    .elements()
                    .any(|element| element["type"] == "freedraw")
        });
        assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
        service.call("undo", json!({}));
        wait_for(cx, &editor, "immediate pen undo", |editor| {
            editor
                .elements()
                .all(|element| element["isDeleted"] == true)
        });
        assert!(
            service.call("get_scene", json!({}))["elements"]
                .as_array()
                .unwrap()
                .is_empty()
        );
    }
    for (newer, expected) in [("r", "rectangle"), ("escape", "selection")] {
        cx.update(|window, cx| {
            editor.update(cx, |editor, cx| {
                for key in ["p", newer] {
                    editor.key(
                        &gpui::KeyDownEvent {
                            keystroke: gpui::Keystroke::parse(key).unwrap(),
                            is_held: false,
                            prefer_character_input: false,
                        },
                        window,
                        cx,
                    );
                }
                assert!(!editor.raw_contact(
                    &TouchEvent {
                        id: TouchId(31),
                        source: TouchSource::Pen,
                        phase: TouchPhase::Started,
                        position: point(px(600.), px(350.)),
                        ..Default::default()
                    },
                    window,
                    cx
                ));
            })
        });
        wait_for(cx, &editor, "superseding tool intent", |editor| {
            editor.pending_tool.is_none() && editor.tool() == expected
        });
        assert!(
            service.call("get_scene", json!({}))["elements"]
                .as_array()
                .unwrap()
                .is_empty()
        );
    }
    for (temporary, shortcut) in [("hand", "h"), ("eraser", "e")] {
        for (return_key, queued_entry) in [(shortcut, false), (shortcut, true), ("escape", false)] {
            service.call("set_tool", json!({"tool":"freedraw"}));
            wait_for(cx, &editor, "return-to-pencil base", |editor| {
                editor.tool() == "freedraw"
            });
            if !queued_entry {
                service.call("set_tool", json!({"tool":temporary}));
                wait_for(cx, &editor, "temporary tool", |editor| {
                    editor.tool() == temporary
                });
            }
            cx.update(|window, cx| {
                editor.update(cx, |editor, cx| {
                    if queued_entry {
                        editor.tool_select(temporary, window, cx);
                    }
                    editor.key(
                        &gpui::KeyDownEvent {
                            keystroke: gpui::Keystroke::parse(return_key).unwrap(),
                            is_held: false,
                            prefer_character_input: false,
                        },
                        window,
                        cx,
                    );
                    for (phase, x) in [
                        (TouchPhase::Started, 600.),
                        (TouchPhase::Moved, 640.),
                        (TouchPhase::Ended, 660.),
                    ] {
                        assert!(
                            editor.raw_contact(
                                &TouchEvent {
                                    id: TouchId(32),
                                    source: TouchSource::Pen,
                                    phase,
                                    position: point(px(x), px(350.)),
                                    force: Some(0.5),
                                    ..Default::default()
                                },
                                window,
                                cx
                            ),
                            "{temporary} -> {return_key}, queued={queued_entry}"
                        );
                    }
                })
            });
            wait_for(cx, &editor, "returned pencil stroke", |editor| {
                editor.pending_tool.is_none()
                    && editor.tool() == "freedraw"
                    && editor.snapshot.as_ref().unwrap().can_undo
                    && editor
                        .elements()
                        .any(|element| element["type"] == "freedraw")
            });
            service.call("undo", json!({}));
            wait_for(cx, &editor, "returned pencil undo", |editor| {
                editor
                    .elements()
                    .all(|element| element["isDeleted"] == true)
            });
            assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
        }
    }
}
