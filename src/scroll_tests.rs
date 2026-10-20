use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};

fn with_editor(
    service: &Service,
    name: &'static str,
    run: impl FnOnce(&Entity<Editor>, &mut VisualTestContext),
) {
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(606);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some(name),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(dispatcher, Some(name), platform.text_system())
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(476.), px(400.)));
    wait_for(cx, &editor, "short editor viewport", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|state| state.ui["width"] == 476 && state.ui["height"] == 400)
            && e.pending_viewport.get().is_none()
    });
    run(&editor, cx);
}

fn drawing_state(service: &Service) -> Value {
    let state = service.call("get_state", json!({}));
    json!({
        "document":state["document"], "revision":state["revision"], "dirty":state["dirty"],
        "canUndo":state["canUndo"], "canRedo":state["canRedo"], "selection":state["ui"]["selectedIds"],
        "zoom":state["ui"]["zoom"], "scrollX":state["ui"]["scrollX"], "scrollY":state["ui"]["scrollY"]
    })
}

fn capture(cx: &mut VisualTestContext, name: &str) {
    let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") else {
        return;
    };
    let directory = PathBuf::from(directory);
    std::fs::create_dir_all(&directory).unwrap();
    eprintln!("Scroll GPU capture {name}: begin");
    cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Headless GPU readback failed")
    })
    .save(directory.join(format!("{name}-476x400-gpu.png")))
    .unwrap();
    eprintln!("Scroll GPU capture {name}: complete");
}

fn wheel(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    position: Point<Pixels>,
    delta: f32,
    control: bool,
) {
    let modifiers = Modifiers {
        control,
        ..Modifiers::none()
    };
    cx.simulate_mouse_move(position, None, modifiers);
    let camera = cx.read_entity(editor, |e, _| {
        assert!(
            e.pending_viewport.get().is_none(),
            "Initial viewport must be acknowledged before testing wheel isolation"
        );
        (e.zoom, e.scroll)
    });
    cx.simulate_event(ScrollWheelEvent {
        position,
        delta: gpui::ScrollDelta::Pixels(point(px(0.), px(delta))),
        modifiers,
        ..Default::default()
    });
    cx.read_entity(editor, |e, _| {
        assert_eq!(
            (e.zoom, e.scroll),
            camera,
            "Wheel immediately changed the canvas camera"
        );
        assert!(
            e.pending_viewport.get().is_none(),
            "Panel wheel queued a canvas viewport update"
        );
    });
    cx.run_until_parked();
    draw(cx, editor);
    cx.read_entity(editor, |e, _| {
        assert_eq!(
            (e.zoom, e.scroll),
            camera,
            "Wheel changed the camera after event processing"
        );
        assert!(
            e.pending_viewport.get().is_none(),
            "Panel wheel left an unacknowledged viewport update"
        );
    });
}

fn overscroll_is_local(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    service: &Service,
    position: Point<Pixels>,
    before: &Value,
) {
    for (delta, control) in [
        (-10_000., false),
        (-10_000., true),
        (10_000., false),
        (10_000., true),
    ] {
        wheel(cx, editor, position, delta, control);
        assert_eq!(
            drawing_state(service),
            *before,
            "Panel overscroll or Ctrl+wheel reached the drawing"
        );
    }
}

