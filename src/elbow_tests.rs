use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};

#[derive(Clone, Copy)]
struct Knob {
    index: usize,
    x: f64,
    y: f64,
    radius: f64,
}

fn element(scene: &Value, id: &str) -> Value {
    scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["id"] == id && element["isDeleted"] != true)
        .unwrap_or_else(|| panic!("Missing live element {id}"))
        .clone()
}

fn route(arrow: &Value) -> Value {
    json!({"x":arrow["x"],"y":arrow["y"],"points":arrow["points"],"fixedSegments":arrow["fixedSegments"]})
}

fn endpoints(arrow: &Value) -> [[f64; 2]; 2] {
    let points = arrow["points"].as_array().unwrap();
    [points.first().unwrap(), points.last().unwrap()].map(|point| {
        [
            arrow["x"].as_f64().unwrap() + point[0].as_f64().unwrap(),
            arrow["y"].as_f64().unwrap() + point[1].as_f64().unwrap(),
        ]
    })
}

fn assert_bound_content(scene: &Value, before: &Value, id: &str) {
    let current = element(scene, id);
    let original = element(before, id);
    for (actual, expected) in endpoints(&current).into_iter().zip(endpoints(&original)) {
        for axis in 0..2 {
            assert!((actual[axis] - expected[axis]).abs() < 1e-8);
        }
    }
    for key in ["startBinding", "endBinding", "boundElements"] {
        assert_eq!(current[key], original[key], "Elbow changed {key}");
    }
    for id in ["from", "to"] {
        let content = |mut element: Value| {
            for key in ["version", "versionNonce", "updated"] {
                element.as_object_mut().unwrap().remove(key);
            }
            element
        };
        assert_eq!(content(element(scene, id)), content(element(before, id)));
    }
    let label_id = original["boundElements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|bound| bound["type"] == "text")
        .unwrap()["id"]
        .as_str()
        .unwrap();
    let label = element(scene, label_id);
    let old_label = element(before, label_id);
    for key in [
        "id",
        "text",
        "originalText",
        "containerId",
        "fontFamily",
        "fontSize",
    ] {
        assert_eq!(label[key], old_label[key], "Elbow changed label {key}");
    }
}

fn knob(cx: &mut VisualTestContext, editor: &Entity<Editor>, fixed: bool) -> Knob {
    cx.read_entity(editor, |editor, _| {
        let points = editor.snapshot.as_ref().unwrap().ui["linearMidpoints"]
            .as_array()
            .unwrap();
        let point = points
            .iter()
            .filter(|point| point["elbowed"] == true && point["phantom"] == !fixed)
            .max_by_key(|point| usize::from(point["index"] == 2))
            .expect("Source did not expose the expected elbow knob");
        Knob {
            index: point["index"].as_u64().unwrap() as usize,
            x: point["x"].as_f64().unwrap(),
            y: point["y"].as_f64().unwrap(),
            radius: point["radius"].as_f64().unwrap(),
        }
    })
}

fn screen(cx: &mut VisualTestContext, editor: &Entity<Editor>, x: f64, y: f64) -> Point<Pixels> {
    cx.read_entity(editor, |editor, _| {
        editor.bounds.get().origin
            + point(
                px(((x + editor.scroll.0) * editor.zoom) as f32),
                px(((y + editor.scroll.1) * editor.zoom) as f32),
            )
    })
}

fn drain(cx: &mut VisualTestContext, editor: &Entity<Editor>) {
    cx.update(|_, cx| {
        editor.update(cx, |editor, _| {
            editor.stats = Value::Null;
            editor.client.send("get_stats", json!({}));
        });
    });
    wait_for(cx, editor, "native elbow commands drained", |editor| {
        editor.stats["revision"].as_u64().is_some_and(|revision| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|state| state.revision >= revision)
        })
    });
}

