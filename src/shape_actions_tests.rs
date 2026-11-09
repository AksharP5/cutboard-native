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

fn hover(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
    draw(cx, editor);
    let bounds = cx.debug_bounds(selector).expect("Missing hover target");
    cx.simulate_mouse_move(bounds.center(), None, Modifiers::none());
    cx.executor()
        .advance_clock(std::time::Duration::from_millis(501));
    cx.run_until_parked();
    draw(cx, editor);
}

#[test]
fn native_source_shape_actions_show_relevant_controls_and_keep_one_click_undoable() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"rectangle","type":"rectangle","x":500,"y":280,"width":180,"height":100,"strokeWidth":2},
        {"id":"rectangle2","type":"rectangle","x":800,"y":500,"width":150,"height":90},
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
    hover(cx, &editor, "rectangle");
    assert!(cx.debug_bounds("native-tooltip:Rectangle R or 2").is_some());
    capture(cx, "tool-tooltip");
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
    hover(cx, &editor, "property:strokeWidthKey:\"bold\"");
    assert!(cx.debug_bounds("native-tooltip").is_some());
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
    wait_for(cx, &editor, "advanced properties opened", |e| {
        e.interface("inspectorOpen")
    });
    assert!(cx.debug_bounds("edit-property:width").is_some());
    capture(cx, "advanced");
    click(cx, &editor, "properties-advanced");
    wait_for(cx, &editor, "advanced properties closed", |e| {
        !e.interface("inspectorOpen")
    });
    let after = service.call("get_state", json!({}));
    for key in ["document", "dirty", "canUndo", "canRedo"] {
        assert_eq!(after[key], before[key], "Disclosure changed {key}");
    }

    service.call("select", json!({"ids":["rectangle","rectangle2"]}));
    wait_for(cx, &editor, "source primary Group action", |e| {
        e.shape_action("group")
    });
    assert!(cx.debug_bounds("property-action:group").is_some());
    assert!(cx.debug_bounds("property-action:ungroup").is_none());
    assert!(!cx.read_entity(&editor, |e, _| e.interface("inspectorOpen")));
    click(cx, &editor, "property-action:group");
    wait_for(cx, &editor, "source primary Ungroup action", |e| {
        e.shape_action("ungroup")
    });
    assert!(cx.debug_bounds("property-action:group").is_none());
    assert!(cx.debug_bounds("property-action:ungroup").is_some());
    capture(cx, "group-actions");
    click(cx, &editor, "property-action:ungroup");
    wait_for(cx, &editor, "source ungroup restores Group", |e| {
        e.shape_action("group")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo restores the group", |e| {
        e.shape_action("ungroup")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo removes the group", |e| {
        e.shape_action("group")
    });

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

