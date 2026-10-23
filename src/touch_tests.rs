use super::*;
use crate::native_tests::{QuitOnDrop, Service, click, draw, wait_for};
use gpui::{
    AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, TouchEvent, TouchId, TouchPhase,
    VisualTestContext,
};
use std::time::Duration;

fn touch(cx: &mut VisualTestContext, id: u64, phase: TouchPhase, x: f32, y: f32) {
    cx.simulate_event(TouchEvent {
        id: TouchId(id),
        phase,
        position: point(px(x), px(y)),
        timestamp: Some(Duration::from_millis(id * 100)),
        ..Default::default()
    });
}

fn flush_input(cx: &mut VisualTestContext, editor: &Entity<Editor>) {
    // A measurement acknowledgement stays behind all queued input without
    // replacing the camera or terminating a contact session.
    cx.update(|_, cx| {
        editor.update(cx, |editor, _| {
            let request = editor.viewport_request.get() + 1;
            editor.viewport_request.set(request);
            editor.pending_viewport.set(Some(request));
            editor.client.send_with_context(
                "set_viewport",
                json!({"width":f64::from(editor.bounds.get().size.width)}),
                request,
            );
        })
    });
    wait_for(cx, editor, "queued touch input acknowledgement", |editor| {
        editor.pending_viewport.get().is_none()
    });
}