fn drag(cx: &mut VisualTestContext, editor: &Entity<Editor>, start: Knob) -> Point<Pixels> {
    let from = screen(cx, editor, start.x, start.y);
    let to = screen(cx, editor, start.x + 55., start.y + 35.);
    cx.simulate_mouse_down(from, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(to, MouseButton::Left, Modifiers::none());
    drain(cx, editor);
    to
}

fn capture(cx: &mut VisualTestContext, name: &str) -> image::RgbaImage {
    let image = cx.update(|window, _| window.render_to_image().expect("Elbow GPU readback failed"));
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        image.save(directory.join(format!("{name}.png"))).unwrap();
    }
    image
}

fn idle_feedback(service: &Service, cx: &mut VisualTestContext, editor: &Entity<Editor>, id: &str) {
    let away = screen(cx, editor, 900., 600.);
    cx.simulate_mouse_move(away, None, Modifiers::none());
    drain(cx, editor);
    let before = service.call("get_state", json!({}));
    let unhovered = cx.read_entity(editor, |editor, _| {
        editor
            .linear_feedback_layer
            .as_ref()
            .unwrap()
            .layer
            .version
            .clone()
    });
    let control = knob(cx, editor, false);
    let position = screen(cx, editor, control.x, control.y);
    cx.simulate_mouse_move(position, None, Modifiers::none());
    wait_for(
        cx,
        editor,
        "native idle move highlights the source route knob",
        |editor| {
            editor
                .linear_feedback_layer
                .as_ref()
                .is_some_and(|layer| layer.layer.version != unhovered)
        },
    );
    drain(cx, editor);
    let hovered = service.call("get_state", json!({}));
    let coords =
        &hovered["document"]["appState"]["selectedLinearElement"]["segmentMidPointHoveredCoords"];
    assert_eq!(coords[0].as_f64(), Some(control.x));
    assert_eq!(coords[1].as_f64(), Some(control.y));
    let highlighted = cx.read_entity(editor, |editor, _| {
        editor
            .linear_feedback_layer
            .as_ref()
            .unwrap()
            .layer
            .version
            .clone()
    });
    for _ in 0..4 {
        cx.simulate_mouse_move(position, None, Modifiers::none());
    }
    drain(cx, editor);
    assert_eq!(
        service.call("get_state", json!({}))["revision"],
        hovered["revision"]
    );
    assert_eq!(
        cx.read_entity(editor, |editor, _| editor
            .linear_feedback_layer
            .as_ref()
            .unwrap()
            .layer
            .version
            .clone()),
        highlighted
    );

    let endpoint = endpoints(&element(&before["document"], id))[0];
    let endpoint = screen(cx, editor, endpoint[0], endpoint[1]);
    cx.simulate_mouse_move(endpoint, None, Modifiers::none());
    drain(cx, editor);
    let endpoint_hover = service.call("get_state", json!({}));
    let linear = &endpoint_hover["document"]["appState"]["selectedLinearElement"];
    assert_eq!(linear["hoverPointIndex"], 0);
    assert!(linear["segmentMidPointHoveredCoords"].is_null());
    cx.simulate_mouse_move(away, None, Modifiers::none());
    drain(cx, editor);
    assert_eq!(
        cx.read_entity(editor, |editor, _| editor
            .linear_feedback_layer
            .as_ref()
            .unwrap()
            .layer
            .version
            .clone()),
        unhovered
    );

    cx.update(|window, cx| editor.update(cx, |editor, cx| editor.edit_property("x", window, cx)));
    wait_for(cx, editor, "property draft before idle hover", |editor| {
        matches!(editor.dialog, Some(Dialog::Property { .. }))
    });
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("321");
    let modal = service.call("get_state", json!({}));
    cx.simulate_mouse_move(position, None, Modifiers::none());
    drain(cx, editor);
    assert_eq!(
        service.call("get_state", json!({}))["revision"],
        modal["revision"]
    );
    assert_eq!(
        cx.read_entity(editor, |editor, cx| match &editor.dialog {
            Some(Dialog::Property { input, .. }) => input.read(cx).content.to_string(),
            _ => panic!("Idle canvas motion dismissed the property draft"),
        }),
        "321"
    );
    cx.simulate_keystrokes("escape");
    wait_for(cx, editor, "property draft cancelled", |editor| {
        editor.dialog.is_none()
    });

    service.call("set_interface", json!({"viewMode":true}));
    service.call("select", json!({"ids":[id]}));
    wait_for(cx, editor, "selected elbow in view mode", |editor| {
        editor.interface("viewMode") && editor.ids() == [id]
    });
    let viewing = service.call("get_state", json!({}));
    cx.simulate_mouse_move(position, None, Modifiers::none());
    drain(cx, editor);
    assert_eq!(
        service.call("get_state", json!({}))["revision"],
        viewing["revision"]
    );
    service.call("set_interface", json!({"viewMode":false}));
    service.call("select", json!({"ids":[id]}));
    wait_for(cx, editor, "editing resumed after hover guards", |editor| {
        !editor.interface("viewMode")
            && editor.ids() == [id]
            && editor.linear_feedback_layer.is_some()
    });
    let after = service.call("get_state", json!({}));
    assert_eq!(
        after["document"]["elements"],
        before["document"]["elements"]
    );
    for key in ["dirty", "canUndo", "canRedo"] {
        assert_eq!(after[key], before[key], "Idle hover changed {key}");
    }
}

