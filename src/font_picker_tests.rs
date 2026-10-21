use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};

fn click(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
    draw(cx, editor);
    let point = cx
        .debug_bounds(selector)
        .unwrap_or_else(|| panic!("Missing {selector}"))
        .center();
    cx.simulate_click(point, Modifiers::none());
}

pub(super) fn catalog_ready(cx: &mut VisualTestContext, editor: &Entity<Editor>) {
    let start = std::time::Instant::now();
    loop {
        cx.run_until_parked();
        draw(cx, editor);
        if cx.debug_bounds("font-row-7").is_some() {
            return;
        }
        assert!(
            start.elapsed().as_secs() < 10,
            "Font catalog was not rendered"
        );
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

#[test]
fn native_font_picker_search_preserves_text_and_source_preferences() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"text","type":"text","x":440,"y":300,"text":"Caret survives","fontFamily":5}]}));
    service.call("save", json!({}));
    let original = service.call("get_scene", json!({}))["elements"].clone();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(134),
        Some("font_picker"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(956.), px(800.)));
    wait_for(cx, &editor, "font fixture", |editor| {
        editor.ids() == ["text"]
    });
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "font text session", |editor| {
        matches!(editor.dialog, Some(Dialog::Text { .. }))
    });
    let (input, lease) = cx.read_entity(&editor, |editor, _| match &editor.dialog {
        Some(Dialog::Text {
            input, session_id, ..
        }) => (input.clone(), session_id.clone()),
        _ => unreachable!(),
    });
    cx.simulate_keystrokes("home right right");
    click(cx, &editor, "font-picker-trigger");
    catalog_ready(cx, &editor);
    cx.simulate_input("  lILita  ");
    wait_for(
        cx,
        &editor,
        "source trimmed font search previews first result",
        |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["fontPreview"]["fontFamily"] == 7)
        },
    );
    draw(cx, &editor);
    assert!(cx.debug_bounds("font-row-7").is_some());
    assert!(cx.debug_bounds("font-row-6").is_none());
    cx.simulate_keystrokes("tab shift-tab");
    assert!(cx.update(|window, cx| {
        editor
            .read(cx)
            .font_picker
            .input
            .as_ref()
            .unwrap()
            .focus_handle(cx)
            .is_focused(window)
    }));
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("no matching font");
    cx.run_until_parked();
    draw(cx, &editor);
    cx.simulate_keystrokes("tab shift-tab enter");
    assert!(cx.update(|window, cx| {
        editor
            .read(cx)
            .font_picker
            .input
            .as_ref()
            .unwrap()
            .focus_handle(cx)
            .is_focused(window)
    }));
    assert!(cx.read_entity(&editor, |editor, _| editor.font_picker.open));
    assert_eq!(service.call("get_scene", json!({}))["elements"], original);
    assert!(cx.read_entity(&editor, |editor, _| matches!(&editor.dialog, Some(Dialog::Text { input: current, session_id, .. }) if current == &input && session_id == &lease)));
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "font close clears preview", |editor| {
        !editor.font_picker.open
            && editor
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["fontPreview"].is_null())
    });
    assert!(cx.update(|window, cx| input.read(cx).focus_handle(cx).is_focused(window)));
    cx.simulate_input("Z");
    cx.simulate_keystrokes("ctrl-enter");
    wait_for(cx, &editor, "retained font-search caret", |editor| {
        editor
            .elements()
            .any(|element| element["originalText"] == "CaZret survives")
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "search preserved content redo", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| !state.dirty && state.can_redo)
    });
    let original = service.call("get_scene", json!({}))["elements"].clone();
    cx.simulate_keystrokes("shift-f");
    catalog_ready(cx, &editor);
    let before = service.call("get_state", json!({}));
    let row = cx.debug_bounds("font-row-7").unwrap().center();
    let slot_bounds = cx.debug_bounds("property:fontFamily:6").unwrap();
    let slot = point(slot_bounds.center().x, slot_bounds.top() - px(8.));
    cx.simulate_mouse_down(row, MouseButton::Left, Modifiers::none());
    std::thread::sleep(std::time::Duration::from_millis(120));
    cx.simulate_mouse_move(slot, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(slot, MouseButton::Left, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "source font row pins without applying",
        |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["fontTopPicks"]["picks"] == json!([5, 7, 8]))
        },
    );
    assert_eq!(service.call("get_scene", json!({}))["elements"], original);
    let after = service.call("get_state", json!({}));
    assert_eq!(before["canUndo"], after["canUndo"]);
    assert_eq!(before["canRedo"], after["canRedo"]);
    assert_eq!(before["ui"]["style"], after["ui"]["style"]);
    draw(cx, &editor);
    let drag = |cx: &mut VisualTestContext, from: &'static str, to: &'static str| {
        draw(cx, &editor);
        let start = cx.debug_bounds(from).unwrap().center();
        let end = cx.debug_bounds(to).unwrap().center();
        cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
        std::thread::sleep(std::time::Duration::from_millis(120));
        cx.simulate_mouse_move(end, MouseButton::Left, Modifiers::none());
        cx.simulate_mouse_up(end, MouseButton::Left, Modifiers::none());
        cx.run_until_parked();
    };
    drag(cx, "font-row-7", "property:fontFamily:5");
    assert_eq!(
        service.call("get_state", json!({}))["ui"]["fontTopPicks"]["picks"],
        json!([5, 7, 8])
    );
    drag(cx, "property:fontFamily:5", "property:fontFamily:8");
    wait_for(cx, &editor, "source top-pick reorder", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["fontTopPicks"]["picks"] == json!([7, 8, 5]))
    });
    cx.simulate_keystrokes("down down enter");
    wait_for(
        cx,
        &editor,
        "Enter after drag applies the highlighted font",
        |editor| {
            !editor.font_picker.open
                && editor
                    .elements()
                    .any(|element| element["id"] == "text" && element["fontFamily"] == 7)
        },
    );
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "font undo preserves top-pick preferences",
        |editor| {
            editor.snapshot.as_ref().is_some_and(|state| {
                !state.dirty && state.ui["fontTopPicks"]["picks"] == json!([7, 8, 5])
            })
        },
    );
    let original = service.call("get_scene", json!({}))["elements"].clone();
    click(cx, &editor, "font-picker-trigger");
    catalog_ready(cx, &editor);
    click(cx, &editor, "font-reset");
    wait_for(cx, &editor, "reset source top picks", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| {
            state.ui["fontTopPicks"]["picks"] == json!([5, 6, 8])
                && state.ui["fontTopPicks"]["customized"] == false
        })
    });
    draw(cx, &editor);
    let from = cx.debug_bounds("property:fontFamily:5").unwrap().center();
    let to = cx.debug_bounds("property:fontFamily:8").unwrap().center();
    cx.simulate_mouse_down(from, MouseButton::Left, Modifiers::none());
    service.call("set_font_top_picks", json!({"fontFamilies":[7,6,8]}));
    wait_for(
        cx,
        &editor,
        "foreign top-pick update during drag",
        |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["fontTopPicks"]["picks"] == json!([7, 6, 8]))
        },
    );
    std::thread::sleep(std::time::Duration::from_millis(120));
    cx.simulate_mouse_move(to, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(to, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "reorder uses latest source picks", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["fontTopPicks"]["picks"] == json!([6, 8, 7]))
    });
    click(cx, &editor, "font-reset");
    wait_for(cx, &editor, "reset foreign reorder", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["fontTopPicks"]["customized"] == false)
    });
    draw(cx, &editor);
    let row = cx.debug_bounds("font-row-7").unwrap().center();
    cx.simulate_mouse_down(row, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(
        row + point(px(16.), px(0.)),
        MouseButton::Left,
        Modifiers::none(),
    );
    cx.run_until_parked();
    cx.executor()
        .advance_clock(std::time::Duration::from_millis(110));
    cx.run_until_parked();
    cx.simulate_keystrokes("escape");
    assert!(
        cx.read_entity(&editor, |editor, _| editor.font_picker.open),
        "Escape cancels an activated drag before closing the popup"
    );
    cx.simulate_mouse_up(row, MouseButton::Left, Modifiers::none());
    cx.run_until_parked();
    assert_eq!(service.call("get_scene", json!({}))["elements"], original);
    assert_eq!(
        service.call("get_state", json!({}))["ui"]["fontTopPicks"]["picks"],
        json!([5, 6, 8])
    );
    cx.simulate_keystrokes("escape");
    assert!(!cx.read_entity(&editor, |editor, _| editor.font_picker.open));
    cx.simulate_keystrokes("ctrl-f");
    wait_for(cx, &editor, "drawing search opens", |editor| {
        editor.search_input.is_some()
    });
    let search = cx.read_entity(&editor, |editor, _| {
        editor.search_input.as_ref().unwrap().clone()
    });
    cx.update(|window, cx| search.focus_handle(cx).focus(window, cx));
    cx.simulate_keystrokes("shift-f");
    cx.run_until_parked();
    assert!(!cx.read_entity(&editor, |editor, _| editor.font_picker.open));
    assert_eq!(
        cx.read_entity(&search, |input, _| input.content.to_string()),
        "F"
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
#[ignore = "Requires a headless GPU renderer"]
fn native_font_picker_gpu_fits_narrow_light_and_dark() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"legacy","type":"text","x":400,"y":300,"text":"Scene font sample","fontFamily":1}]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(135),
        Some("font_picker_gpu"),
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
    wait_for(cx, &editor, "legacy font fixture", |editor| {
        editor.ids() == ["legacy"]
    });
    for (width, height, theme) in [
        (956., 700., "light"),
        (640., 650., "dark"),
        (480., 600., "light"),
    ] {
        cx.simulate_resize(size(px(width), px(height)));
        service.call("set_viewport", json!({"theme":theme}));
        wait_for(cx, &editor, "picker theme", |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["theme"] == theme)
        });
        cx.simulate_keystrokes("shift-f");
        catalog_ready(cx, &editor);
        let bounds = cx.debug_bounds("font-picker").unwrap();
        assert!(cx.debug_bounds("font-old-1").is_some());
        assert!(f32::from(bounds.left()) >= 0. && f32::from(bounds.right()) <= width);
        assert!(
            f32::from(bounds.top()) >= 0. && f32::from(bounds.bottom()) <= height,
            "Picker overflows {width}x{height}: {bounds:?}"
        );
        for selector in [
            "font-row-1",
            "font-row-5",
            "font-row-6",
            "font-row-7",
            "font-row-8",
        ] {
            let row = cx.debug_bounds(selector).unwrap();
            assert!(bounds.contains(&row.center()));
        }
        let image = cx.update(|window, _| window.render_to_image().unwrap());
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            let directory = PathBuf::from(directory);
            std::fs::create_dir_all(&directory).unwrap();
            image
                .save(directory.join(format!("font-picker-{width}-{theme}.png")))
                .unwrap();
        }
        cx.simulate_keystrokes("escape");
        wait_for(cx, &editor, "close font picker capture", |editor| {
            !editor.font_picker.open
        });
    }
    assert!(cx.read_entity(
        &editor,
        |editor, _| !editor.snapshot.as_ref().unwrap().dirty && editor.error.is_none()
    ));
}
