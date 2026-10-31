use super::*;
use crate::font_picker_tests::catalog_ready;
use crate::native_tests::{QuitOnDrop, Service, wait_for};
use gpui::{AppContext, TestAppContext, TestDispatcher, VisualTestContext};
use std::sync::Arc;

fn with_editor(service: &Service, run: impl FnOnce(&Entity<Editor>, &mut VisualTestContext)) {
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(841),
        Some("font_selection"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(1200.)));
    wait_for(cx, &editor, "font selection snapshot", |editor| {
        editor.snapshot.is_some()
    });
    run(&editor, cx);
}

#[test]
fn native_font_picker_targets_selected_bound_and_editing_text_without_changing_content() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[
            {"id":"free","type":"text","x":400,"y":300,"text":"Free","fontFamily":5},
            {"id":"container","type":"rectangle","x":500,"y":300,"width":160,"height":100},
            {"id":"other","type":"text","x":700,"y":300,"text":"Other","fontFamily":6},
            {"id":"deleted","type":"text","x":800,"y":300,"text":"Deleted","fontFamily":8}
        ]}),
    );
    service.call(
        "add_text",
        json!({"containerId":"container","text":"Bound","style":{"fontFamily":7}}),
    );
    service.call("delete_elements", json!({"ids":["deleted"]}));
    service.call("select", json!({"ids":["free","container"]}));
    service.call("save", json!({}));
    let before = service.call("get_scene", json!({}));
    with_editor(&service, |editor, cx| {
        let mut snapshot = cx.read_entity(editor, |editor, _| {
            editor.snapshot.as_ref().unwrap().clone()
        });
        let default = snapshot.ui["style"]["fontFamily"].as_u64();
        for (ids, editing, families, selected) in [
            (json!(["free", "container"]), Value::Null, vec![5, 7], None),
            (json!(["container"]), Value::Null, vec![7], Some(7)),
            (json!(["free", "free"]), Value::Null, vec![5], Some(5)),
            (json!(["other"]), json!("free"), vec![5, 6], None),
            (json!([]), json!("other"), vec![6], Some(6)),
            (json!(["deleted"]), Value::Null, vec![], default),
            (json!([]), Value::Null, vec![], default),
        ] {
            Arc::make_mut(&mut snapshot.ui)["selectedIds"] = ids;
            Arc::make_mut(&mut snapshot.ui)["editingTextId"] = editing;
            editor.update(cx, |editor, _| {
                editor.font_picker.open = true;
                editor.font_picker_snapshot(&snapshot, true);
                assert_eq!(editor.font_picker.families, BTreeSet::from([5, 6, 7]));
                assert_eq!(
                    editor.font_picker.target_families,
                    families.into_iter().collect()
                );
                assert_eq!(editor.font_picker.selected, selected);
                let request = editor.font_picker.request;
                editor.font_picker_snapshot(&snapshot, false);
                assert_eq!(editor.font_picker.request, request);
                Arc::make_mut(&mut snapshot.ui)["localeRevision"] = json!(request + 1);
                editor.font_picker_snapshot(&snapshot, false);
                assert_eq!(editor.font_picker.request, request + 1);
            });
        }
        editor.update(cx, |editor, _| editor.dismiss_font_picker());
    });
    let after = service.call("get_scene", json!({}));
    assert_eq!(after["elements"], before["elements"]);
    assert_eq!(after["files"], before["files"]);
    assert_eq!(service.call("get_state", json!({}))["dirty"], false);
}

#[test]
#[ignore = "manual native font-picker benchmark"]
fn benchmark_font_picker_open() {
    let count: usize = std::env::var("CUTBOARD_FONT_BENCH_COUNT")
        .unwrap_or_else(|_| "5000".into())
        .parse()
        .expect("CUTBOARD_FONT_BENCH_COUNT must be an integer");
    assert!((1..=10000).contains(&count));
    let service = Service::start();
    let elements: Vec<_> = (0..count)
        .map(|index| {
            json!({
                "id":format!("text-{index}"),"type":"text","x":440,"y":300,"text":"A","fontFamily":5
            })
        })
        .collect();
    service.call("create_elements", json!({"elements":elements}));
    service.call("save", json!({}));
    with_editor(&service, |editor, cx| {
        wait_for(cx, editor, "selected benchmark text", |editor| {
            editor.ids().len() == count
        });
        let mut samples = Vec::new();
        for index in 0..20 {
            let elapsed = cx.update(|window, cx| {
                editor.update(cx, |editor, cx| {
                    editor.dismiss_font_picker();
                    let start = Instant::now();
                    editor.open_font_picker(window, cx);
                    let elapsed = start.elapsed().as_secs_f64() * 1000.;
                    assert_eq!(editor.font_picker.target_families, BTreeSet::from([5]));
                    assert_eq!(editor.font_picker.selected, Some(5));
                    elapsed
                })
            });
            catalog_ready(cx, editor);
            if index >= 5 {
                samples.push(elapsed);
            }
        }
        println!(
            "FONT_BENCH {}",
            json!({
                "scope":"synchronous Editor::open_font_picker including snapshot clone, native input setup, target lookup, catalog request enqueue and focus; excludes async catalog response and painting",
                "texts":count,"selected":count,"warmup":5,"samplesMs":samples
            })
        );
        editor.update(cx, |editor, _| editor.dismiss_font_picker());
    });
}
