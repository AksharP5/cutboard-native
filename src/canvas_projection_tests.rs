use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{TestAppContext, TestDispatcher};
use std::fs;

#[derive(serde::Deserialize)]
struct SourceCase {
    name: String,
    element: Value,
    zoom: f64,
    scale: f32,
    scroll: [f64; 2],
    offset: [f64; 2],
}

fn ink_center(image: &image::RgbaImage) -> [f64; 2] {
    let background = image.get_pixel(560, 400).0;
    let (mut weight, mut x_sum, mut y_sum) = (0., 0., 0.);
    for y in 400..560 {
        for x in 560..930 {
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

fn capture(cx: &mut gpui::VisualTestContext, name: &str) -> image::RgbaImage {
    let image = cx.update(|window, _| window.render_to_image().expect("GPU readback failed"));
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        fs::create_dir_all(&directory).unwrap();
        image.save(directory.join(format!("{name}.png"))).unwrap();
        image::imageops::crop_imm(&image, 560, 400, 370, 160)
            .to_image()
            .save(directory.join(format!("{name}-ink.png")))
            .unwrap();
    }
    image
}

#[test]
#[ignore = "requires a working GPU or software GPU backend"]
fn native_free_text_gpu_uses_source_origin_and_keeps_pinch_unsnapped() {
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
        let snapped = capture(cx, &format!("free-text-{theme}-snapped"));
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
        let pinch = capture(cx, &format!("free-text-{theme}-pinch"));
        let (snapped_center, pinch_center) = (ink_center(&snapped), ink_center(&pinch));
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
