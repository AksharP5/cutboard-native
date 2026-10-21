use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};

fn capture(cx: &mut VisualTestContext, name: &str) {
    let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") else {
        return;
    };
    std::fs::create_dir_all(&directory).unwrap();
    cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Native UI GPU readback failed")
    })
    .save(PathBuf::from(directory).join(format!("shape-actions-{name}-1440x900.png")))
    .unwrap();
}

fn click(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
    draw(cx, editor);
    let bounds = cx
        .debug_bounds(selector)
        .unwrap_or_else(|| panic!("Missing native control {selector}"));
    cx.simulate_click(bounds.center(), Modifiers::none());
    draw(cx, editor);
}

#[test]
fn native_source_shape_actions_show_relevant_controls_and_keep_one_click_undoable() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"rectangle","type":"rectangle","x":500,"y":280,"width":180,"height":100,"strokeWidth":2},
        {"id":"text","type":"text","x":800,"y":280,"text":"Local drawing"},
        {"id":"frame","type":"frame","x":500,"y":500,"width":180,"height":100,"children":[]}
    ]}));
    let image_path = service.directory.join("ui-image.png");
    image::RgbaImage::from_pixel(24, 16, image::Rgba([0, 255, 0, 255]))
        .save(&image_path)
        .unwrap();
    let image_id = service.call(
        "add_image",
        json!({"path":image_path,"x":1000,"y":280,"width":80}),
    )["ids"][0]
        .as_str()
        .unwrap()
        .to_owned();
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("select", json!({"ids":[]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(607);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("source_shape_actions"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("source_shape_actions"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "empty selection source policy", |e| {
        e.snapshot.as_ref().is_some_and(|s| {
            s.ui["shapeActions"].is_object() && s.ui["width"] == 1440 && s.ui["height"] == 900
        }) && !e.shape_action("visible")
    });
    assert!(cx.debug_bounds("properties-scroll").is_none());
    for selector in [
        "tool-shortcut:selection",
        "tool-shortcut:rectangle",
        "tool-shortcut:diamond",
        "tool-shortcut:ellipse",
        "tool-shortcut:arrow",
        "tool-shortcut:line",
        "tool-shortcut:freedraw",
        "tool-shortcut:text",
        "tool-shortcut:stickynote",
        "tool-shortcut:eraser",
    ] {
        assert!(
            cx.debug_bounds(selector).is_some(),
            "Missing visible shortcut {selector}"
        );
    }
    let strip = cx.debug_bounds("tool-strip").unwrap();
    assert!((f32::from(strip.center().x) - 720.).abs() < 1.);
    capture(cx, "empty");
    click(cx, &editor, "more-tools");
    assert!(cx.debug_bounds("more-tool-image").is_some());
    assert!(cx.debug_bounds("more-tool-frame").is_some());
    cx.simulate_keystrokes("escape");

    service.call("select", json!({"ids":["rectangle"]}));
    wait_for(cx, &editor, "transparent rectangle controls", |e| {
        e.ids() == ["rectangle"] && e.shape_action("strokeWidth") && !e.shape_action("fill")
    });
    let panel = cx.debug_bounds("properties-scroll").unwrap();
    assert!((f32::from(panel.size.width) - 194.).abs() < 2.);
    assert!(
        panel.bottom() < px(820.),
        "Property panel should fit its controls: {panel:?}"
    );
    assert!(cx.debug_bounds("edit-property:strokeColor").is_some());
    assert!(cx.debug_bounds("property:fillStyle:\"hachure\"").is_none());
    assert!(cx.debug_bounds("edit-property:width").is_none());
    capture(cx, "rectangle");
    click(cx, &editor, "property:strokeWidthKey:\"bold\"");
    wait_for(cx, &editor, "one source width action", |e| {
        e.elements()
            .any(|element| element["id"] == "rectangle" && element["strokeWidth"] == 4)
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo restores width", |e| {
        e.elements()
            .any(|element| element["id"] == "rectangle" && element["strokeWidth"] == 2)
    });
    let before = service.call("get_state", json!({}));
    click(cx, &editor, "properties-advanced");
    assert!(cx.debug_bounds("edit-property:width").is_some());
    click(cx, &editor, "properties-advanced");
    let after = service.call("get_state", json!({}));
    for key in ["document", "dirty", "canUndo", "canRedo"] {
        assert_eq!(after[key], before[key], "Disclosure changed {key}");
    }

    for (id, absent, present) in [
        (
            "text",
            "edit-property:backgroundColor",
            "property:textAlign:\"left\"",
        ),
        (
            image_id.as_str(),
            "edit-property:strokeColor",
            "property:roundness:\"sharp\"",
        ),
        ("frame", "property:roundness:\"sharp\"", "opacity-slider"),
    ] {
        service.call("select", json!({"ids":[id]}));
        wait_for(cx, &editor, "source selection relevance", |e| {
            e.ids() == [id]
        });
        assert!(
            cx.debug_bounds(absent).is_none(),
            "Irrelevant control {absent} for {id}"
        );
        assert!(
            cx.debug_bounds(present).is_some(),
            "Relevant control {present} missing for {id}"
        );
    }
    service.call("select", json!({"ids":[]}));
    service.call("set_tool", json!({"tool":"bucketfill"}));
    wait_for(cx, &editor, "source bucket fill controls", |e| {
        e.tool() == "bucketfill" && e.shape_action("fill")
    });
    assert!(cx.debug_bounds("edit-property:backgroundColor").is_some());
    assert!(cx.debug_bounds("edit-property:strokeColor").is_none());
    assert!(cx.debug_bounds("property-action:sendToBack").is_none());
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}

fn opacity_point(cx: &mut VisualTestContext, value: f32) -> Point<Pixels> {
    let bounds = cx
        .debug_bounds("opacity-slider")
        .expect("Opacity slider missing");
    point(
        bounds.left() + px(8.) + (bounds.size.width - px(16.)) * (value / 100.),
        bounds.top() + px(12.),
    )
}

#[test]
fn native_opacity_slider_commits_each_completed_interaction_once_and_cancels_stale_drafts() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"first","type":"rectangle","x":500,"y":280,"width":180,"height":100,"opacity":100},
        {"id":"second","type":"rectangle","x":800,"y":280,"width":180,"height":100,"opacity":40}
    ]}));
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("select", json!({"ids":["first","second"]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(608);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("source_opacity_slider"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("source_opacity_slider"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "mixed source opacity metadata", |e| {
        e.snapshot.as_ref().is_some_and(|s| {
            s.ui["width"] == 1440
                && s.ui["height"] == 900
                && s.ui["shapeActions"]["opacityValue"] == 100
                && s.ui["shapeActions"]["opacityHasCommonValue"] == false
        }) && e.pending_viewport.get().is_none()
    });
    let original = service.call("get_scene", json!({}));
    let start = opacity_point(cx, 70.);
    cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
    for value in [90., 20., 60.] {
        let position = opacity_point(cx, value);
        cx.simulate_mouse_move(position, MouseButton::Left, Modifiers::none());
    }
    assert_eq!(
        service.call("get_scene", json!({})),
        original,
        "Dragging must not create intermediate history entries"
    );
    let finish = opacity_point(cx, 40.);
    cx.simulate_mouse_up(finish, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "one committed mixed-selection opacity", |e| {
        e.elements().all(|element| element["opacity"] == 40)
    });
    capture(cx, "opacity");
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one undo restores both original opacities",
        |e| {
            e.elements()
                .any(|element| element["id"] == "first" && element["opacity"] == 100)
                && e.elements()
                    .any(|element| element["id"] == "second" && element["opacity"] == 40)
        },
    );
    let after_undo = service.call("get_state", json!({}));
    let position = opacity_point(cx, 60.);
    cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
    let position = opacity_point(cx, 20.);
    cx.simulate_mouse_move(position, MouseButton::Left, Modifiers::none());
    cx.simulate_keystrokes("escape");
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    let cancelled = service.call("get_state", json!({}));
    for key in ["document", "dirty", "canUndo", "canRedo"] {
        assert_eq!(cancelled[key], after_undo[key], "Escape changed {key}");
    }

    assert_eq!(
        after_undo["ui"]["shapeActions"]["opacityValue"], 40,
        "Source mixed fallback retains the current default after undo"
    );
    let right = gpui::Keystroke::parse("right").unwrap();
    for is_held in [false, true, true] {
        cx.simulate_event(gpui::KeyDownEvent {
            keystroke: right.clone(),
            is_held,
            prefer_character_input: false,
        });
    }
    assert_eq!(
        service.call("get_state", json!({}))["document"],
        after_undo["document"],
        "Held keys must remain a single pending interaction"
    );
    cx.simulate_event(gpui::KeyUpEvent { keystroke: right });
    wait_for(
        cx,
        &editor,
        "held arrows commit final seventy percent",
        |e| e.elements().all(|element| element["opacity"] == 70),
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo restores held-key edit", |e| {
        e.elements()
            .any(|element| element["id"] == "first" && element["opacity"] == 100)
            && e.elements()
                .any(|element| element["id"] == "second" && element["opacity"] == 40)
    });

    let before_stale = service.call("get_scene", json!({}));
    let position = opacity_point(cx, 10.);
    cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
    service.call("select", json!({"ids":["second"]}));
    wait_for(
        cx,
        &editor,
        "agent changes selection during slider draft",
        |e| e.ids() == ["second"],
    );
    let position = opacity_point(cx, 90.);
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    let after_stale = service.call("get_scene", json!({}));
    for key in ["elements", "appState", "files"] {
        assert_eq!(
            after_stale[key], before_stale[key],
            "Stale slider changed {key}"
        );
    }

    service.call("select", json!({"ids":[]}));
    service.call("set_tool", json!({"tool":"rectangle"}));
    wait_for(cx, &editor, "source default opacity", |e| {
        e.tool() == "rectangle"
            && e.ids().is_empty()
            && e.shape_action("opacity")
            && e.pending_viewport.get().is_none()
    });
    let before_defaults = service.call("get_scene", json!({}))["elements"].clone();
    let position = opacity_point(cx, 30.);
    cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "default opacity applies without selection",
        |e| {
            e.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["style"]["opacity"] == 30)
        },
    );
    assert_eq!(
        service.call("get_scene", json!({}))["elements"],
        before_defaults
    );
    for (key, value) in [("home", 0), ("end", 100)] {
        let keystroke = gpui::Keystroke::parse(key).unwrap();
        cx.simulate_event(gpui::KeyDownEvent {
            keystroke: keystroke.clone(),
            is_held: false,
            prefer_character_input: false,
        });
        cx.simulate_event(gpui::KeyUpEvent { keystroke });
        wait_for(cx, &editor, "source keyboard opacity bounds", |e| {
            e.snapshot
                .as_ref()
                .is_some_and(|s| s.ui["style"]["opacity"] == value)
        });
    }
    service.call("set_viewport", json!({"theme":"dark"}));
    wait_for(cx, &editor, "dark native opacity slider", |e| {
        e.snapshot.as_ref().is_some_and(|s| s.ui["theme"] == "dark")
    });
    capture(cx, "opacity-dark");
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
}