fn preview_ink(cx: &mut VisualTestContext, area: [f32; 4], dark: bool) -> u64 {
    let (image, scale) =
        cx.update(|window, _| (window.render_to_image().unwrap(), window.scale_factor()));
    let [x, y, width, height] = area.map(|value| (value * scale).round() as u32);
    (x..x + width)
        .flat_map(|x| (y..y + height).map(move |y| (x, y)))
        .map(|(x, y)| {
            let [r, g, b, _] = image.get_pixel(x, y).0;
            let light = u64::from(r) + u64::from(g) + u64::from(b);
            if dark {
                light.saturating_sub(54)
            } else {
                765 - light
            }
        })
        .sum()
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
    cx.simulate_mouse_move(
        point(px(600.), px(250.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.simulate_keystrokes("a");
    wait_for(cx, &editor, "shortcut hint before opacity press", |e| {
        e.cursor_hint.active()
    });
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("select", json!({"ids":["first","second"]}));
    wait_for(cx, &editor, "selection with active shortcut hint", |e| {
        e.ids() == ["first", "second"] && e.cursor_hint.active()
    });
    let original = service.call("get_scene", json!({}));
    let original_state = service.call("get_state", json!({}));
    // Measure the shape without hint pixels. Cold readback can outlast the 700ms hint lifetime.
    service.call("ui.cursor_hint", json!({"phase":"down"}));
    wait_for(cx, &editor, "hint-free opacity baseline", |e| {
        !e.cursor_hint.active()
            && e.snapshot
                .as_ref()
                .is_some_and(|snapshot| snapshot.ui["cursorHint"].is_null())
    });
    let original_ink = std::env::var_os("CUTBOARD_CAPTURE_DIR")
        .map(|_| preview_ink(cx, [490., 270., 200., 120.], false));
    let previous_nonce = cx.read_entity(&editor, |e, _| {
        e.snapshot.as_ref().unwrap().ui["cursorHint"]["nonce"].clone()
    });
    // All blocking baseline work precedes this fresh hint and its selection acknowledgement.
    cx.simulate_keystrokes("5");
    cx.update(|_, cx| {
        editor.update(cx, |editor, _| {
            editor.client.send("set_tool", json!({"tool":"selection"}));
            editor
                .client
                .send("select", json!({"ids":["first","second"]}));
        });
    });
    wait_for(
        cx,
        &editor,
        "fresh shortcut hint after baseline capture",
        |e| {
            e.tool() == "selection"
                && e.ids() == ["first", "second"]
                && e.cursor_hint.active()
                && e.snapshot.as_ref().is_some_and(|snapshot| {
                    snapshot.ui["cursorHint"]["nonce"] != previous_nonce
                        && snapshot.ui["cursorHint"]["fading"] == false
                })
        },
    );
    let start = opacity_point(cx, 70.);
    cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "live opacity before pointer release",
        |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["opacityPreview"]["opacity"] == 70)
        },
    );
    if let Some(before) = original_ink {
        let during = preview_ink(cx, [490., 270., 200., 120.], false);
        assert!(
            during < before * 98 / 100,
            "Preview did not change native canvas pixels"
        );
    }
    for value in [90., 20., 60.] {
        let position = opacity_point(cx, value);
        cx.simulate_mouse_move(position, MouseButton::Left, Modifiers::none());
    }
    wait_for(cx, &editor, "latest queued live opacity", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|s| s.ui["opacityPreview"]["opacity"] == 60)
    });
    capture(cx, "live-opacity-before-release");
    let shown = service.call("get_scene", json!({}));
    for key in ["elements", "appState", "files"] {
        assert_eq!(
            shown[key], original[key],
            "Dragging changed canonical {key}"
        );
    }
    let preview_state = service.call("get_state", json!({}));
    for key in ["document", "dirty", "canUndo", "canRedo"] {
        assert_eq!(
            preview_state[key], original_state[key],
            "Live preview changed {key}"
        );
    }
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
    wait_for(cx, &editor, "live opacity before Escape", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|s| s.ui["opacityPreview"]["opacity"] == 20)
    });
    cx.simulate_keystrokes("escape");
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "Escape removes the live preview", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|s| s.ui["opacityPreview"].is_null())
    });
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

    let position = opacity_point(cx, 20.);
    cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "preview before a concurrent agent edit",
        |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["opacityPreview"]["opacity"] == 20)
        },
    );
    service.call(
        "update_elements",
        json!({"updates":[{"id":"second","fields":{"strokeColor":"#2f9e44"}}]}),
    );
    wait_for(
        cx,
        &editor,
        "agent edit invalidates opacity presentation",
        |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["opacityPreview"].is_null())
                && editor
                    .elements()
                    .any(|element| element["id"] == "second" && element["strokeColor"] == "#2f9e44")
        },
    );
    let position = opacity_point(cx, 90.);
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    let updated = service.call("get_scene", json!({}));
    let second = updated["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["id"] == "second")
        .unwrap();
    assert_eq!(second["opacity"], 40);
    assert_eq!(second["strokeColor"], "#2f9e44");
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one undo reverts only the agent edit",
        |editor| {
            editor.elements().any(|element| {
                element["id"] == "second"
                    && element["strokeColor"] != "#2f9e44"
                    && element["opacity"] == 40
            })
        },
    );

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