fn feedback_pixels(
    service: &Service,
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    id: &str,
    fixed: bool,
) {
    for theme in ["light", "dark"] {
        service.call("set_viewport", json!({"theme":theme}));
        service.call("select", json!({"ids":[]}));
        wait_for(cx, editor, "unselected elbow pixel baseline", |editor| {
            editor.ids().is_empty()
                && editor.linear_feedback_layer.is_none()
                && editor.snapshot.as_ref().unwrap().ui["theme"] == theme
        });
        let base = capture(
            cx,
            &format!(
                "elbow-{theme}-{}-base",
                if fixed { "fixed" } else { "phantom" }
            ),
        );
        service.call("select", json!({"ids":[id]}));
        wait_for(cx, editor, "actual source elbow controls", |editor| {
            editor.ids() == [id] && editor.linear_feedback_layer.is_some()
        });
        let control = knob(cx, editor, fixed);
        let layer = cx.read_entity(editor, |editor, _| {
            editor.linear_feedback_layer.as_ref().unwrap().layer.clone()
        });
        let scale = cx.update(|window, _| window.scale_factor());
        let tree =
            resvg::usvg::Tree::from_str(&layer.svg, &resvg::usvg::Options::default()).unwrap();
        let mut source = resvg::tiny_skia::Pixmap::new(base.width(), base.height()).unwrap();
        let factor = layer.width as f32 * scale / tree.size().width();
        resvg::render(
            &tree,
            resvg::tiny_skia::Transform::from_row(
                factor,
                0.,
                0.,
                factor,
                layer.x as f32 * scale,
                layer.y as f32 * scale,
            ),
            &mut source.as_mut(),
        );
        draw(cx, editor);
        let native = capture(
            cx,
            &format!("elbow-{theme}-{}", if fixed { "fixed" } else { "phantom" }),
        );
        let center = screen(cx, editor, control.x, control.y);
        let (x, y) = (
            (f32::from(center.x) * scale).floor() as u32,
            (f32::from(center.y) * scale).floor() as u32,
        );
        let rgba = source.pixel(x, y).unwrap();
        assert!(
            (128..=240).contains(&rgba.alpha()),
            "Source knob must retain its translucent fill"
        );
        if fixed {
            assert_eq!(rgba.red(), rgba.green());
            assert_eq!(rgba.green(), rgba.blue());
        } else {
            assert!(rgba.blue() > rgba.red() && rgba.red() > rgba.green());
        }
        let mut checked = 0;
        let extent = (control.radius * f64::from(scale)).ceil() as i32 + 3;
        for dy in -extent..=extent {
            for dx in -extent..=extent {
                let (x, y) = ((x as i32 + dx) as u32, (y as i32 + dy) as u32);
                let color = source.pixel(x, y).unwrap();
                // Stable interior and empty exterior pixels avoid comparing the two rasterizers' edge antialiasing.
                let stable = [(-1, 0), (1, 0), (0, -1), (0, 1)]
                    .into_iter()
                    .all(|(dx, dy)| {
                        source
                            .pixel((x as i32 + dx) as u32, (y as i32 + dy) as u32)
                            .unwrap()
                            == color
                    });
                if !stable {
                    continue;
                }
                let background = base.get_pixel(x, y).0;
                let actual = native.get_pixel(x, y).0;
                for (channel, premultiplied) in [color.red(), color.green(), color.blue()]
                    .into_iter()
                    .enumerate()
                {
                    let expected = u16::from(premultiplied)
                        + (u16::from(background[channel]) * u16::from(255 - color.alpha()) + 127)
                            / 255;
                    assert!(
                        i32::from(actual[channel]).abs_diff(i32::from(expected)) <= 4,
                        "{theme} {} knob pixel ({x},{y}) must compose only source controls: {actual:?}, source={color:?}, base={background:?}",
                        if fixed { "fixed" } else { "phantom" }
                    );
                }
                checked += 1;
            }
        }
        assert!(
            checked >= 20,
            "Insufficient stable source control pixels: {checked}"
        );
    }
}

