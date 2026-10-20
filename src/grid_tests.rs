use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, TestAppContext, TestDispatcher};
use std::{process::Command, time::Instant};

fn source_grid(parameters: &Value) -> image::RgbaImage {
    let output = Command::new("bun")
        .arg("tests/fixtures/grid-projection.ts")
        .arg(parameters.to_string())
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "Source grid fixture failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::load_from_memory(&output.stdout).unwrap().to_rgba8()
}

#[test]
#[ignore = "requires a working GPUI GPU or software GPU backend"]
fn native_grid_gpu_matches_source_projection_and_dash_phase() {
    let service = Service::start();
    service.call("set_interface", json!({"zenMode":true}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(76),
        Some("native_grid_gpu"),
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
    wait_for(cx, &editor, "fractional-DPR grid viewport", |editor| {
        editor.interface("zenMode")
            && editor.snapshot.as_ref().is_some_and(|state| {
                state.ui["width"] == 1440 && state.ui["height"] == 900 && state.ui["scale"] == 1.5
            })
    });

    let mut times = Vec::new();
    for theme in ["light", "dark"] {
        for zoom in [0.25, 1., 4.] {
            // Negative and positive half-device-pixel ties exercise source pan snapping.
            let scroll = (-100.5 / (zoom * 1.5), 17.5 / (zoom * 1.5));
            service.call("set_viewport", json!({"zoom":zoom,"scrollX":scroll.0,"scrollY":scroll.1,"theme":theme,"gridSize":20}));
            wait_for(
                cx,
                &editor,
                "source grid strokes for requested viewport",
                |editor| {
                    editor.zoom == zoom
                        && editor.scroll == scroll
                        && editor.snapshot.as_ref().is_some_and(|state| {
                            state.ui["theme"] == theme
                                && state.ui["gridLines"]
                                    .as_array()
                                    .is_some_and(|lines| !lines.is_empty())
                        })
                },
            );
            let parameters = json!({"width":1440,"height":900,"scale":1.5,"zoom":zoom,"scrollX":scroll.0,"scrollY":scroll.1,"theme":theme,"gridSize":20});
            let source = source_grid(&parameters);
            let native =
                cx.update(|window, _| window.render_to_image().expect("Grid GPU readback failed"));
            assert_eq!(native.dimensions(), source.dimensions());
            if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
                let directory = PathBuf::from(directory);
                std::fs::create_dir_all(&directory).unwrap();
                native
                    .save(directory.join(format!("grid-{theme}-zoom{zoom}-native.png")))
                    .unwrap();
                source
                    .save(directory.join(format!("grid-{theme}-zoom{zoom}-source.png")))
                    .unwrap();
            }
            let (mut maximum, mut difference, mut different) = (0_u8, 0_u64, 0_usize);
            let mut count = 0_u64;
            // Zen's exit control is outside this unoccluded canvas crop.
            for y in 240..1050 {
                for x in 480..1680 {
                    let actual = native.get_pixel(x, y).0;
                    let expected = source.get_pixel(x, y).0;
                    let delta = actual
                        .into_iter()
                        .zip(expected)
                        .map(|(a, b)| a.abs_diff(b))
                        .max()
                        .unwrap();
                    maximum = maximum.max(delta);
                    difference += u64::from(delta);
                    different += usize::from(delta > 1);
                    count += 1;
                }
            }
            let mean = difference as f64 / count as f64;
            eprintln!(
                "grid theme={theme} zoom={zoom} DPR=1.5 crop_pixels={count} max_delta={maximum} mean_delta={mean:.6} pixels_delta_gt1={different}"
            );
            // GPUI GPU coverage and Skia differ by one 8-bit rounding step.
            // A displaced stroke, wrong color or wrong dash phase exceeds it.
            assert!(
                maximum <= 1,
                "Native/source grid differs beyond antialiasing: {parameters}"
            );
            if theme == "dark" && zoom == 1. {
                for _ in 0..5 {
                    let start = Instant::now();
                    draw(cx, &editor);
                    times.push(start.elapsed().as_secs_f64() * 1000.);
                }
            }
        }
    }
    times.sort_by(f64::total_cmp);
    eprintln!(
        "grid native draw 1440x900 zoom=1 DPR=1.5 (CPU frame build/submit, no GPU readback): median_ms={:.3} max_ms={:.3} samples={times:?}",
        times[2], times[4]
    );
    assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
}