#[test]
fn native_opacity_preview_updates_inline_text_without_replacing_its_editor_or_history() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"text","type":"text","x":500,"y":280,"text":"Live opacity","fontSize":32,"opacity":100}]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(612);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("inline_opacity"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("inline_opacity"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected text at final viewport", |editor| {
        editor.ids() == ["text"]
            && editor
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["width"] == 1440 && s.ui["height"] == 900)
            && editor.pending_viewport.get().is_none()
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "retained inline text editor", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    let original_input = cx.read_entity(&editor, |editor, _| match &editor.dialog {
        Some(Dialog::Text { input, .. }) => input.entity_id(),
        _ => panic!("No inline text editor"),
    });
    for theme in ["light", "dark"] {
        service.call("set_viewport", json!({"theme":theme}));
        wait_for(cx, &editor, "text preview theme", |editor| {
            editor.snapshot.as_ref().is_some_and(|s| {
                s.ui["theme"] == theme && s.ui["editingTextStyle"]["opacity"] == 100
            })
        });
        let canonical = service.call("get_state", json!({}));
        let position = opacity_point(cx, 80.);
        cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
        wait_for(cx, &editor, "first inline text preview", |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["editingTextStyle"]["opacity"] == 80)
        });
        let ink = std::env::var_os("CUTBOARD_CAPTURE_DIR")
            .map(|_| preview_ink(cx, [495., 275., 260., 60.], theme == "dark"));
        let position = opacity_point(cx, 20.);
        cx.simulate_mouse_move(position, MouseButton::Left, Modifiers::none());
        wait_for(cx, &editor, "live inline text opacity", |editor| {
            editor.snapshot.as_ref().is_some_and(|s| {
                s.ui["opacityPreview"]["opacity"] == 20 && s.ui["editingTextStyle"]["opacity"] == 20
            })
        });
        assert_eq!(
            cx.read_entity(&editor, |editor, _| match &editor.dialog {
                Some(Dialog::Text { input, .. }) => input.entity_id(),
                _ => panic!("Preview replaced the text editor"),
            }),
            original_input
        );
        let during = service.call("get_state", json!({}));
        for key in ["document", "dirty", "canUndo", "canRedo"] {
            assert_eq!(during[key], canonical[key], "Inline preview changed {key}");
        }
        assert_eq!(
            during["ui"]["textSessionId"],
            canonical["ui"]["textSessionId"]
        );
        assert_eq!(during["ui"]["textCaret"], canonical["ui"]["textCaret"]);
        assert_eq!(
            during["ui"]["textSelection"],
            canonical["ui"]["textSelection"]
        );
        if let Some(ink) = ink {
            assert!(
                preview_ink(cx, [495., 275., 260., 60.], theme == "dark") < ink * 80 / 100,
                "Inline glyph pixels did not preview opacity"
            );
        }
        capture(cx, &format!("inline-opacity-{theme}"));
        cx.simulate_keystrokes("escape");
        cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
        wait_for(cx, &editor, "inline opacity preview cancelled", |editor| {
            editor.snapshot.as_ref().is_some_and(|s| {
                s.ui["opacityPreview"].is_null() && s.ui["editingTextStyle"]["opacity"] == 100
            })
        });
    }
    let position = opacity_point(cx, 40.);
    cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "inline opacity committed", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == "text" && element["opacity"] == 40)
    });
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "inline edit finished", |editor| {
        editor.dialog.is_none()
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "one undo restores inline opacity", |editor| {
        editor
            .elements()
            .any(|element| element["id"] == "text" && element["opacity"] == 100)
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}
