use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{TestAppContext, TestDispatcher};
use std::fs;

#[derive(serde::Deserialize)]
struct SourceCase {
    name: String,
    element: Value,
    elements: Option<Vec<Value>>,
    snap: ipc::PixelSnap,
    zoom: f64,
    scale: f32,
    scroll: [f64; 2],
    offset: [f64; 2],
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_freehand_gpu_uses_source_origin_without_changing_the_drawing() {
    let output = std::process::Command::new("bun")
        .arg("tests/fixtures/freehand-projection.ts")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let case = serde_json::from_slice::<Vec<SourceCase>>(&output.stdout)
        .unwrap()
        .into_iter()
        .find(|case| case.name == "freehand-gpu-half-tie")
        .expect("Missing pinned-source freehand GPU fixture");
    assert!(case.offset.iter().all(|value| value.abs() > 0.1));
    let id = case.element["id"].as_str().unwrap();
    let service = Service::start();
    let path = service.directory.join("source-freehand.excalidraw");
    fs::write(
        &path,
        serde_json::to_vec(&json!({
            "type":"excalidraw", "version":2, "source":"cutboard-native-test",
            "elements":case.elements, "appState":{}, "files":{}
        }))
        .unwrap(),
    )
    .unwrap();
    service.call("import_file", json!({"path":path}));
    service.call("select", json!({"ids":[]}));
    service.call(
        "set_viewport",
        json!({"zoom":case.zoom,"scrollX":case.scroll[0],"scrollY":case.scroll[1]}),
    );
    service.call("save", json!({}));
    let scene = service.call("get_scene", json!({}));
    let before = service.call("get_state", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(149),
        Some("native_freehand_projection"),
        platform.text_system(),
        Box::new(gpui_platform::current_headless_renderer),
        assets::Assets,
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_scale_factor_change(case.scale);
    cx.simulate_resize(size(px(1440.), px(900.)));
    let region = [560, 390, 260, 200];
    for theme in ["light", "dark"] {
        service.call("set_viewport", json!({"theme":theme}));
        wait_for(cx, &editor, "source-snapped freehand", |e| {
            e.snapshot.as_ref().is_some_and(|snapshot| {
                snapshot.ui["theme"] == theme
                    && snapshot.ui["scale"] == case.scale
                    && snapshot.ui["width"] == 1440
            }) && e
                .layers
                .iter()
                .any(|layer| layer.layer.id == id && layer.layer.pixel_snap.is_some())
        });
        let original = cx.read_entity(&editor, |e, _| e.layers.clone());
        let layer = &original
            .iter()
            .find(|layer| layer.layer.id == id)
            .unwrap()
            .layer;
        let snap = layer.pixel_snap.as_ref().unwrap();
        assert_eq!(snap.origin, case.snap.origin);
        assert_eq!(snap.center, case.snap.center);
        assert_eq!(snap.padding, case.snap.padding);
        assert_eq!(snap.angle, case.snap.angle);
        assert!(snap.shared_anchor.is_none() && layer.fixed_hole.is_none());
        let snapped = capture(cx, &format!("freehand-{theme}-snapped"), region);
        let mut controls = original
            .iter()
            .map(|layer| (*layer.layer).clone())
            .collect::<Vec<_>>();
        for layer in &mut controls {
            if layer.id == id {
                layer.pixel_snap = None;
                layer.x += case.offset[0] / case.zoom;
                layer.y += case.offset[1] / case.zoom;
            }
        }
        let mut renderer = render::Renderer::new();
        let controls = renderer.prepare(&controls, case.zoom).unwrap();
        cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.layers = controls;
                cx.notify();
            })
        });
        draw(cx, &editor);
        let control = capture(cx, &format!("freehand-{theme}-source-placement"), region);
        let [left, top, width, height] = region;
        let a = image::imageops::crop_imm(&snapped, left, top, width, height).to_image();
        let b = image::imageops::crop_imm(&control, left, top, width, height).to_image();
        let background = a.get_pixel(0, 0).0;
        let ink = a
            .pixels()
            .filter(|pixel| {
                (0..3).any(|channel| pixel.0[channel].abs_diff(background[channel]) > 24)
            })
            .count();
        assert!(ink > 500, "The freehand capture omitted the stroke");
        let differences = a.pixels().zip(b.pixels()).filter(|(a, b)| a != b).count();
        assert_eq!(
            differences, 0,
            "{theme}: freehand differs from actual source blit placement"
        );
        cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.layers = original;
                cx.notify();
            })
        });
        draw(cx, &editor);
    }
    let after_scene = service.call("get_scene", json!({}));
    assert_eq!(after_scene["elements"], scene["elements"]);
    assert_eq!(after_scene["files"], scene["files"]);
    let after = service.call("get_state", json!({}));
    assert_eq!(after["dirty"], false);
    assert_eq!(after["canUndo"], before["canUndo"]);
    assert_eq!(after["canRedo"], before["canRedo"]);
}

