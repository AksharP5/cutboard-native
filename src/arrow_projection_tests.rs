use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{Entity, TestAppContext, TestDispatcher, VisualTestContext};
use std::fs;

#[derive(serde::Deserialize)]
struct SourceCase {
    name: String,
    element: Value,
    elements: Vec<Value>,
    snap: ipc::PixelSnap,
    hole: Option<[f64; 4]>,
    zoom: f64,
    scale: f32,
    scroll: [f64; 2],
    offset: [f64; 2],
}

impl SourceCase {
    fn id(&self) -> &str {
        self.element["id"].as_str().unwrap()
    }
}

fn source_metadata(layer: &ipc::Layer, case: &SourceCase) {
    let snap = layer
        .pixel_snap
        .as_ref()
        .expect("Missing source projection");
    for (actual, expected) in snap
        .origin
        .iter()
        .zip(case.snap.origin)
        .chain(snap.center.iter().zip(case.snap.center))
        .chain([
            (&snap.angle, case.snap.angle),
            (&snap.padding, case.snap.padding),
        ])
    {
        assert!(
            (actual - expected).abs() < 1e-4,
            "{}: {actual} != {expected}",
            case.name
        );
    }
    assert_eq!(
        snap.shared_anchor.is_some(),
        case.snap.shared_anchor.is_some()
    );
    if let (Some(actual), Some(expected)) = (&snap.shared_anchor, &case.snap.shared_anchor) {
        for (actual, expected) in actual
            .origin
            .iter()
            .zip(expected.origin)
            .chain([(&actual.padding, expected.padding)])
        {
            assert!(
                (actual - expected).abs() < 1e-4,
                "{} shared anchor",
                case.name
            );
        }
    }
    assert_eq!(layer.fixed_hole.is_some(), case.hole.is_some());
    if let (Some(actual), Some(expected)) = (layer.fixed_hole, case.hole) {
        for axis in 0..4 {
            assert!(
                (actual[axis] - expected[axis]).abs() < 1e-4,
                "{} hole axis{axis}",
                case.name
            );
        }
    }
}

fn capture(cx: &mut VisualTestContext, name: &str) -> image::RgbaImage {
    let image = cx.update(|window, _| window.render_to_image().expect("GPU readback failed"));
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        fs::create_dir_all(&directory).unwrap();
        image.save(directory.join(format!("{name}.png"))).unwrap();
    }
    image
}