#[test]
fn native_elbow_route_knobs_preserve_bound_content_and_history() {
    elbow(false);
}

#[test]
#[ignore = "requires a working GPUI GPU or software GPU backend"]
fn native_elbow_route_feedback_gpu_pixels_light_and_dark() {
    elbow(true);
}

fn elbow(gpu: bool) {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[
            {"id":"from","type":"rectangle","x":270,"y":180,"width":100,"height":80},
            {"id":"to","type":"rectangle","x":680,"y":420,"width":100,"height":80},
            {"id":"other","type":"rectangle","x":1200,"y":500,"width":80,"height":60}
        ]}),
    );
    let connected = service.call(
        "connect",
        json!({"fromId":"from","toId":"to","elbowed":true,"label":"Route"}),
    );
    let id = connected["arrowId"].as_str().unwrap();
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("select", json!({"ids":[]}));
    service.call("save", json!({}));
    let initial = service.call("get_scene", json!({}));
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(92);
    let mut app = if gpu {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("native_elbow_gpu"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("native_elbow"),
            platform.text_system(),
        )
    };
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    if gpu {
        cx.simulate_scale_factor_change(1.5);
    }
    cx.simulate_resize(size(px(956.), px(700.)));
    wait_for(cx, &editor, "saved narrow elbow scene", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| {
            !state.dirty && state.ui["width"] == 956 && state.ui["height"] == 700
        })
    });
    let arrow = element(&initial, id);
    let points = arrow["points"].as_array().unwrap();
    let midpoint = |axis: usize| {
        arrow[if axis == 0 { "x" } else { "y" }].as_f64().unwrap()
            + (points[1][axis].as_f64().unwrap() + points[2][axis].as_f64().unwrap()) / 2.
    };
    let position = screen(cx, &editor, midpoint(0), midpoint(1));
    cx.simulate_click(position, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "native elbow selection exposes source knobs",
        |editor| editor.ids() == [id] && editor.linear_feedback_layer.is_some(),
    );
    if !gpu {
        idle_feedback(&service, cx, &editor, id);
    }
    if gpu {
        feedback_pixels(&service, cx, &editor, id, false);
    }
    let start = knob(cx, &editor, false);
    assert!(start.index > 0 && start.radius > 0.);
    let target = drag(cx, &editor, start);
    cx.simulate_mouse_up(target, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    let moved = service.call("get_scene", json!({}));
    assert_ne!(route(&element(&moved, id)), route(&arrow));
    assert!(
        !element(&moved, id)["fixedSegments"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_bound_content(&moved, &initial, id);
    cx.simulate_keystrokes("ctrl-z");
    wait_for(
        cx,
        &editor,
        "one native undo restores the saved route",
        |editor| {
            editor
                .snapshot
                .as_ref()
                .is_some_and(|state| !state.dirty && state.can_redo)
        },
    );
    assert_eq!(
        route(&element(&service.call("get_scene", json!({})), id)),
        route(&arrow)
    );
    cx.simulate_keystrokes("ctrl-shift-z");
    drain(cx, &editor);
    assert_eq!(
        route(&element(&service.call("get_scene", json!({})), id)),
        route(&element(&moved, id))
    );
    if gpu {
        feedback_pixels(&service, cx, &editor, id, true);
    }
    let fixed = knob(cx, &editor, true);
    let position = screen(cx, &editor, fixed.x, fixed.y);
    cx.simulate_event(MouseDownEvent {
        position,
        button: MouseButton::Left,
        modifiers: Modifiers::none(),
        click_count: 2,
        first_mouse: false,
    });
    cx.simulate_mouse_up(position, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    assert!(
        element(&service.call("get_scene", json!({})), id)["fixedSegments"]
            .as_array()
            .is_none_or(Vec::is_empty)
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.dialog.is_none()));
    cx.simulate_keystrokes("ctrl-z");
    drain(cx, &editor);
    assert_eq!(
        route(&element(&service.call("get_scene", json!({})), id)),
        route(&element(&moved, id))
    );

    let fixed = knob(cx, &editor, true);
    let target = drag(cx, &editor, fixed);
    assert_ne!(
        route(&element(&service.call("get_scene", json!({})), id)),
        route(&element(&moved, id))
    );
    cx.simulate_keystrokes("escape");
    cx.simulate_mouse_up(target, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    assert_eq!(
        route(&element(&service.call("get_scene", json!({})), id)),
        route(&element(&moved, id))
    );
    assert_eq!(service.call("get_state", json!({}))["canRedo"], true);

    // Escape also clears source selection; select the retained route again before the next drag.
    let position = screen(cx, &editor, fixed.x, fixed.y);
    cx.simulate_click(position, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "retained elbow selected after cancellation",
        |editor| editor.ids() == [id] && editor.linear_feedback_layer.is_some(),
    );

    let fixed = knob(cx, &editor, true);
    let target = drag(cx, &editor, fixed);
    let interrupted = service.call("get_scene", json!({}));
    service.call(
        "update_elements",
        json!({"updates":[{"id":"other","fields":{"x":1230}}]}),
    );
    let late = target + point(px(25.), px(15.));
    cx.simulate_mouse_move(late, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(late, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    let current = service.call("get_scene", json!({}));
    assert_eq!(
        route(&element(&current, id)),
        route(&element(&interrupted, id))
    );
    assert_eq!(element(&current, "other")["x"], 1230);
    assert_bound_content(&current, &initial, id);
    cx.simulate_keystrokes("ctrl-z");
    drain(cx, &editor);
    assert_eq!(
        element(&service.call("get_scene", json!({})), "other")["x"],
        1200
    );
    cx.simulate_keystrokes("ctrl-z");
    drain(cx, &editor);
    assert_eq!(
        route(&element(&service.call("get_scene", json!({})), id)),
        route(&element(&moved, id))
    );
    cx.simulate_keystrokes("ctrl-shift-z");
    drain(cx, &editor);
    let redone = service.call("get_scene", json!({}));
    assert_eq!(
        route(&element(&redone, id)),
        route(&element(&interrupted, id))
    );
    assert_eq!(element(&redone, "other")["x"], 1200);
    cx.simulate_keystrokes("ctrl-shift-z");
    drain(cx, &editor);
    assert_eq!(
        element(&service.call("get_scene", json!({})), "other")["x"],
        1230
    );
    assert_eq!(
        cx.read_entity(&editor, |editor, _| editor.error.clone()),
        None
    );
}
