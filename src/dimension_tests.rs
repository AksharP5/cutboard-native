use super::*;
use crate::native_tests::{QuitOnDrop, Service, draw, element_content, wait_for};
use crate::text_input;
use gpui::{Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext, size};
use std::path::PathBuf;

fn edit_dimension(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    key: &'static str,
    displayed: &str,
    value: &str,
) {
    draw(cx, editor);
    let selector = match key {
        "width" => "edit-property:width",
        "height" => "edit-property:height",
        _ => panic!("Unexpected size field {key}"),
    };
    let bounds = cx.debug_bounds(selector).expect("Missing size input");
    cx.simulate_click(bounds.center(), Modifiers::none());
    wait_for(
        cx,
        editor,
        "dimension dialog",
        |editor| matches!(&editor.dialog, Some(crate::Dialog::Property { key: field, .. }) if field == key),
    );
    cx.read_entity(editor, |editor, cx| {
        let Some(crate::Dialog::Property { input, .. }) = &editor.dialog else {
            unreachable!()
        };
        assert_eq!(input.read(cx).content.as_ref(), displayed);
    });
    draw(cx, editor);
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input(value);
    cx.simulate_keystrokes("enter");
    wait_for(cx, editor, "dimension input submitted", |editor| {
        editor.error.is_some() || editor.dialog.is_none()
    });
    assert!(cx.read_entity(editor, |editor, _| editor.error.is_none()));
}

#[test]
fn native_size_inputs_preserve_rotated_anchor_image_ratio_and_group_geometry() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"rotated","type":"rectangle","x":500,"y":250,"width":100,"height":60,"angle":std::f64::consts::FRAC_PI_2,"roughness":0,"customData":{"keep":"extension"}},
        {"id":"first","type":"rectangle","x":500,"y":550,"width":80,"height":60,"groupIds":["pair"],"roughness":0},
        {"id":"second","type":"rectangle","x":640,"y":570,"width":80,"height":60,"groupIds":["pair"],"roughness":0}
    ]}));
    let image_path = service.directory.join("ratio.png");
    image::RgbaImage::from_pixel(8, 4, image::Rgba([0, 170, 255, 255]))
        .save(&image_path)
        .unwrap();
    let image_id = service.call(
        "add_image",
        json!({"path":image_path,"x":900,"y":300,"width":100}),
    )["ids"][0]
        .as_str()
        .unwrap()
        .to_owned();
    service.call("select", json!({"ids":["rotated"]}));
    service.call("save", json!({}));
    let before = element_content(&service.call("get_scene", json!({})));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(846);
    let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("numeric_size"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            crate::assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("numeric_size"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(1400.)));
    wait_for(cx, &editor, "rotated rectangle selected", |editor| {
        editor.ids() == ["rotated"]
    });
    draw(cx, &editor);
    let advanced = cx.debug_bounds("properties-advanced").unwrap().center();
    cx.simulate_click(advanced, Modifiers::none());
    wait_for(cx, &editor, "advanced size fields opened", |editor| {
        editor.interface("inspectorOpen")
    });
    for (key, displayed, value, x, y) in [
        ("width", "100", "200", 450., 300.),
        ("height", "60", "120", 470., 220.),
    ] {
        edit_dimension(cx, &editor, key, displayed, value);
        wait_for(cx, &editor, "source rotated resize", |editor| {
            editor.elements().any(|element| {
                element["id"] == "rotated" && element[key].as_f64() == value.parse().ok()
            })
        });
        let scene = service.call("get_scene", json!({}));
        let shape = scene["elements"]
            .as_array()
            .unwrap()
            .iter()
            .find(|el| el["id"] == "rotated")
            .unwrap();
        assert!((shape["x"].as_f64().unwrap() - x).abs() < 1e-9);
        assert!((shape["y"].as_f64().unwrap() - y).abs() < 1e-9);
        assert_eq!(shape["customData"]["keep"], "extension");
        let resized = element_content(&scene);
        service.call("undo", json!({}));
        wait_for(cx, &editor, "one undo restores size", |editor| {
            !editor.snapshot.as_ref().unwrap().dirty
        });
        assert_eq!(
            element_content(&service.call("get_scene", json!({}))),
            before
        );
        service.call("redo", json!({}));
        wait_for(cx, &editor, "one redo restores size", |editor| {
            editor.snapshot.as_ref().unwrap().dirty
        });
        assert_eq!(
            element_content(&service.call("get_scene", json!({}))),
            resized
        );
        service.call("undo", json!({}));
        wait_for(cx, &editor, "size reset for next input", |editor| {
            !editor.snapshot.as_ref().unwrap().dirty
        });
    }
    service.call("select", json!({"ids":[image_id]}));
    wait_for(cx, &editor, "image selected", |editor| {
        editor.ids() == [image_id.as_str()]
    });
    edit_dimension(cx, &editor, "width", "100", "200");
    wait_for(cx, &editor, "source image ratio", |editor| {
        editor.elements().any(|element| {
            element["id"] == image_id && element["width"] == 200 && element["height"] == 100
        })
    });
    service.call("undo", json!({}));
    wait_for(cx, &editor, "image resize undone", |editor| {
        !editor.snapshot.as_ref().unwrap().dirty
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        before
    );

    service.call("select", json!({"ids":["first","second"]}));
    wait_for(cx, &editor, "group selected", |editor| {
        editor.ids().len() == 2
    });
    edit_dimension(cx, &editor, "width", "220", "440");
    wait_for(cx, &editor, "source group dimensions", |editor| {
        editor.snapshot.as_ref().unwrap().ui["inspectorPosition"]["width"] == 440
    });
    let grouped = service.call("get_scene", json!({}));
    let elements = grouped["elements"].as_array().unwrap();
    for (id, x, y) in [("first", 500., 550.), ("second", 780., 590.)] {
        let element = elements.iter().find(|element| element["id"] == id).unwrap();
        assert_eq!(element["width"].as_f64(), Some(160.));
        assert_eq!(element["height"].as_f64(), Some(120.));
        assert_eq!(element["x"].as_f64(), Some(x));
        assert_eq!(element["y"].as_f64(), Some(y));
    }
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        std::fs::create_dir_all(&directory).unwrap();
        for theme in ["light", "dark"] {
            service.call("set_viewport", json!({"theme":theme}));
            wait_for(cx, &editor, "size capture theme", |editor| {
                editor.snapshot.as_ref().unwrap().ui["theme"] == theme
            });
            draw(cx, &editor);
            cx.update(|window, _| window.render_to_image().unwrap())
                .save(PathBuf::from(&directory).join(format!("numeric-size-{theme}.png")))
                .unwrap();
        }
    }
    service.call("undo", json!({}));
    wait_for(cx, &editor, "group resize undone", |editor| {
        !editor.snapshot.as_ref().unwrap().dirty
    });
    assert_eq!(
        element_content(&service.call("get_scene", json!({}))),
        before
    );
}