#[test]
fn native_touch_pinch_adopts_source_viewport_and_keeps_capture_without_history() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"figure","type":"rectangle","x":450,"y":250,"width":300,"height":180,"backgroundColor":"#d0ebff","fillStyle":"solid","strokeColor":"#1864ab"},
        {"id":"label","type":"text","x":480,"y":310,"text":"Touch navigation","fontSize":24}
    ]}));
    service.call("save", json!({}));
    service.call(
        "create_elements",
        json!({"elements":[{"id":"redo","type":"ellipse","x":900,"y":100,"width":60,"height":60}]}),
    );
    service.call("undo", json!({}));
    service.call("set_interface", json!({"viewMode":true}));
    let baseline = service.call("get_scene", json!({}))["elements"].clone();
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(820);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("touch_viewport"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("touch_viewport"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    cx.simulate_scale_factor_change(1.5);
    wait_for(cx, &editor, "touch view mode", |editor| {
        editor.interface("viewMode")
    });
    cx.update(|window, _| window.activate_window());
    cx.run_until_parked();
    draw(cx, &editor);

    touch(cx, 100, TouchPhase::Started, 600., 350.);
    touch(cx, 101, TouchPhase::Started, 800., 350.);
    touch(cx, 101, TouchPhase::Moved, 850., 350.);
    wait_for(
        cx,
        &editor,
        "source pinch while both touches remain held",
        |editor| editor.contacts.active() && editor.zoom == 1.25 && editor.scroll == (-105., -70.),
    );
    touch(cx, 100, TouchPhase::Moved, 650., 350.);
    wait_for(cx, &editor, "ordered alternating touch motion", |editor| {
        editor.zoom == 1. && editor.scroll == (95., 0.)
    });
    cx.simulate_mouse_move(
        point(px(1000.), px(650.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.simulate_mouse_up(
        point(px(1000.), px(650.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.simulate_event(gpui::PinchEvent {
        position: point(px(700.), px(350.)),
        delta: 0.5,
        phase: TouchPhase::Moved,
        modifiers: Modifiers::none(),
    });
    cx.update(|_, cx| {
        editor.update(cx, |editor, cx| {
            editor.assets.open = true;
            cx.notify();
        })
    });
    draw(cx, &editor);
    touch(cx, 101, TouchPhase::Moved, 1500., 350.);
    wait_for(
        cx,
        &editor,
        "captured touch beyond the window and overlay",
        |editor| editor.zoom == 4.25,
    );
    let viewport = cx.read_entity(&editor, |editor, _| (editor.zoom, editor.scroll));
    touch(cx, 101, TouchPhase::Cancelled, 1500., 350.);
    touch(cx, 100, TouchPhase::Moved, 680., 370.);
    touch(cx, 100, TouchPhase::Cancelled, 680., 370.);
    flush_input(cx, &editor);
    wait_for(
        cx,
        &editor,
        "touch cancellation leaves the source viewport",
        |editor| !editor.contacts.active() && (editor.zoom, editor.scroll) == viewport,
    );
    let state = service.call("get_state", json!({}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canRedo"], true);
    assert_eq!(service.call("get_scene", json!({}))["elements"], baseline);
    touch(cx, 100, TouchPhase::Moved, 1000., 700.);
    touch(cx, 101, TouchPhase::Ended, 1000., 700.);
    cx.run_until_parked();
    assert_eq!(
        cx.read_entity(&editor, |editor, _| (editor.zoom, editor.scroll)),
        viewport
    );

    cx.update(|_, cx| {
        editor.update(cx, |editor, cx| {
            editor.assets.open = false;
            cx.notify();
        })
    });
    service.call("set_viewport", json!({"zoom":1,"scrollX":95,"scrollY":0}));
    for theme in ["light", "dark"] {
        service.call("set_viewport", json!({"theme":theme}));
        wait_for(cx, &editor, "touch viewport theme", |editor| {
            editor.zoom == 1. && editor.snapshot.as_ref().unwrap().ui["theme"] == theme
        });
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            std::fs::create_dir_all(&directory).unwrap();
            draw(cx, &editor);
            cx.update(|window, _| window.render_to_image().unwrap())
                .save(PathBuf::from(&directory).join(format!("native-touch-{theme}.png")))
                .unwrap();
            service.call(
                "run_action",
                json!({"name":"exportWithDarkMode","data":theme == "dark"}),
            );
            service.call("export_file", json!({"format":"png","path":PathBuf::from(directory).join(format!("touch-export-{theme}.png"))}));
        }
    }
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_touch_freehand_and_second_contact_keep_source_history_boundaries() {
    let service = Service::start();
    service.call("set_tool", json!({"tool":"freedraw"}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(821),
        Some("touch_freehand"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "touch pencil", |editor| {
        editor.tool() == "freedraw"
    });
    cx.update(|window, _| window.activate_window());
    cx.run_until_parked();
    draw(cx, &editor);
    touch(cx, 110, TouchPhase::Started, 600., 350.);
    touch(cx, 110, TouchPhase::Moved, 600., 350.);
    for index in 1..=10 {
        touch(
            cx,
            110,
            TouchPhase::Moved,
            600. + index as f32 * 10.,
            350. + index as f32 * 5.,
        );
    }
    touch(cx, 110, TouchPhase::Ended, 720., 410.);
    wait_for(cx, &editor, "touch freehand release", |editor| {
        editor.snapshot.as_ref().unwrap().can_undo
    });
    let scene = service.call("get_scene", json!({}));
    let stroke = &scene["elements"][0];
    assert_eq!(scene["elements"].as_array().unwrap().len(), 1);
    assert_eq!(stroke["points"].as_array().unwrap().len(), 12);
    assert_eq!(stroke["points"][1], json!([10, 5]));
    assert_eq!(stroke["points"][11], json!([120, 60]));
    assert_eq!(stroke["simulatePressure"], true);
    assert_eq!(stroke["pressures"], json!([]));
    service.call("undo", json!({}));
    wait_for(cx, &editor, "touch stroke single undo", |editor| {
        editor.snapshot.as_ref().unwrap().can_redo
            && editor
                .elements()
                .all(|element| element["isDeleted"] == true)
    });

    touch(cx, 111, TouchPhase::Started, 600., 350.);
    for index in 1..=6 {
        touch(cx, 111, TouchPhase::Moved, 600. + index as f32 * 10., 350.);
    }
    touch(cx, 112, TouchPhase::Started, 900., 500.);
    touch(cx, 112, TouchPhase::Ended, 900., 500.);
    touch(cx, 111, TouchPhase::Moved, 700., 400.);
    touch(cx, 111, TouchPhase::Ended, 700., 400.);
    flush_input(cx, &editor);
    wait_for(
        cx,
        &editor,
        "second touch removes the incidental short stroke",
        |editor| {
            !editor.contacts.active()
                && editor
                    .elements()
                    .all(|element| element["isDeleted"] == true)
        },
    );
    let state = service.call("get_state", json!({}));
    assert_eq!(state["canUndo"], false);
    assert_eq!(state["canRedo"], true);
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_touch_text_result_opens_the_editor_and_tool_takeover_retires_contacts() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(822),
        Some("touch_text"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "touch text canvas", |editor| {
        editor.snapshot.is_some()
    });
    cx.update(|window, _| window.activate_window());
    cx.run_until_parked();
    for (id, second_id, terminal, text) in [
        (120, None, TouchPhase::Ended, "Written after a touch"),
        (
            121,
            Some(122),
            TouchPhase::Ended,
            "Written after a second touch",
        ),
        (
            123,
            None,
            TouchPhase::Cancelled,
            "Written after cancellation",
        ),
    ] {
        click(cx, &editor, "text");
        touch(cx, id, TouchPhase::Started, 600., 400.);
        if let Some(second_id) = second_id {
            touch(cx, second_id, TouchPhase::Started, 800., 400.);
        } else {
            touch(cx, id, terminal, 600., 400.);
        }
        wait_for(cx, &editor, "touch text session handoff", |editor| {
            matches!(editor.dialog, Some(Dialog::Text { .. }))
        });
        assert!(!cx.read_entity(&editor, |editor, _| editor.contacts.active()));
        if let Some(second_id) = second_id {
            touch(cx, id, TouchPhase::Ended, 600., 400.);
            touch(cx, second_id, TouchPhase::Ended, 800., 400.);
        }
        cx.simulate_input(text);
        click(cx, &editor, "rectangle");
        wait_for(cx, &editor, "touch text committed", |editor| {
            editor.dialog.is_none()
                && editor
                    .elements()
                    .any(|element| element["originalText"] == text)
        });
        cx.simulate_keystrokes("ctrl-z");
        wait_for(cx, &editor, "touch text one undo", |editor| {
            editor
                .elements()
                .all(|element| element["isDeleted"] == true)
        });
    }

    for modal in [false, true] {
        click(cx, &editor, "text");
        touch(cx, 130, TouchPhase::Started, 600., 400.);
        flush_input(cx, &editor);
        if modal {
            cx.update(|_, cx| {
                editor.update(cx, |editor, cx| {
                    editor.dialog = Some(Dialog::Help);
                    cx.notify();
                })
            });
            draw(cx, &editor);
        } else {
            cx.deactivate_window();
            cx.update(|window, _| window.activate_window());
            cx.run_until_parked();
        }
        flush_input(cx, &editor);
        assert!(!cx.read_entity(&editor, |editor, _| editor.contacts.active()));
        assert!(cx.read_entity(&editor, |editor, _| !matches!(
            editor.dialog,
            Some(Dialog::Text { .. })
        )));
        let state = service.call("get_state", json!({}));
        assert!(
            state["ui"]["textSessionId"].is_null(),
            "modal={modal}, state={state}"
        );
        assert_eq!(state["canRedo"], true);
        touch(cx, 130, TouchPhase::Ended, 600., 400.);
        cx.update(|window, cx| {
            editor.update(cx, |editor, cx| {
                editor.dialog = None;
                editor.focus.focus(window, cx);
                cx.notify();
            })
        });
        draw(cx, &editor);
    }

    click(cx, &editor, "hand");
    touch(cx, 124, TouchPhase::Started, 600., 400.);
    touch(cx, 124, TouchPhase::Moved, 650., 450.);
    wait_for(cx, &editor, "single touch source hand pan", |editor| {
        editor.scroll == (50., 50.)
    });
    cx.update(|window, cx| {
        editor.update(cx, |editor, cx| editor.tool_select("rectangle", window, cx))
    });
    wait_for(cx, &editor, "tool takeover retires touch", |editor| {
        editor.tool() == "rectangle" && !editor.contacts.active()
    });
    let state = service.call("get_state", json!({}));
    touch(cx, 124, TouchPhase::Moved, 900., 700.);
    touch(cx, 124, TouchPhase::Ended, 900., 700.);
    cx.run_until_parked();
    assert_eq!(
        service.call("get_state", json!({}))["revision"],
        state["revision"]
    );
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_touch_space_pan_releases_on_key_up_and_focus_loss() {
    let service = Service::start();
    service.call("set_tool", json!({"tool":"rectangle"}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(823),
        Some("touch_space"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "touch rectangle tool", |editor| {
        editor.tool() == "rectangle"
    });
    cx.update(|window, cx| {
        window.activate_window();
        editor.update(cx, |editor, cx| editor.focus.focus(window, cx));
    });
    cx.run_until_parked();
    draw(cx, &editor);
    let space = gpui::Keystroke::parse("space").unwrap();
    cx.simulate_event(KeyDownEvent {
        keystroke: space.clone(),
        is_held: false,
        prefer_character_input: false,
    });
    touch(cx, 140, TouchPhase::Started, 600., 400.);
    touch(cx, 140, TouchPhase::Moved, 700., 450.);
    wait_for(cx, &editor, "Space touch pans before release", |editor| {
        editor.scroll == (100., 50.)
    });
    cx.simulate_event(gpui::KeyUpEvent {
        keystroke: space.clone(),
    });
    touch(cx, 140, TouchPhase::Moved, 720., 460.);
    touch(cx, 140, TouchPhase::Ended, 720., 460.);
    flush_input(cx, &editor);
    assert_eq!(
        cx.read_entity(&editor, |editor, _| editor.scroll),
        (120., 60.)
    );
    assert_eq!(service.call("get_state", json!({}))["dirty"], false);
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    for lose_focus in [false, true] {
        if lose_focus {
            cx.simulate_event(KeyDownEvent {
                keystroke: space.clone(),
                is_held: false,
                prefer_character_input: false,
            });
            assert!(cx.read_entity(&editor, |editor, _| editor.space));
            cx.deactivate_window();
            cx.update(|window, _| window.activate_window());
            cx.run_until_parked();
        }
        assert!(!cx.read_entity(&editor, |editor, _| editor.space));
        touch(cx, 141, TouchPhase::Started, 600., 400.);
        touch(cx, 141, TouchPhase::Moved, 700., 450.);
        touch(cx, 141, TouchPhase::Ended, 700., 450.);
        flush_input(cx, &editor);
        let scene = service.call("get_scene", json!({}));
        let elements = scene["elements"].as_array().unwrap();
        assert_eq!(elements.len(), 1);
        assert_eq!(elements[0]["type"], "rectangle");
        assert_eq!(elements[0]["width"], 100);
        assert_eq!(elements[0]["height"], 50);
        assert_eq!(
            cx.read_entity(&editor, |editor, _| editor.scroll),
            (120., 60.)
        );
        service.call("undo", json!({}));
        wait_for(cx, &editor, "drawing after Space has one undo", |editor| {
            editor
                .elements()
                .all(|element| element["isDeleted"] == true)
        });
        click(cx, &editor, "rectangle");
    }
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_touch_laser_moves_in_view_mode_and_stops_requesting_frames_after_terminal() {
    let service = Service::start();
    service.call("set_tool", json!({"tool":"laser"}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(824),
        Some("touch_laser"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "touch laser tool", |editor| {
        editor.tool() == "laser"
    });
    cx.update(|window, _| window.activate_window());
    cx.run_until_parked();
    draw(cx, &editor);
    for (view_mode, terminal) in [(false, TouchPhase::Ended), (true, TouchPhase::Cancelled)] {
        service.call("set_interface", json!({"viewMode":view_mode}));
        wait_for(cx, &editor, "laser view mode", |editor| {
            editor.interface("viewMode") == view_mode
        });
        touch(cx, 150, TouchPhase::Started, 600., 400.);
        touch(cx, 150, TouchPhase::Moved, 750., 450.);
        flush_input(cx, &editor);
        assert!(cx.read_entity(&editor, |editor, _| editor.interface("laserActive")));
        let state = service.call("get_state", json!({}));
        let points = state["ui"]["laserOutlines"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|outline| outline.as_array().unwrap());
        assert!(
            points
                .filter_map(|point| point[0].as_f64())
                .any(|x| x > 650.)
        );
        touch(cx, 150, terminal, 750., 450.);
        flush_input(cx, &editor);
        std::thread::sleep(Duration::from_millis(1100));
        cx.update(|window, cx| window.simulate_next_frame(cx));
        flush_input(cx, &editor);
        let state = service.call("get_state", json!({}));
        assert_eq!(state["ui"]["laserActive"], false, "view mode {view_mode}");
        wait_for(cx, &editor, "released laser clears its trail", |editor| {
            !editor.interface("laserActive")
        });
        // A frame requested before the last state arrived may still be queued.
        cx.update(|window, cx| window.simulate_next_frame(cx));
        flush_input(cx, &editor);
        wait_for(cx, &editor, "released laser stops animation", |editor| {
            !editor.interface("laserActive") && !editor.laser_frame_pending
        });
        let revision = service.call("get_state", json!({}))["revision"].clone();
        draw(cx, &editor);
        touch(cx, 150, TouchPhase::Moved, 900., 700.);
        cx.run_until_parked();
        assert_eq!(service.call("get_state", json!({}))["revision"], revision);
        assert_eq!(cx.read_entity(&editor, |editor, _| editor.scroll), (0., 0.));
    }
    let state = service.call("get_state", json!({}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canUndo"], false);
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}
