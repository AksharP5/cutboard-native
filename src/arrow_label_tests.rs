use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};
use serde::Deserialize;
use std::process::Command;

const SOURCE_GEOMETRY: &str = r#"
import { Scene, LinearElementEditor, getBoundTextElement, isArrowElement } from './engine/upstream';
import { DRAGGING_THRESHOLD } from '@excalidraw/common';
const input = JSON.parse(process.argv.at(-1));
const scene = new Scene(input.elements, { skipValidation: true });
const map = scene.getNonDeletedElementsMap();
const arrow = map.get(input.id);
if (!arrow || !isArrowElement(arrow)) throw new Error('Missing source arrow');
const text = getBoundTextElement(arrow, map);
if (!text) throw new Error('Missing source label');
const point = LinearElementEditor.getPointAtPathParameter(arrow, input.fraction, map);
if (!point) throw new Error('Missing source path point');
if (input.drag) {
  const position = LinearElementEditor.getBoundTextElementPosition(arrow, text, map);
  const editor = new LinearElementEditor(arrow, map);
  editor.pointerOffset = {
    x: input.drag.grab[0] - position.x - text.width / 2,
    y: input.drag.grab[1] - position.y - text.height / 2,
  };
  if (!LinearElementEditor.handleBoundTextDragging(editor, scene, ...input.drag.pointer)) {
    throw new Error('Source label drag did not own the pointer');
  }
}
const label = scene.getNonDeletedElement(text.id);
const position = LinearElementEditor.getBoundTextElementPosition(arrow, label, scene.getNonDeletedElementsMap());
console.log(JSON.stringify({ point, label, ...position, width:label.width, height:label.height, threshold:DRAGGING_THRESHOLD }));
"#;

#[derive(Deserialize)]
struct Geometry {
    point: [f64; 2],
    label: Value,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    threshold: f64,
}

fn source_geometry(
    scene: &Value,
    id: &str,
    fraction: f64,
    drag: Option<([f64; 2], [f64; 2])>,
) -> Geometry {
    let input = json!({"elements":scene["elements"],"id":id,"fraction":fraction,
        "drag":drag.map(|(grab,pointer)| json!({"grab":grab,"pointer":pointer}))});
    let output = Command::new("bun")
        .arg("--eval")
        .arg(SOURCE_GEOMETRY)
        .arg(input.to_string())
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "Source arrow-label geometry failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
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

fn content(mut element: Value) -> Value {
    for key in ["version", "versionNonce", "updated"] {
        element.as_object_mut().unwrap().remove(key);
    }
    element
}

fn assert_label(actual: &Value, expected: &Value) {
    for key in ["x", "y", "labelPosition"] {
        match (actual[key].as_f64(), expected[key].as_f64()) {
            (Some(actual), Some(expected)) => assert!(
                (actual - expected).abs() < 1e-6,
                "Source label {key}: {actual} != {expected}"
            ),
            _ => assert_eq!(actual[key], expected[key], "Source label {key}"),
        }
    }
    for key in [
        "id",
        "text",
        "originalText",
        "containerId",
        "width",
        "height",
        "fontFamily",
        "fontSize",
        "textAlign",
    ] {
        assert_eq!(actual[key], expected[key], "Label changed {key}");
    }
}

fn assert_only_label_moved(scene: &Value, baseline: &Value, label_id: &str) {
    for original in baseline["elements"].as_array().unwrap() {
        if original["id"] == label_id {
            continue;
        }
        let id = original["id"].as_str().unwrap();
        assert_eq!(
            content(element(scene, id)),
            content(original.clone()),
            "Label drag changed {id}"
        );
    }
}

fn assert_drag_finished(scene: &Value) {
    let editor = &scene["appState"]["selectedLinearElement"];
    assert_eq!(editor["isDragging"], false);
    assert_eq!(editor["pointerOffset"]["x"].as_f64(), Some(0.));
    assert_eq!(editor["pointerOffset"]["y"].as_f64(), Some(0.));
    assert!(editor["selectedPointsIndices"].is_null());
}

fn screen(cx: &mut VisualTestContext, editor: &Entity<Editor>, world: [f64; 2]) -> Point<Pixels> {
    cx.read_entity(editor, |editor, _| {
        editor.bounds.get().origin
            + point(
                px(((world[0] + editor.scroll.0) * editor.zoom) as f32),
                px(((world[1] + editor.scroll.1) * editor.zoom) as f32),
            )
    })
}

fn world(cx: &mut VisualTestContext, editor: &Entity<Editor>, position: Point<Pixels>) -> [f64; 2] {
    cx.read_entity(editor, |editor, _| {
        let (x, y) = editor.world(position);
        [x, y]
    })
}

fn drain(cx: &mut VisualTestContext, editor: &Entity<Editor>) {
    cx.update(|_, cx| {
        editor.update(cx, |editor, _| {
            editor.stats = Value::Null;
            editor.client.send("get_stats", json!({}));
        })
    });
    wait_for(
        cx,
        editor,
        "native arrow-label commands drained",
        |editor| {
            editor.stats["revision"].as_u64().is_some_and(|revision| {
                editor
                    .snapshot
                    .as_ref()
                    .is_some_and(|state| state.revision >= revision)
            })
        },
    );
}

fn select(service: &Service, cx: &mut VisualTestContext, editor: &Entity<Editor>, id: &str) {
    service.call("select", json!({"ids":[id]}));
    wait_for(cx, editor, "arrow-label affordance", |editor| {
        editor.ids() == [id]
            && editor.snapshot.as_ref().unwrap().ui["arrowLabelDrag"]["arrowId"] == id
    });
}

fn grab_position(cx: &mut VisualTestContext, editor: &Entity<Editor>) -> Point<Pixels> {
    let bounds = cx.read_entity(editor, |editor, _| {
        editor.snapshot.as_ref().unwrap().ui["arrowLabelDrag"].clone()
    });
    screen(
        cx,
        editor,
        [
            bounds["x"].as_f64().unwrap() + bounds["width"].as_f64().unwrap() * 0.18,
            bounds["y"].as_f64().unwrap() + bounds["height"].as_f64().unwrap() * 0.65,
        ],
    )
}

fn cursor(cx: &mut VisualTestContext, editor: &Entity<Editor>) -> Value {
    cx.read_entity(editor, |editor, _| {
        editor.snapshot.as_ref().unwrap().ui["arrowLabelDrag"]["cursor"].clone()
    })
}

fn drag_target(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    geometry: &Geometry,
    grab: Point<Pixels>,
) -> Point<Pixels> {
    let grab = world(cx, editor, grab);
    screen(
        cx,
        editor,
        [
            geometry.point[0] + grab[0] - geometry.x - geometry.width / 2.,
            geometry.point[1] + grab[1] - geometry.y - geometry.height / 2.,
        ],
    )
}

fn capture(cx: &mut VisualTestContext, name: &str) -> image::RgbaImage {
    let image = cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Arrow-label GPU readback failed")
    });
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        image.save(directory.join(format!("{name}.png"))).unwrap();
    }
    image
}