fn compare_projection(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    body: &SourceCase,
    label: &SourceCase,
    name: &str,
    editing: bool,
) {
    let (original, editing_body, region, hole) = cx.read_entity(editor, |e, _| {
        let original = e.layers.clone();
        let mut rect = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for case in [body, label] {
            let layer = &original
                .iter()
                .find(|layer| layer.layer.id == case.id())
                .unwrap()
                .layer;
            source_metadata(layer, case);
            rect[0] = rect[0].min(layer.x);
            rect[1] = rect[1].min(layer.y);
            rect[2] = rect[2].max(layer.x + layer.width);
            rect[3] = rect[3].max(layer.y + layer.height);
        }
        let origin = e.bounds.get().origin;
        let project = |x: f64, y: f64| {
            [
                (f64::from(origin.x) + (x + e.scroll.0) * body.zoom) * f64::from(body.scale),
                (f64::from(origin.y) + (y + e.scroll.1) * body.zoom) * f64::from(body.scale),
            ]
        };
        let [left, top] = project(rect[0] - 2., rect[1] - 2.);
        let [right, bottom] = project(rect[2] + 2., rect[3] + 2.);
        let [x, y, width, height] = body.hole.unwrap();
        let [x, y] = project(x, y);
        let scale = body.zoom * f64::from(body.scale);
        (
            original,
            e.editing_layer.clone(),
            [
                left.floor() as u32,
                top.floor() as u32,
                right.ceil() as u32,
                bottom.ceil() as u32,
            ],
            [x, y, width * scale, height * scale],
        )
    });
    if editing {
        source_metadata(
            &editing_body.as_ref().expect("Missing editing body").layer,
            body,
        );
    }
    let snapped = capture(cx, &format!("{name}-snapped"));
    // Editing compares only the glyph-hidden body; the native text input stays
    // mounted with its caret and glyphs unchanged in both captures.
    let mut controls = if editing {
        vec![(*editing_body.as_ref().unwrap().layer).clone()]
    } else {
        original
            .iter()
            .map(|layer| (*layer.layer).clone())
            .collect()
    };
    for layer in &mut controls {
        if let Some(case) = [body, label].into_iter().find(|case| case.id() == layer.id) {
            layer.pixel_snap = None;
            layer.x += case.offset[0] / case.zoom;
            layer.y += case.offset[1] / case.zoom;
            // The source clips in raw scene space, independently of its rounded blit.
            layer.fixed_hole = case.hole;
        }
    }
    let mut renderer = render::Renderer::new();
    let controls = renderer.prepare(&controls, body.zoom).unwrap();
    cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            if editing {
                e.editing_layer = controls.first().cloned();
            } else {
                e.layers = controls;
            }
            cx.notify();
        })
    });
    draw(cx, editor);
    let control = capture(cx, &format!("{name}-source-placement"));
    assert_eq!(snapped.dimensions(), control.dimensions());
    let [left, top, right, bottom] = region;
    assert!(right <= snapped.width() && bottom <= snapped.height());
    let [hx, hy, hw, hh] = hole;
    let background = snapped.get_pixel(left, top).0;
    let (mut compared, mut outside, mut ring, mut ring_delta, mut stroke_ink) =
        (0usize, 0usize, 0usize, 0u8, 0usize);
    for y in top..bottom {
        for x in left..right {
            let (px, py) = (f64::from(x) + 0.5, f64::from(y) + 0.5);
            let boundary = ((px - hx).abs() <= 2. || (px - hx - hw).abs() <= 2.)
                && py >= hy - 2.
                && py <= hy + hh + 2.
                || ((py - hy).abs() <= 2. || (py - hy - hh).abs() <= 2.)
                    && px >= hx - 2.
                    && px <= hx + hw + 2.;
            let (a, b) = (snapped.get_pixel(x, y).0, control.get_pixel(x, y).0);
            if boundary {
                ring += usize::from(a != b);
                ring_delta =
                    ring_delta.max(a.iter().zip(b).map(|(a, b)| a.abs_diff(b)).max().unwrap());
            } else {
                compared += 1;
                outside += usize::from(a != b);
                if (px < hx - 2. || px > hx + hw + 2. || py < hy - 2. || py > hy + hh + 2.)
                    && (0..3).any(|channel| a[channel].abs_diff(background[channel]) > 24)
                {
                    stroke_ink += 1;
                }
            }
        }
    }
    eprintln!(
        "{name}: {outside}/{compared} pixels differ outside mask ring; {ring} ring pixels differ, max channel delta {ring_delta}"
    );
    assert!(compared > 1_000, "The arrow comparison region was empty");
    assert!(
        stroke_ink > 50,
        "{name}: the capture omitted the arrow outside its label hole"
    );
    assert_eq!(
        outside, 0,
        "{name}: native placement differs from actual source blit offsets"
    );
    cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            e.layers = original;
            e.editing_layer = editing_body;
            cx.notify();
        })
    });
    draw(cx, editor);
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_arrow_label_gpu_keeps_independent_source_origins_and_raw_holes() {
    let output = std::process::Command::new("bun")
        .arg("tests/fixtures/arrow-projection.ts")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cases = serde_json::from_slice::<Vec<SourceCase>>(&output.stdout).unwrap();
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(147),
        Some("native_arrow_projection"),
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
    cx.simulate_resize(size(px(1440.), px(900.)));
    for kind in ["straight", "curved", "elbow"] {
        let body = cases
            .iter()
            .find(|case| case.name == format!("arrow-gpu-{kind}-body"))
            .unwrap();
        let label = cases
            .iter()
            .find(|case| case.name == format!("arrow-gpu-{kind}-label"))
            .unwrap();
        assert_ne!(
            body.offset, label.offset,
            "The oracle must require independent origins"
        );
        assert_eq!(body.scale, 1.5);
        let path = service.directory.join("source-arrow.excalidraw");
        fs::write(
            &path,
            serde_json::to_vec(&json!({
                "type":"excalidraw", "version":2, "source":"cutboard-native-test",
                "elements":body.elements, "appState":{}, "files":{}
            }))
            .unwrap(),
        )
        .unwrap();
        service.call("import_file", json!({"path":path}));
        service.call("select", json!({"ids":[]}));
        service.call(
            "set_viewport",
            json!({"zoom":body.zoom,"scrollX":body.scroll[0],"scrollY":body.scroll[1]}),
        );
        service.call("save", json!({}));
        let scene = service.call("get_scene", json!({}));
        let before = service.call("get_state", json!({}));
        for theme in ["light", "dark"] {
            service.call("set_viewport", json!({"theme":theme}));
            wait_for(cx, &editor, "source arrow projection layers", |e| {
                e.snapshot.as_ref().is_some_and(|s| s.ui["theme"] == theme)
                    && [body.id(), label.id()].iter().all(|id| {
                        e.layers
                            .iter()
                            .any(|layer| layer.layer.id == *id && layer.layer.pixel_snap.is_some())
                    })
            });
            compare_projection(
                cx,
                &editor,
                body,
                label,
                &format!("arrow-{kind}-{theme}"),
                false,
            );
            service.call("select", json!({"ids":[body.id()]}));
            wait_for(cx, &editor, "selected source arrow", |e| {
                e.snapshot.as_ref().is_some_and(|s| {
                    s.ui["selectedIds"]
                        .as_array()
                        .is_some_and(|ids| ids.iter().any(|id| id == body.id()))
                })
            });
            cx.simulate_keystrokes("enter");
            wait_for(cx, &editor, "source arrow label edit", |e| {
                matches!(&e.dialog, Some(Dialog::Text { id, .. }) if id == label.id())
                    && e.editing_layer.as_ref().is_some_and(|layer| {
                        layer.layer.id == body.id()
                            && layer.layer.pixel_snap.is_some()
                            && layer.layer.fixed_hole.is_some()
                    })
            });
            compare_projection(
                cx,
                &editor,
                body,
                label,
                &format!("arrow-{kind}-{theme}-editing"),
                true,
            );
            cx.simulate_keystrokes("escape");
            wait_for(cx, &editor, "unchanged label edit closed", |e| {
                e.dialog.is_none()
                    && e.snapshot
                        .as_ref()
                        .is_some_and(|state| state.ui["textSessionId"].is_null())
            });
            service.call("select", json!({"ids":[]}));
        }
        let after_scene = service.call("get_scene", json!({}));
        assert_eq!(
            after_scene["elements"], scene["elements"],
            "{kind} canonical metadata changed"
        );
        assert_eq!(after_scene["files"], scene["files"]);
        let after = service.call("get_state", json!({}));
        assert_eq!(after["dirty"], false);
        assert_eq!(after["canUndo"], before["canUndo"]);
        assert_eq!(after["canRedo"], before["canRedo"]);
    }
}