#[test]
fn native_properties_wheel_over_a_button_scrolls_controls_and_never_the_canvas() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"figure","type":"rectangle","x":360,"y":240,"width":80,"height":60}]}));
    service.call("select", json!({"ids":["figure"]}));
    service.call("save", json!({}));
    with_editor(&service, "properties_wheel", |editor, cx| {
        wait_for(cx, editor, "selected figure properties", |e| {
            e.ids() == ["figure"]
        });
        let button = cx.debug_bounds("edit-property:strokeColor").unwrap();
        let lower = cx.debug_bounds("edit-property:backgroundColor").unwrap();
        let bounds = Bounds::new(point(px(16.), px(76.)), size(px(252.), px(244.)));
        assert!(
            bounds.contains(&button.center()),
            "Wheel must start over a visible property button: {button:?}"
        );
        let before = drawing_state(&service);
        wheel(cx, editor, button.center(), -160., false);
        let moved = cx.debug_bounds("edit-property:backgroundColor").unwrap();
        assert_eq!(drawing_state(&service), before);
        capture(cx, "properties-scrolled");
        overscroll_is_local(cx, editor, &service, button.center(), &before);
        assert!(
            moved.top() < lower.top() - px(20.),
            "Properties did not scroll under the button: before {lower:?}, after {moved:?}"
        );
        let exposed = cx.debug_bounds("edit-property:strokeColor").unwrap();
        assert!(bounds.contains(&exposed.center()));
        cx.simulate_click(exposed.center(), Modifiers::none());
        wait_for(
            cx,
            editor,
            "property button still opens after scrolling",
            |e| matches!(e.dialog, Some(Dialog::Color { .. })),
        );
        assert_eq!(drawing_state(&service), before);
    });
}

#[test]
fn native_chart_modal_wheel_over_a_preview_reaches_later_choices_without_canvas_changes() {
    let service = Service::start();
    service.call("save", json!({}));
    with_editor(&service, "chart_modal_wheel", |editor, cx| {
        service.call(
            "paste",
            json!({"text":"Name\tValue\nAlpha\t10\nBeta\t20\nGamma\t30"}),
        );
        wait_for(cx, editor, "chart modal choices", |e| {
            e.snapshot
                .as_ref()
                .is_some_and(|state| state.ui["chartDialog"].is_object())
        });
        editor.update(cx, |e, _| {
            e.stats = Value::Null;
            e.client.send("get_stats", json!({}));
        });
        wait_for(cx, editor, "chart previews before wheel", |e| {
            e.stats["elements"] == 0
        });
        let modal = cx.debug_bounds("chart-dialog").unwrap();
        let first = cx.debug_bounds("chart-bar").unwrap();
        let lower = cx.debug_bounds("chart-line").unwrap();
        let position = first.intersect(&modal).center();
        assert!(modal.contains(&position) && first.contains(&position));
        let before = drawing_state(&service);
        wheel(cx, editor, position, -300., false);
        let moved = cx.debug_bounds("chart-line").unwrap();
        assert_eq!(drawing_state(&service), before);
        capture(cx, "chart-modal-scrolled");
        overscroll_is_local(cx, editor, &service, position, &before);
        assert!(
            moved.top() < lower.top() - px(20.),
            "Chart choices did not scroll under the preview: before {lower:?}, after {moved:?}"
        );
    });
}

#[test]
fn native_nested_color_picker_wheel_scrolls_its_modal_without_changing_the_color() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[{"id":"figure","type":"rectangle","x":360,"y":240,"width":80,"height":60}]}));
    service.call("select", json!({"ids":["figure"]}));
    service.call("save", json!({}));
    with_editor(&service, "color_modal_wheel", |editor, cx| {
        wait_for(cx, editor, "selected figure before color dialog", |e| {
            e.ids() == ["figure"]
        });
        cx.update(|window, cx| {
            editor.update(cx, |e, cx| e.edit_property("strokeColor", window, cx))
        });
        wait_for(cx, editor, "native color picker", |e| {
            matches!(e.dialog, Some(Dialog::Color { .. }))
        });
        let body = cx.debug_bounds("dialog-content").unwrap();
        let picker = cx.debug_bounds("color-picker").unwrap();
        let plane = cx.debug_bounds("color-control-0").unwrap();
        let position = plane.intersect(&body).center();
        assert!(body.contains(&position) && plane.contains(&position));
        assert!(
            picker.size.height > body.size.height,
            "Fixture must overflow: picker {picker:?}, body {body:?}"
        );
        let before = drawing_state(&service);
        wheel(cx, editor, position, -120., false);
        let moved = cx.debug_bounds("color-picker").unwrap();
        assert_eq!(drawing_state(&service), before);
        capture(cx, "color-picker-scrolled");
        overscroll_is_local(cx, editor, &service, position, &before);
        assert!(
            moved.top() < picker.top() - px(20.),
            "Nested picker blocked modal scrolling: before {picker:?}, after {moved:?}"
        );
    });
}