fn source_gap_pixels(
    service: &Service,
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    id: &str,
    old_path: [f64; 2],
) {
    for theme in ["light", "dark"] {
        service.call("set_viewport", json!({"theme":theme}));
        wait_for(cx, editor, "arrow-label theme", |editor| {
            editor.snapshot.as_ref().unwrap().ui["theme"] == theme
        });
        let scene = service.call("get_scene", json!({}));
        let geometry = source_geometry(&scene, id, 0.8, None);
        draw(cx, editor);
        let native = capture(cx, &format!("arrow-label-{theme}-moved"));
        let scale = cx.update(|window, _| window.scale_factor());
        let input = cx.read_entity(editor, |editor, _| {
            let bounds = editor.bounds.get();
            json!({
                "elements":scene["elements"], "appState":scene["appState"],
                "width":f64::from(bounds.size.width), "height":f64::from(bounds.size.height),
                "left":f64::from(bounds.origin.x), "top":f64::from(bounds.origin.y),
                "imageWidth":native.width(), "imageHeight":native.height(), "scale":scale,
                "zoom":editor.zoom, "scrollX":editor.scroll.0, "scrollY":editor.scroll.1,
                "theme":theme
            })
        });
        let output = Command::new("bun")
            .arg("tests/fixtures/arrow-label-canvas.ts")
            .arg(input.to_string())
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "Source arrow-label canvas failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let source = image::load_from_memory(&output.stdout).unwrap().to_rgba8();
        assert_eq!(source.dimensions(), native.dimensions());
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            std::fs::write(
                PathBuf::from(directory).join(format!("arrow-label-{theme}-source.png")),
                &output.stdout,
            )
            .unwrap();
        }
        let background = native
            .get_pixel((930. * scale) as u32, (630. * scale) as u32)
            .0;
        let crops = [
            (geometry.x, geometry.y, geometry.width, geometry.height),
            (old_path[0] - 8., old_path[1] - 8., 16., 16.),
        ];
        for (left, top, width, height) in crops {
            let position = screen(cx, editor, [left, top]);
            let (left, top) = (f64::from(position.x), f64::from(position.y));
            let zoom = input["zoom"].as_f64().unwrap();
            let (width, height) = (width * zoom, height * zoom);
            let mut ink = 0;
            for y in ((top * f64::from(scale)).ceil() as u32 + 1)
                ..(((top + height) * f64::from(scale)).floor() as u32 - 1)
            {
                for x in ((left * f64::from(scale)).ceil() as u32 + 1)
                    ..(((left + width) * f64::from(scale)).floor() as u32 - 1)
                {
                    let pixel = source.get_pixel(x, y).0;
                    if pixel[3] < 250
                        || ![(-1, 0), (1, 0), (0, -1), (0, 1)]
                            .into_iter()
                            .all(|(dx, dy)| {
                                source
                                    .get_pixel((x as i32 + dx) as u32, (y as i32 + dy) as u32)
                                    .0[3]
                                    >= 250
                            })
                    {
                        continue;
                    }
                    let actual = native.get_pixel(x, y).0;
                    for channel in 0..3 {
                        let expected = (u16::from(pixel[channel]) * u16::from(pixel[3])
                            + u16::from(background[channel]) * u16::from(255 - pixel[3])
                            + 127)
                            / 255;
                        assert!(
                            i32::from(actual[channel]).abs_diff(i32::from(expected)) <= 5,
                            "{theme} moved label/gap ({x},{y}) differs from source: {actual:?}, {pixel:?}"
                        );
                    }
                    ink += 1;
                }
            }
            assert!(
                ink >= 8,
                "Source label/gap crop has insufficient visible ink: {ink}"
            );
        }
    }
}

