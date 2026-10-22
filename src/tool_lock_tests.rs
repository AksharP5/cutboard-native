use super::native_tests::{QuitOnDrop, Service, click, draw, wait_for};
use super::*;
use gpui::{AppContext, Modifiers, TestAppContext, TestDispatcher};

fn capture(cx: &mut gpui::VisualTestContext, editor: &gpui::Entity<Editor>, name: &str) {
    let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") else {
        return;
    };
    std::fs::create_dir_all(&directory).unwrap();
    draw(cx, editor);
    cx.update(|window, _| window.render_to_image().unwrap())
        .save(PathBuf::from(directory).join(format!("{name}.png")))
        .unwrap();
}

#[test]
fn native_q_and_toolbar_lock_repeat_drawing_then_restore_selection_without_extra_undo() {
    let service = Service::start();
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(81),
        Some("native_tool_lock"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "saved empty scene", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| !state.dirty && !state.can_undo)
    });
    cx.simulate_keystrokes("r");
    wait_for(cx, &editor, "rectangle tool", |editor| {
        editor.tool() == "rectangle"
    });
    cx.simulate_keystrokes("q");
    wait_for(cx, &editor, "keyboard tool lock", |editor| {
        editor.tool() == "rectangle" && editor.interface("toolLocked")
    });
    let state = service.call("get_state", json!({}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canUndo"], false);
    for (index, x) in [420., 560.].into_iter().enumerate() {
        let start = point(px(x), px(300.));
        let end = point(px(x + 80.), px(360.));
        cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
        cx.simulate_mouse_move(end, MouseButton::Left, Modifiers::none());
        cx.simulate_mouse_up(end, MouseButton::Left, Modifiers::none());
        wait_for(cx, &editor, "locked repeated drawing", |editor| {
            editor.elements().count() == index + 1
                && editor.tool() == "rectangle"
                && editor.ids().is_empty()
        });
    }
    cx.simulate_keystrokes("q");
    wait_for(cx, &editor, "unlock returns to selection", |editor| {
        editor.tool() == "selection" && !editor.interface("toolLocked")
    });
    for count in [1, 0] {
        cx.simulate_keystrokes("ctrl-z");
        wait_for(cx, &editor, "one undo per drawing", |editor| {
            editor.elements().count() == count
        });
    }
    cx.simulate_keystrokes("r");
    wait_for(cx, &editor, "rectangle for toolbar lock", |editor| {
        editor.tool() == "rectangle"
    });
    draw(cx, &editor);
    let lock = cx.debug_bounds("tool-lock").unwrap().center();
    cx.simulate_click(lock, Modifiers::none());
    wait_for(cx, &editor, "toolbar locks rectangle", |editor| {
        editor.tool() == "rectangle" && editor.interface("toolLocked")
    });
    draw(cx, &editor);
    let lock = cx.debug_bounds("tool-lock").unwrap().center();
    cx.simulate_click(lock, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "toolbar unlock returns to selection",
        |editor| editor.tool() == "selection" && !editor.interface("toolLocked"),
    );
    let state = service.call("get_state", json!({}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canUndo"], false);
    assert_eq!(state["canRedo"], true);
    cx.simulate_keystrokes("ctrl-shift-z");
    wait_for(cx, &editor, "tool toggles retain drawing redo", |editor| {
        editor.elements().count() == 1
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_temporary_tool_shortcuts_return_to_previous_and_toolbar_choices_are_idempotent() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[{"type":"rectangle","x":400,"y":300,"width":80,"height":60}]}),
    );
    service.call("undo", json!({}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(82);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("native_tool_toggle"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("native_tool_toggle"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1920.), px(1080.)));
    wait_for(cx, &editor, "saved empty scene", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| !state.dirty)
    });
    cx.simulate_keystrokes("r");
    wait_for(cx, &editor, "rectangle tool", |editor| {
        editor.tool() == "rectangle"
    });
    for (key, tool) in [("h", "hand"), ("e", "eraser")] {
        cx.simulate_keystrokes(key);
        wait_for(cx, &editor, "temporary tool", |editor| {
            editor.tool() == tool
        });
        cx.simulate_keystrokes(key);
        wait_for(cx, &editor, "previous rectangle tool", |editor| {
            editor.tool() == "rectangle"
        });
    }
    draw(cx, &editor);
    let hand = cx.debug_bounds("hand").unwrap().center();
    cx.simulate_click(hand, Modifiers::none());
    wait_for(cx, &editor, "toolbar hand", |editor| {
        editor.tool() == "hand"
    });
    draw(cx, &editor);
    let hand = cx.debug_bounds("hand").unwrap().center();
    cx.simulate_click(hand, Modifiers::none());
    cx.simulate_keystrokes("h");
    wait_for(
        cx,
        &editor,
        "keyboard restores tool after repeated toolbar choice",
        |editor| editor.tool() == "rectangle",
    );
    draw(cx, &editor);
    let selection = cx.debug_bounds("selection").unwrap().center();
    cx.simulate_click(selection, Modifiers::none());
    wait_for(cx, &editor, "toolbar selects the pointer", |editor| {
        editor.tool() == "selection"
    });
    cx.simulate_keystrokes("v");
    wait_for(
        cx,
        &editor,
        "pointer shortcut remains selection",
        |editor| editor.tool() == "selection",
    );
    draw(cx, &editor);
    let selection = cx.debug_bounds("selection").unwrap().center();
    cx.simulate_click(selection, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "selected pointer click activates lasso",
        |editor| editor.tool() == "lasso",
    );
    capture(cx, &editor, "selected-pointer-lasso");
    cx.simulate_keystrokes("v");
    wait_for(
        cx,
        &editor,
        "pointer shortcut returns from lasso",
        |editor| editor.tool() == "selection",
    );
    click(cx, &editor, "menu");
    assert!(cx.read_entity(&editor, |editor, _| editor.menu));
    click(cx, &editor, "more-tools");
    wait_for(
        cx,
        &editor,
        "More tools dismisses the main menu",
        |editor| editor.more_tools && !editor.menu,
    );
    capture(cx, &editor, "more-tools-after-main-menu");
    click(cx, &editor, "menu");
    wait_for(cx, &editor, "main menu dismisses More tools", |editor| {
        editor.menu && !editor.more_tools
    });
    click(cx, &editor, "menu");
    assert!(!cx.read_entity(&editor, |editor, _| editor.menu));
    let state = service.call("get_state", json!({}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canUndo"], false);
    assert_eq!(state["canRedo"], true);
    cx.simulate_keystrokes("ctrl-shift-z");
    wait_for(
        cx,
        &editor,
        "temporary tool choices retain drawing redo",
        |editor| editor.elements().count() == 1,
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_repeated_arrow_and_bucket_shortcuts_change_the_next_drawing_without_extra_undo() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"outline","type":"rectangle","x":420,"y":300,"width":180,"height":120,"backgroundColor":"transparent"}]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(83),
        Some("native_tool_styles"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "saved outline", |editor| {
        editor.elements().count() == 1 && editor.snapshot.as_ref().is_some_and(|state| !state.dirty)
    });
    cx.simulate_keystrokes("a");
    wait_for(cx, &editor, "arrow tool", |editor| editor.tool() == "arrow");
    cx.simulate_keystrokes("a");
    wait_for(cx, &editor, "elbow arrow default", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["style"]["arrowType"] == "elbow")
    });
    let start = point(px(700.), px(450.));
    let end = point(px(850.), px(550.));
    cx.simulate_mouse_down(start, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(end, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(end, MouseButton::Left, Modifiers::none());
    wait_for(cx, &editor, "new elbow arrow", |editor| {
        editor.elements().count() == 2
    });
    let scene = service.call("get_scene", json!({"type":"arrow"}));
    assert_eq!(scene["elements"][0]["elbowed"], true);
    cx.simulate_keystrokes("ctrl-z");
    wait_for(cx, &editor, "arrow undo", |editor| {
        editor.elements().count() == 1
    });
    cx.simulate_keystrokes("b");
    wait_for(cx, &editor, "bucket tool", |editor| {
        editor.tool() == "bucketfill"
    });
    cx.simulate_keystrokes("b");
    wait_for(cx, &editor, "cycled bucket color", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|state| state.ui["style"]["backgroundColor"] == "#a5d8ff")
    });
    let state = service.call("get_state", json!({}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canRedo"], true);
    cx.simulate_click(point(px(500.), px(350.)), Modifiers::none());
    wait_for(cx, &editor, "blue bucket fill", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| {
            state.document["elements"]
                .as_array()
                .is_some_and(|elements| {
                    elements.iter().any(|element| {
                        element["isDeleted"] == false && element["backgroundColor"] == "#a5d8ff"
                    })
                })
        })
    });
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one fill undo restores saved outline",
        |editor| {
            editor.snapshot.as_ref().is_some_and(|state| {
                !state.dirty
                    && editor.elements().count() == 1
                    && state.document["elements"]
                        .as_array()
                        .is_some_and(|elements| {
                            elements.iter().any(|element| {
                                element["id"] == "outline"
                                    && element["backgroundColor"] == "transparent"
                            })
                        })
            })
        },
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}
