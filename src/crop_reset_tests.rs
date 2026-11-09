use super::*;
use crate::native_tests::{QuitOnDrop, Service, draw, wait_for};
use crate::text_input;
use base64::{Engine, engine::general_purpose::STANDARD};
use gpui::{
    Entity, Modifiers, ScrollDelta, ScrollWheelEvent, TestAppContext, TestDispatcher,
    VisualTestContext, point, size,
};
use std::{io::Cursor, time::Instant};

fn fixture(service: &Service, count: usize) {
    let mut pixels = image::RgbaImage::from_pixel(4, 4, image::Rgba([255, 0, 0, 255]));
    for y in 0..4 {
        for x in 2..4 {
            pixels.put_pixel(x, y, image::Rgba([0, 0, 255, 255]));
        }
    }
    let mut png = Cursor::new(Vec::new());
    pixels.write_to(&mut png, image::ImageFormat::Png).unwrap();
    let mut elements: Vec<_> = (0..count + 2)
        .map(|index| {
            json!({
        "id":format!("image-{index}"),"type":"image","x":500+index%20*100,"y":300+index/20*120,"width":40,"height":80,
                "fileId":"pixels","status":"saved","scale":[1,1],"isDeleted":index==count+1,
                "crop":{"x":0,"y":0,"width":2,"height":4,"naturalWidth":4,"naturalHeight":4},
                "customData":{"retained":index}
            })
        })
        .collect();
    elements
        .push(json!({"id":"rectangle","type":"rectangle","x":800,"y":300,"width":80,"height":80}));
    let path = service.directory.join("cropped.excalidraw");
    std::fs::write(&path, json!({"type":"excalidraw","version":2,"elements":elements,"files":{
        "pixels":{"id":"pixels","mimeType":"image/png","created":1,"dataURL":format!("data:image/png;base64,{}",STANDARD.encode(png.into_inner()))}
    }}).to_string()).unwrap();
    service.call("import_file", json!({"path":path}));
    let mut ids: Vec<_> = (0..count)
        .rev()
        .map(|index| format!("image-{index}"))
        .collect();
    ids.push("rectangle".into());
    service.call("select", json!({"ids":ids}));
    service.call("save", json!({}));
}

fn with_editor(
    service: &Service,
    count: usize,
    run: impl FnOnce(&Entity<Editor>, &mut VisualTestContext),
) {
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(843),
        Some("reset_crop"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(1200.)));
    wait_for(cx, &editor, "cropped image selection", |editor| {
        editor.ids().len() == count + 1
    });
    draw(cx, &editor);
    let advanced = cx.debug_bounds("properties-advanced").unwrap();
    cx.simulate_click(advanced.center(), Modifiers::none());
    wait_for(cx, &editor, "advanced properties opened", |editor| {
        editor.interface("inspectorOpen")
    });
    draw(cx, &editor);
    let panel = cx.debug_bounds("properties-scroll").unwrap();
    cx.simulate_event(ScrollWheelEvent {
        position: panel.center(),
        delta: ScrollDelta::Pixels(point(px(0.), px(-10000.))),
        ..Default::default()
    });
    draw(cx, &editor);
    assert!(panel.contains(&cx.debug_bounds("uncrop-image").unwrap().center()));
    run(&editor, cx);
}

fn cropped_count(editor: &Editor) -> usize {
    editor
        .elements()
        .filter(|element| element["type"] == "image" && !element["crop"].is_null())
        .count()
}

#[test]
fn native_reset_crop_over_a_thousand_images_is_atomic_and_keeps_unselected_content() {
    let count = 1001;
    let service = Service::start();
    fixture(&service, count);
    let before = service.call("get_scene", json!({}));
    with_editor(&service, count, |editor, cx| {
        let point = cx.debug_bounds("uncrop-image").unwrap().center();
        cx.simulate_click(point, Modifiers::none());
        wait_for(cx, editor, "all selected image crops reset", |editor| {
            editor.error.is_some() || cropped_count(editor) == 1
        });
        assert!(
            cx.read_entity(editor, |editor, _| editor.error.is_none()),
            "Reset crop failed: {:?}",
            cx.read_entity(editor, |editor, _| editor.error.clone())
        );
        cx.update(|window, cx| window.simulate_next_frame(cx));
        let after = service.call("get_scene", json!({}));
        let originals = before["elements"].as_array().unwrap();
        for element in after["elements"].as_array().unwrap() {
            let original = originals
                .iter()
                .find(|other| other["id"] == element["id"])
                .unwrap();
            if element["type"] == "image"
                && element["isDeleted"] != true
                && element["id"] != format!("image-{count}")
            {
                assert!(element["crop"].is_null());
                assert_eq!(element["width"], 80);
                assert_eq!(element["height"], 80);
                assert_eq!(element["customData"], original["customData"]);
            } else {
                assert_eq!(element, original);
            }
        }
        assert_eq!(after["files"], before["files"]);
        service.call("undo", json!({}));
        wait_for(cx, editor, "one undo restores every crop", |editor| {
            cropped_count(editor) == count + 1 && !editor.snapshot.as_ref().unwrap().dirty
        });
        cx.update(|window, cx| window.simulate_next_frame(cx));
        service.call("redo", json!({}));
        wait_for(cx, editor, "one redo resets every crop", |editor| {
            cropped_count(editor) == 1
        });
        assert!(cx.read_entity(editor, |editor, _| editor.error.is_none()));
    });
}

#[test]
#[ignore = "manual native Reset crop dispatch benchmark"]
fn benchmark_reset_crop_dispatch() {
    let count: usize = std::env::var("CUTBOARD_UNCROP_BENCH_COUNT")
        .unwrap_or_else(|_| "1000".into())
        .parse()
        .unwrap();
    assert!((1..=1000).contains(&count));
    let service = Service::start();
    fixture(&service, count);
    with_editor(&service, count, |editor, cx| {
        let mut samples = Vec::new();
        for index in 0..12 {
            draw(cx, editor);
            let point = cx.debug_bounds("uncrop-image").unwrap().center();
            let start = Instant::now();
            cx.simulate_click(point, Modifiers::none());
            let elapsed = start.elapsed().as_secs_f64() * 1000.;
            wait_for(cx, editor, "benchmark crops reset", |editor| {
                editor.error.is_some() || cropped_count(editor) == 1
            });
            assert!(
                cx.read_entity(editor, |editor, _| editor.error.is_none()),
                "Reset crop benchmark failed: {:?}",
                cx.read_entity(editor, |editor, _| editor.error.clone())
            );
            // The test platform has no frame loop to retire the previous raster tiles.
            cx.update(|window, cx| window.simulate_next_frame(cx));
            service.call("undo", json!({}));
            wait_for(cx, editor, "benchmark crops restored", |editor| {
                cropped_count(editor) == count + 1
            });
            cx.update(|window, cx| window.simulate_next_frame(cx));
            if index >= 3 {
                samples.push(elapsed);
            }
        }
        println!(
            "UNCROP_BENCH {}",
            json!({"scope":"native Reset crop click dispatch including hit testing, ID capture, request construction and enqueue; excludes async engine command completion and paint","images":count,"warmup":3,"samplesMs":samples})
        );
    });
}