#[test]
fn native_arrow_labels_follow_source_paths_and_history() {
    for kind in ["straight", "curved", "elbow"] {
        arrow_label(kind, false);
    }
}

#[test]
#[ignore = "requires a working GPUI GPU or software GPU backend"]
fn native_arrow_label_gpu_tracks_source_gap_and_cursor() {
    arrow_label("curved", true);
}

fn arrow_label(kind: &str, gpu: bool) {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"from","type":"rectangle","x":270,"y":220,"width":80,"height":70,"roughness":0},
        {"id":"to","type":"rectangle","x":780,"y":if kind=="straight" {220} else {440},"width":80,"height":70,"roughness":0},
        {"id":"other","type":"rectangle","x":1200,"y":500,"width":80,"height":60}
    ]}));
    let connection = service.call("connect", json!({"fromId":"from","toId":"to","elbowed":kind=="elbow","label":"Move this label","style":{"roughness":0,"roundness":null}}));
    let id = connection["arrowId"].as_str().unwrap();
    if kind == "curved" {
        let arrow = element(&service.call("get_scene", json!({})), id);
        let points = arrow["points"].as_array().unwrap();
        let end = points.last().unwrap();
        service.call("update_elements", json!({"updates":[{"id":id,"fields":{"roundness":{"type":2},"points":[[0,0],[210,-90],end]}}]}));
    }
    let geometry = source_geometry(&service.call("get_scene", json!({})), id, 0.8, None);
    let text_id = geometry.label["id"].as_str().unwrap().to_owned();
    service.call(
        "update_elements",
        json!({"updates":[{"id":text_id,"fields":{"fontFamily":2,"fontSize":28}}]}),
    );
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("select", json!({"ids":[]}));
    service.call("save", json!({}));
    let before = service.call("get_scene", json!({}));
    let initial = source_geometry(&before, id, 0.8, None);
    let platform = gpui_platform::current_platform(true);
    let dispatcher = TestDispatcher::new(93);
    let mut app = if gpu {
        TestAppContext::build_with_renderer(
            dispatcher,
            Some("native_arrow_label_gpu"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        )
    } else {
        TestAppContext::build_with_text_system(
            dispatcher,
            Some("native_arrow_label"),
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
    cx.simulate_resize(size(px(1040.), px(720.)));
    wait_for(cx, &editor, "saved arrow-label scene", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| {
            !state.dirty && state.ui["width"] == 1040 && state.ui["height"] == 720
        })
    });
    let position = screen(
        cx,
        &editor,
        [
            initial.x + initial.width * 0.18,
            initial.y + initial.height * 0.65,
        ],
    );
    cx.simulate_click(position, Modifiers::none());
    wait_for(
        cx,
        &editor,
        "native label click selects its arrow",
        |editor| {
            editor.ids() == [id]
                && editor.snapshot.as_ref().unwrap().ui["arrowLabelDrag"]["textId"] == text_id
        },
    );
    cx.simulate_mouse_move(position, None, Modifiers::none());
    wait_for(cx, &editor, "source label grab cursor", |editor| {
        editor.snapshot.as_ref().unwrap().ui["arrowLabelDrag"]["cursor"] == "grab"
    });
    assert_eq!(
        cx.read_entity(&editor, |editor, _| editor.arrow_label_cursor()),
        Some(gpui::CursorStyle::OpenHand)
    );
    let target = drag_target(cx, &editor, &initial, position);
    let expected = source_geometry(
        &before,
        id,
        0.8,
        Some((world(cx, &editor, position), world(cx, &editor, target))),
    );
    cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
    let tiny = position + point(px((initial.threshold / 2.) as f32), px(0.));
    cx.simulate_mouse_move(tiny, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    assert_eq!(cursor(cx, &editor), "grabbing");
    assert_eq!(
        cx.read_entity(&editor, |editor, _| editor.arrow_label_cursor()),
        Some(gpui::CursorStyle::ClosedHand)
    );
    assert_label(
        &element(&service.call("get_scene", json!({})), &text_id),
        &initial.label,
    );
    cx.simulate_mouse_move(target, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(target, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    let moved = service.call("get_scene", json!({}));
    assert_label(&element(&moved, &text_id), &expected.label);
    assert_only_label_moved(&moved, &before, &text_id);
    assert_drag_finished(&moved);
    assert!(element(&moved, &text_id)["labelPosition"].as_f64().unwrap() > 0.7);
    if gpu {
        let old_path = source_geometry(&before, id, 0.45, None).point;
        source_gap_pixels(&service, cx, &editor, id, old_path);
    }
    cx.simulate_keystrokes("ctrl-z");
    drain(cx, &editor);
    assert_label(
        &element(&service.call("get_scene", json!({})), &text_id),
        &initial.label,
    );
    assert_eq!(service.call("get_state", json!({}))["dirty"], false);
    cx.simulate_keystrokes("ctrl-shift-z");
    drain(cx, &editor);
    assert_label(
        &element(&service.call("get_scene", json!({})), &text_id),
        &expected.label,
    );

    let geometry = source_geometry(&service.call("get_scene", json!({})), id, 0.3, None);
    let grab = grab_position(cx, &editor);
    let target = drag_target(cx, &editor, &geometry, grab);
    cx.simulate_mouse_down(grab, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(target, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    assert_ne!(
        element(&service.call("get_scene", json!({})), &text_id)["labelPosition"],
        expected.label["labelPosition"]
    );
    cx.simulate_keystrokes("escape");
    cx.simulate_mouse_up(target, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    assert_label(
        &element(&service.call("get_scene", json!({})), &text_id),
        &expected.label,
    );

    select(&service, cx, &editor, id);
    let scene = service.call("get_scene", json!({}));
    let geometry = source_geometry(&scene, id, 0.25, None);
    let grab = grab_position(cx, &editor);
    let target = drag_target(cx, &editor, &geometry, grab);
    cx.simulate_mouse_down(grab, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_move(target, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    let interrupted = element(&service.call("get_scene", json!({})), &text_id);
    service.call(
        "update_elements",
        json!({"updates":[{"id":"other","fields":{"x":1230}}]}),
    );
    assert_drag_finished(&service.call("get_scene", json!({})));
    let late = target + point(px(40.), px(20.));
    cx.simulate_mouse_move(late, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(late, MouseButton::Left, Modifiers::none());
    drain(cx, &editor);
    assert_label(
        &element(&service.call("get_scene", json!({})), &text_id),
        &interrupted,
    );
    for expected_label in [&interrupted, &expected.label] {
        cx.simulate_keystrokes("ctrl-z");
        drain(cx, &editor);
        assert_label(
            &element(&service.call("get_scene", json!({})), &text_id),
            expected_label,
        );
    }
    for expected_x in [1200, 1230] {
        cx.simulate_keystrokes("ctrl-shift-z");
        drain(cx, &editor);
        let scene = service.call("get_scene", json!({}));
        assert_label(&element(&scene, &text_id), &interrupted);
        assert_eq!(element(&scene, "other")["x"], expected_x);
    }

    if kind == "straight" {
        hit_precedence(&service, cx, &editor, id, &text_id);
    }
    assert_eq!(
        cx.read_entity(&editor, |editor, _| editor.error.clone()),
        None
    );
}

fn hit_precedence(
    service: &Service,
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    id: &str,
    text_id: &str,
) {
    service.call(
        "update_elements",
        json!({"updates":[{"id":text_id,"fields":{"labelPosition":0.5}}]}),
    );
    select(service, cx, editor, id);
    let baseline = service.call("get_scene", json!({}));
    let midpoint = cx.read_entity(editor, |editor, _| {
        editor.snapshot.as_ref().unwrap().ui["linearMidpoints"][0].clone()
    });
    let position = screen(
        cx,
        editor,
        [
            midpoint["x"].as_f64().unwrap(),
            midpoint["y"].as_f64().unwrap(),
        ],
    );
    cx.simulate_mouse_move(position, None, Modifiers::none());
    drain(cx, editor);
    assert!(
        cursor(cx, editor).is_null(),
        "A route knob must not promise label dragging"
    );
    cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
    let target = position + point(px(0.), px(40.));
    cx.simulate_mouse_move(target, MouseButton::Left, Modifiers::none());
    drain(cx, editor);
    let preview = service.call("get_scene", json!({}));
    assert_ne!(
        element(&preview, id)["points"],
        element(&baseline, id)["points"]
    );
    assert_eq!(
        element(&preview, text_id)["labelPosition"],
        element(&baseline, text_id)["labelPosition"]
    );
    cx.simulate_keystrokes("escape");
    cx.simulate_mouse_up(target, MouseButton::Left, Modifiers::none());
    drain(cx, editor);

    service.call(
        "update_elements",
        json!({"updates":[{"id":text_id,"fields":{"labelPosition":0}}]}),
    );
    select(service, cx, editor, id);
    let baseline = service.call("get_scene", json!({}));
    let endpoint = cx.read_entity(editor, |editor, _| {
        editor.snapshot.as_ref().unwrap().ui["linearPoints"][0].clone()
    });
    let position = screen(
        cx,
        editor,
        [
            endpoint["x"].as_f64().unwrap(),
            endpoint["y"].as_f64().unwrap(),
        ],
    );
    cx.simulate_mouse_move(position, None, Modifiers::none());
    drain(cx, editor);
    assert!(
        cursor(cx, editor).is_null(),
        "An endpoint must take precedence over its label"
    );
    cx.simulate_mouse_down(position, MouseButton::Left, Modifiers::none());
    let target = position + point(px(30.), px(-35.));
    cx.simulate_mouse_move(target, MouseButton::Left, Modifiers::none());
    drain(cx, editor);
    let preview = service.call("get_scene", json!({}));
    assert_ne!(
        content(element(&preview, id)),
        content(element(&baseline, id))
    );
    assert_eq!(
        element(&preview, text_id)["labelPosition"],
        element(&baseline, text_id)["labelPosition"]
    );
    cx.simulate_keystrokes("escape");
    cx.simulate_mouse_up(target, MouseButton::Left, Modifiers::none());
    drain(cx, editor);
    assert_eq!(
        content(element(&service.call("get_scene", json!({})), id)),
        content(element(&baseline, id))
    );

    service.call(
        "update_elements",
        json!({"updates":[{"id":text_id,"fields":{"labelPosition":0.5}}]}),
    );
    select(service, cx, editor, id);
    let grab = grab_position(cx, editor);
    let grab_world = world(cx, editor, grab);
    service.call("create_elements",json!({"elements":[{"id":"cover","type":"rectangle","x":grab_world[0]-12.,"y":grab_world[1]-12.,"width":24,"height":24,"backgroundColor":"#ff0000","fillStyle":"solid","roughness":0}]}));
    select(service, cx, editor, id);
    let before = service.call("get_scene", json!({}));
    cx.simulate_mouse_move(grab, None, Modifiers::none());
    drain(cx, editor);
    assert!(
        cursor(cx, editor).is_null(),
        "A higher source hit must block label grabbing"
    );
    cx.simulate_mouse_down(grab, MouseButton::Left, Modifiers::none());
    let target = grab + point(px(30.), px(15.));
    cx.simulate_mouse_move(target, MouseButton::Left, Modifiers::none());
    cx.simulate_mouse_up(target, MouseButton::Left, Modifiers::none());
    drain(cx, editor);
    let after = service.call("get_scene", json!({}));
    assert_eq!(cx.read_entity(editor, |editor, _| editor.ids()), ["cover"]);
    assert_ne!(
        element(&after, "cover")["x"],
        element(&before, "cover")["x"]
    );
    assert_eq!(content(element(&after, id)), content(element(&before, id)));
    assert_label(&element(&after, text_id), &element(&before, text_id));
}
