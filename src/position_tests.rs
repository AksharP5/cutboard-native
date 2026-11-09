use super::*;
use crate::native_tests::{QuitOnDrop, Service, draw, element_content, wait_for};
use crate::text_input;
use gpui::{Modifiers, TestAppContext, TestDispatcher, size};

#[test]
fn native_position_fields_move_frame_contents_with_one_undo() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"frame","type":"frame","x":400,"y":250,"width":400,"height":300,"children":[]},
        {"id":"child","type":"rectangle","x":450,"y":300,"width":100,"height":60,"customData":{"keep":"extension"}},
        {"id":"outside","type":"rectangle","x":950,"y":300,"width":100,"height":60}
    ]}));
    service.call(
        "update_elements",
        json!({"updates":[{"id":"child","fields":{"frameId":"frame"}}]}),
    );
    service.call("select", json!({"ids":["frame"]}));
    service.call("save", json!({}));
    let before = element_content(&service.call("get_scene", json!({})));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(844),
        Some("numeric_position"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(1400.)));
    wait_for(cx, &editor, "frame selected", |editor| {
        editor.ids() == ["frame"]
    });
    draw(cx, &editor);
    let advanced = cx.debug_bounds("properties-advanced").unwrap().center();
    cx.simulate_click(advanced, Modifiers::none());
    wait_for(cx, &editor, "advanced properties opened", |editor| {
        editor.interface("inspectorOpen")
    });
    for (key, selector, original, next, child) in [
        ("x", "edit-property:x", "400", "500", 550),
        ("y", "edit-property:y", "250", "350", 400),
    ] {
        draw(cx, &editor);
        let field = cx.debug_bounds(selector).unwrap().center();
        cx.simulate_click(field, Modifiers::none());
        wait_for(
            cx,
            &editor,
            "position dialog",
            |editor| matches!(&editor.dialog, Some(crate::Dialog::Property { key: field, .. }) if field == key),
        );
        cx.read_entity(&editor, |editor, cx| {
            let Some(crate::Dialog::Property { input, .. }) = &editor.dialog else {
                unreachable!()
            };
            assert_eq!(input.read(cx).content.as_ref(), original);
        });
        draw(cx, &editor);
        cx.simulate_keystrokes("ctrl-a");
        cx.simulate_input(next);
        cx.simulate_keystrokes("enter");
        wait_for(cx, &editor, "frame position committed", |editor| {
            editor.error.is_some()
                || editor.dialog.is_none()
                    && editor
                        .elements()
                        .any(|el| el["id"] == "frame" && el[key] == next.parse::<i64>().unwrap())
        });
        assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
        let moved = service.call("get_scene", json!({}));
        let moved_content = element_content(&moved);
        let elements = moved["elements"].as_array().unwrap();
        assert_eq!(
            elements.iter().find(|el| el["id"] == "child").unwrap()[key],
            child
        );
        assert_eq!(
            elements.iter().find(|el| el["id"] == "child").unwrap()["customData"],
            json!({"keep":"extension"})
        );
        assert_eq!(
            elements.iter().find(|el| el["id"] == "outside").unwrap()[key],
            if key == "x" { 950 } else { 300 }
        );
        service.call("undo", json!({}));
        wait_for(cx, &editor, "position undone", |editor| {
            !editor.snapshot.as_ref().unwrap().dirty
        });
        assert_eq!(
            element_content(&service.call("get_scene", json!({}))),
            before
        );
        service.call("redo", json!({}));
        wait_for(cx, &editor, "position redone", |editor| {
            editor.snapshot.as_ref().unwrap().dirty
        });
        assert_eq!(
            element_content(&service.call("get_scene", json!({}))),
            moved_content
        );
        service.call("undo", json!({}));
        wait_for(cx, &editor, "frame restored for next field", |editor| {
            !editor.snapshot.as_ref().unwrap().dirty
        });
    }

    service.call(
        "update_elements",
        json!({"updates":[{"id":"outside","fields":{"angle":std::f64::consts::FRAC_PI_2}}]}),
    );
    service.call("select", json!({"ids":["outside"]}));
    wait_for(cx, &editor, "rotated element selected", |editor| {
        editor.ids() == ["outside"]
    });
    draw(cx, &editor);
    let field = cx.debug_bounds("edit-property:x").unwrap().center();
    cx.simulate_click(field, Modifiers::none());
    wait_for(cx, &editor, "rotated position dialog", |editor| {
        matches!(&editor.dialog, Some(crate::Dialog::Property { .. }))
    });
    cx.read_entity(&editor, |editor, cx| {
        let Some(crate::Dialog::Property { input, .. }) = &editor.dialog else {
            unreachable!()
        };
        assert_eq!(input.read(cx).content.as_ref(), "1030");
    });
    draw(cx, &editor);
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("1000");
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "rotated corner moved", |editor| {
        editor.error.is_some()
            || editor.dialog.is_none()
                && editor.snapshot.as_ref().unwrap().ui["inspectorPosition"]["x"] == 1000
    });
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
    let scene = service.call("get_scene", json!({}));
    let outside = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|el| el["id"] == "outside")
        .unwrap();
    assert!((outside["x"].as_f64().unwrap() - 920.).abs() < 1e-9);

    service.call("select", json!({"ids":["frame","child"]}));
    wait_for(cx, &editor, "frame and child selected", |editor| {
        editor.ids().len() == 2
    });
    draw(cx, &editor);
    assert!(cx.debug_bounds("edit-property:x").is_none());
    assert!(cx.debug_bounds("edit-property:y").is_none());
}
