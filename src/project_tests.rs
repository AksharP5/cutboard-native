use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};

fn click(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
    draw(cx, editor);
    let bounds = cx.debug_bounds(selector).expect("Missing project control");
    cx.simulate_click(bounds.center(), Modifiers::none());
    draw(cx, editor);
}

#[test]
fn native_local_pages_preserve_the_drawing_and_cancel_creation_before_writing() {
    let service = Service::start();
    service.call(
        "add_text",
        json!({"text":"Keep this drawing","x":500,"y":300}),
    );
    for index in 0..26 {
        service.call(
            "page_create",
            json!({"path":service.directory.join(format!("Page {index:02}.excalidraw"))}),
        );
    }
    let platform = gpui_platform::current_platform(true);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            TestDispatcher::new(611),
            Some("local_project_pages"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            TestDispatcher::new(611),
            Some("local_project_pages"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(956.), px(900.)));
    wait_for(cx, &editor, "connected local drawing", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|snapshot| snapshot.ui["width"] == 956 && snapshot.ui["height"] == 900)
            && editor.pending_viewport.get().is_none()
    });
    let before = service.call("get_state", json!({}));

    click(cx, &editor, "pages");
    wait_for(cx, &editor, "local page listing", |editor| {
        editor.projects.open && !editor.projects.busy
    });
    assert!(cx.debug_bounds("project-panel").is_some());
    assert!(cx.debug_bounds("new-page").is_some());
    let panel = cx.debug_bounds("project-panel").unwrap();
    let first = cx.debug_bounds("project-page:0").unwrap();
    let footer = cx.debug_bounds("new-page").unwrap();
    assert!(panel.contains(&first.center()));
    assert!(!panel.contains(&footer.center()));
    cx.simulate_event(ScrollWheelEvent {
        position: first.center(),
        delta: gpui::ScrollDelta::Pixels(point(px(0.), px(-10_000.))),
        ..Default::default()
    });
    draw(cx, &editor);
    let exposed_footer = cx.debug_bounds("new-page").unwrap();
    assert!(
        panel.contains(&exposed_footer.center()),
        "Wheel over a page did not reveal creation controls"
    );
    cx.simulate_event(ScrollWheelEvent {
        position: exposed_footer.center(),
        delta: gpui::ScrollDelta::Pixels(point(px(0.), px(10_000.))),
        ..Default::default()
    });
    draw(cx, &editor);
    assert!(panel.contains(&cx.debug_bounds("project-page:0").unwrap().center()));
    let after_scroll = service.call("get_state", json!({}));
    for key in ["document", "revision", "dirty", "canUndo", "canRedo"] {
        assert_eq!(
            after_scroll[key], before[key],
            "Page-list wheel changed {key}"
        );
    }
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        std::fs::create_dir_all(&directory).unwrap();
        cx.update(|window, _| window.render_to_image().unwrap())
            .save(PathBuf::from(directory).join("local-project-pages.png"))
            .unwrap();
    }
    cx.simulate_keystrokes("escape");
    draw(cx, &editor);
    assert!(cx.debug_bounds("project-panel").is_none());
    let after_list = service.call("get_state", json!({}));
    for key in ["document", "dirty", "canUndo", "canRedo"] {
        assert_eq!(
            after_list[key], before[key],
            "Project listing changed {key}"
        );
    }

    click(cx, &editor, "pages");
    assert!(cx.debug_bounds("project-panel").is_some());
    click(cx, &editor, "rectangle");
    assert!(cx.debug_bounds("project-panel").is_none());
    let before = service.call("get_state", json!({}));
    for key in ["elements", "files"] {
        assert_eq!(before["document"][key], after_list["document"][key]);
    }
    for key in ["dirty", "canUndo", "canRedo"] {
        assert_eq!(before[key], after_list[key]);
    }

    let page = service.directory.join("New page.excalidraw");
    click(cx, &editor, "menu");
    click(cx, &editor, "new-drawing");
    assert!(cx.did_prompt_for_new_path());
    cx.simulate_new_path_selection(|_| Some(service.directory.join("New page")));
    wait_for(
        cx,
        &editor,
        "new page save guard",
        |editor| matches!(&editor.dialog, Some(Dialog::Unsaved(PendingAction::NewPage(path))) if path == &page),
    );
    assert!(!page.exists());
    click(cx, &editor, "unsaved-cancel");
    assert!(!page.exists());

    let project = service.directory.join("New project");
    cx.update(|_, cx| {
        editor.update(cx, |editor, cx| {
            editor.request_pending(PendingAction::NewProject(project.clone()), cx)
        })
    });
    wait_for(
        cx,
        &editor,
        "new project save guard",
        |editor| matches!(&editor.dialog, Some(Dialog::Unsaved(PendingAction::NewProject(path))) if path == &project),
    );
    assert!(!project.exists());
    click(cx, &editor, "unsaved-cancel");
    assert!(!project.exists());
    let after = service.call("get_state", json!({}));
    for key in ["document", "dirty", "canUndo", "canRedo", "filePath"] {
        assert_eq!(after[key], before[key], "Cancelled creation changed {key}");
    }

    service.call("save", json!({}));
    wait_for(cx, &editor, "saved before page opens", |editor| {
        editor
            .snapshot
            .as_ref()
            .is_some_and(|snapshot| !snapshot.dirty)
    });
    service.call(
        "add_text",
        json!({"text":"Edited while the next page opens","x":500,"y":400}),
    );
    let during_open = service.call("get_state", json!({}));
    assert_eq!(during_open["dirty"], true);
    cx.update(|_, cx| editor.update(cx, |editor, cx| editor.document_opened(Ok(()), cx)));
    wait_for(
        cx,
        &editor,
        "page readiness rechecks unsaved edits",
        |editor| matches!(editor.dialog, Some(Dialog::Unsaved(PendingAction::Close))),
    );
    click(cx, &editor, "unsaved-cancel");
    assert!(cx.debug_bounds("pages").is_some());
    let after_cancel = service.call("get_state", json!({}));
    for key in ["document", "dirty", "canUndo", "canRedo", "filePath"] {
        assert_eq!(
            after_cancel[key], during_open[key],
            "Cancelled page switch changed {key}"
        );
    }
}