fn ink_center(image: &image::RgbaImage, region: [u32; 4]) -> [f64; 2] {
    let [left, top, width, height] = region;
    let background = image.get_pixel(left, top).0;
    let (mut weight, mut x_sum, mut y_sum) = (0., 0., 0.);
    for y in top..top + height {
        for x in left..left + width {
            let pixel = image.get_pixel(x, y).0;
            let ink = (0..3)
                .map(|channel| f64::from(pixel[channel].abs_diff(background[channel])))
                .sum::<f64>();
            weight += ink;
            x_sum += (f64::from(x) + 0.5) * ink;
            y_sum += (f64::from(y) + 0.5) * ink;
        }
    }
    assert!(weight > 100_000., "The native capture omitted the text");
    [x_sum / weight, y_sum / weight]
}

fn capture(cx: &mut gpui::VisualTestContext, name: &str, region: [u32; 4]) -> image::RgbaImage {
    let image = cx.update(|window, _| window.render_to_image().expect("GPU readback failed"));
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        fs::create_dir_all(&directory).unwrap();
        image.save(directory.join(format!("{name}.png"))).unwrap();
        let [left, top, width, height] = region;
        image::imageops::crop_imm(&image, left, top, width, height)
            .to_image()
            .save(directory.join(format!("{name}-ink.png")))
            .unwrap();
    }
    image
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_free_text_gpu_uses_source_origin_and_keeps_pinch_unsnapped() {
    let region = [560, 400, 370, 160];
    let output = std::process::Command::new("bun")
        .arg("tests/fixtures/canvas-projection.ts")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let case = serde_json::from_slice::<Vec<SourceCase>>(&output.stdout)
        .unwrap()
        .into_iter()
        .find(|case| case.name == "free-text-gpu-half-tie")
        .expect("Missing pinned-source free-text GPU fixture");
    let service = Service::start();
    service.call("create_elements", json!({"elements":[case.element]}));
    service.call("select", json!({"ids":[]}));
    service.call(
        "set_viewport",
        json!({"zoom":case.zoom,"scrollX":case.scroll[0],"scrollY":case.scroll[1]}),
    );
    service.call("save", json!({}));
    let scene = service.call("get_scene", json!({}));
    let before = service.call("get_state", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(141),
        Some("native_free_text_projection"),
        platform.text_system(),
        Box::new(gpui_platform::current_headless_renderer),
        assets::Assets,
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_scale_factor_change(case.scale);
    cx.simulate_resize(size(px(1440.), px(900.)));
    for theme in ["light", "dark"] {
        service.call("set_viewport", json!({"theme":theme}));
        wait_for(cx, &editor, "source-snapped free text", |e| {
            e.snapshot
                .as_ref()
                .is_some_and(|snapshot| snapshot.ui["theme"] == theme)
                && e.layers
                    .iter()
                    .any(|layer| layer.layer.pixel_snap.is_some())
        });
        let snapped = capture(cx, &format!("free-text-{theme}-snapped"), region);
        cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.pinch = Some(PinchGesture {
                    zoom: e.zoom,
                    scroll: e.scroll,
                    scale: 1.,
                    anchor: (0., 0.),
                });
                cx.notify();
            });
        });
        draw(cx, &editor);
        let pinch = capture(cx, &format!("free-text-{theme}-pinch"), region);
        let (snapped_center, pinch_center) =
            (ink_center(&snapped, region), ink_center(&pinch, region));
        eprintln!(
            "{theme} free-text ink shift: native [{}, {}], source [{}, {}] backing pixels",
            snapped_center[0] - pinch_center[0],
            snapped_center[1] - pinch_center[1],
            case.offset[0] * f64::from(case.scale),
            case.offset[1] * f64::from(case.scale)
        );
        for axis in 0..2 {
            let actual = snapped_center[axis] - pinch_center[axis];
            let expected = case.offset[axis] * f64::from(case.scale);
            assert!(
                expected.abs() > 0.4,
                "The source fixture must expose a visible half-pixel phase"
            );
            assert!(
                (actual - expected).abs() < 0.08,
                "{theme} axis{axis}: native ink shift {actual}, source {expected}"
            );
        }
        cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.pinch = None;
                cx.notify();
            });
        });
        draw(cx, &editor);
    }
    let after_scene = service.call("get_scene", json!({}));
    assert_eq!(after_scene["elements"], scene["elements"]);
    assert_eq!(after_scene["files"], scene["files"]);
    let after = service.call("get_state", json!({}));
    assert_eq!(after["dirty"], false);
    assert_eq!(after["canUndo"], before["canUndo"]);
    assert_eq!(after["canRedo"], before["canRedo"]);
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_bound_text_gpu_uses_separate_source_origins_and_keeps_editing_body_still() {
    let mut cases = Vec::new();
    for fixture in [
        "tests/fixtures/canvas-projection.ts",
        "tests/fixtures/bound-shape-projection.ts",
    ] {
        let output = std::process::Command::new("bun")
            .arg(fixture)
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{fixture}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        cases.extend(serde_json::from_slice::<Vec<SourceCase>>(&output.stdout).unwrap());
    }
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(143),
        Some("native_bound_text_projection"),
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
    let region = [590, 435, 390, 220];
    for (pair, prefix) in [
        ("bound-text-gpu-half-tie", "bound-text"),
        ("bound-diamond-gpu", "bound-diamond"),
        ("bound-ellipse-gpu", "bound-ellipse"),
    ] {
        let body = cases
            .iter()
            .find(|case| case.name == format!("{pair}-body"))
            .unwrap();
        let label = cases
            .iter()
            .find(|case| case.name == format!("{pair}-label"))
            .unwrap();
        assert_ne!(
            body.offset, label.offset,
            "The fixture must need independent corrections"
        );
        assert_eq!(body.scale, 1.5);
        assert_eq!(label.scale, body.scale);
        let fixture = service.directory.join("source-projection.excalidraw");
        fs::write(
            &fixture,
            serde_json::to_vec(&json!({
                "type":"excalidraw", "version":2, "source":"cutboard-native-test",
                "elements":body.elements.as_ref().unwrap(), "appState":{}, "files":{}
            }))
            .unwrap(),
        )
        .unwrap();
        service.call("import_file", json!({"path":fixture}));
        service.call("select", json!({"ids":[]}));
        service.call(
            "set_viewport",
            json!({"zoom":body.zoom,"scrollX":body.scroll[0],"scrollY":body.scroll[1]}),
        );
        service.call("save", json!({}));
        let scene = service.call("get_scene", json!({}));
        let before = service.call("get_state", json!({}));
        let body_id = body.element["id"].as_str().unwrap();
        let label_id = label.element["id"].as_str().unwrap();
        for case in [body, label] {
            let element = scene["elements"]
                .as_array()
                .unwrap()
                .iter()
                .find(|element| element["id"] == case.element["id"])
                .unwrap();
            for key in ["x", "y", "width", "height", "containerId", "textAlign"] {
                assert_eq!(
                    element[key], case.element[key],
                    "The loaded source fixture changed {key}"
                );
            }
        }
        for theme in ["light", "dark"] {
            service.call("set_viewport", json!({"theme":theme}));
            wait_for(cx, &editor, "independent bound text source layers", |e| {
                e.snapshot
                    .as_ref()
                    .is_some_and(|snapshot| snapshot.ui["theme"] == theme)
                    && [body_id, label_id].iter().all(|id| {
                        e.layers
                            .iter()
                            .any(|layer| layer.layer.id == *id && layer.layer.pixel_snap.is_some())
                    })
            });
            let original_layers = cx.read_entity(&editor, |e, _| e.layers.clone());
            let snapped = capture(cx, &format!("{prefix}-{theme}-snapped"), region);
            cx.update(|_, cx| {
                editor.update(cx, |e, cx| {
                    e.pinch = Some(PinchGesture {
                        zoom: e.zoom,
                        scroll: e.scroll,
                        scale: 1.,
                        anchor: (0., 0.),
                    });
                    cx.notify();
                })
            });
            draw(cx, &editor);
            let pinch = capture(cx, &format!("{prefix}-{theme}-pinch"), region);
            assert_ne!(
                snapped, pinch,
                "The fixture must expose the native snap phase"
            );
            // Compare native snapping with raw vectors translated by independently
            // observed source blit offsets. This keeps glyph antialiasing out of the oracle.
            cx.update(|_, cx| {
                editor.update(cx, |e, cx| {
                    for layer in &mut e.layers {
                        if let Some(case) = [body, label]
                            .into_iter()
                            .find(|case| case.element["id"] == layer.layer.id)
                        {
                            let layer = std::sync::Arc::make_mut(&mut layer.layer);
                            layer.x += case.offset[0] / case.zoom;
                            layer.y += case.offset[1] / case.zoom;
                            layer.pixel_snap = None;
                        }
                    }
                    cx.notify();
                })
            });
            draw(cx, &editor);
            let source_placed = capture(cx, &format!("{prefix}-{theme}-source-placement"), region);
            let [left, top, width, height] = region;
            assert_eq!(
                image::imageops::crop_imm(&snapped, left, top, width, height).to_image(),
                image::imageops::crop_imm(&source_placed, left, top, width, height).to_image(),
                "The native layer projection differs from actual source blit placement"
            );
            cx.update(|_, cx| {
                editor.update(cx, |e, cx| {
                    e.layers = original_layers;
                    e.pinch = None;
                    cx.notify();
                })
            });
            draw(cx, &editor);
            service.call("select", json!({"ids":[body_id]}));
            wait_for(cx, &editor, "selected text container", |e| {
                e.snapshot.as_ref().is_some_and(|snapshot| {
                    snapshot.ui["selectedIds"]
                        .as_array()
                        .is_some_and(|ids| ids.iter().any(|id| id == body_id))
                })
            });
            cx.simulate_keystrokes("enter");
            wait_for(cx, &editor, "native bound text edit", |e| {
                matches!(&e.dialog, Some(Dialog::Text { id, .. }) if id == label_id)
                    && e.editing_layer
                        .as_ref()
                        .is_some_and(|layer| layer.layer.pixel_snap.is_some())
            });
            let editing = capture(cx, &format!("{prefix}-{theme}-editing"), region);
            assert_eq!(
                image::imageops::crop_imm(&snapped, 650, 448, 250, 10).to_image(),
                image::imageops::crop_imm(&editing, 650, 448, 250, 10).to_image(),
                "Entering text edit moved the container's top edge"
            );
            cx.simulate_keystrokes("escape");
            wait_for(cx, &editor, "bound text editing finished", |e| {
                e.dialog.is_none()
                    && e.snapshot
                        .as_ref()
                        .is_some_and(|s| s.ui["textSessionId"].is_null())
            });
            service.call("select", json!({"ids":[]}));
        }
        let after_scene = service.call("get_scene", json!({}));
        assert_eq!(after_scene["elements"], scene["elements"]);
        assert_eq!(after_scene["files"], scene["files"]);
        let after = service.call("get_state", json!({}));
        assert_eq!(after["dirty"], false);
        assert_eq!(after["canUndo"], before["canUndo"]);
        assert_eq!(after["canRedo"], before["canRedo"]);
    }
}
