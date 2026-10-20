use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, Modifiers, TestAppContext, TestDispatcher};

#[test]
fn native_magicframe_more_tool_wraps_selected_shapes_and_starts_generation() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[{"id":"source-shape","type":"rectangle","x":100,"y":120,"width":80,"height":40}]}),
    );
    service.call("select", json!({"ids":["source-shape"]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(80),
        Some("native_magicframe_more_tool"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| {
        let mut editor = service.editor(client, events, window, cx);
        editor.browser_failed = true;
        editor
    });
    cx.simulate_resize(size(px(956.), px(1050.)));
    wait_for(cx, &editor, "source shape selected", |editor| {
        editor.ids() == ["source-shape"]
    });
    draw(cx, &editor);
    let more = cx.debug_bounds("more-tools").unwrap();
    cx.simulate_click(more.center(), Modifiers::none());
    draw(cx, &editor);
    let magicframe = cx.debug_bounds("more-tool-magicframe").unwrap();
    cx.simulate_click(magicframe.center(), Modifiers::none());
    wait_for(cx, &editor, "selection wrapped for generation", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| {
            state.ui["generationJobs"]
                .as_array()
                .is_some_and(|jobs| jobs.len() == 1)
        }) && editor.elements().any(|element| {
            element["type"] == "iframe" && editor.ids().iter().any(|id| element["id"] == *id)
        })
    });
    cx.read_entity(&editor, |editor, _| {
        let frame = editor
            .elements()
            .find(|element| element["type"] == "magicframe")
            .expect("Magic frame wraps the selection");
        assert_eq!(frame["x"], 50.);
        assert_eq!(frame["y"], 70.);
        assert_eq!(frame["width"], 180.);
        assert_eq!(frame["height"], 140.);
        let shape = editor
            .elements()
            .find(|element| element["id"] == "source-shape")
            .unwrap();
        assert_eq!(shape["frameId"], frame["id"]);
        assert_eq!(editor.tool(), "selection");
        assert!(!editor.more_tools);
        assert!(
            editor.error.is_none(),
            "Toolbar generation failed: {:?}",
            editor.error
        );
    });
}

#[test]
fn native_generation_controls_wait_cancel_and_copy_completed_agent_source() {
    let service = Service::start();
    service.call("create_elements", json!({"elements":[
        {"id":"source-frame","type":"magicframe","x":350,"y":120,"width":220,"height":160,"children":[]},
        {"id":"source-shape","type":"rectangle","x":380,"y":150,"width":100,"height":60,"frameId":"source-frame"}
    ]}));
    service.call("select", json!({"ids":["source-frame"]}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(79),
        Some("native_generation_controls"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| {
        let mut editor = service.editor(client, events, window, cx);
        // This mock-platform test exercises controls; ignored embed tests render actual WebKit pages.
        editor.browser_failed = true;
        editor
    });
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_for(cx, &editor, "selected magic frame", |editor| {
        editor.ids() == ["source-frame"]
    });
    let convert = cx
        .debug_bounds("generation-begin")
        .expect("Convert to code button is visible");
    assert!(cx.debug_bounds("generation-agent-required").is_some());
    cx.simulate_click(convert.center(), Modifiers::none());
    wait_for(cx, &editor, "pending generated iframe", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| {
            state.ui["generationJobs"]
                .as_array()
                .is_some_and(|jobs| jobs.len() == 1)
        }) && editor.elements().any(|element| {
            element["type"] == "iframe" && editor.ids().iter().any(|id| element["id"] == *id)
        })
    });
    assert!(cx.debug_bounds("generation-waiting").is_some());
    assert!(cx.debug_bounds("generation-copy-source").is_none());
    let jobs = service.call("get_generations", json!({}));
    assert_eq!(jobs["jobs"].as_array().unwrap().len(), 1);
    let cancelled_id = jobs["jobs"][0]["iframeId"].as_str().unwrap().to_owned();
    let cancel = cx
        .debug_bounds("generation-cancel")
        .expect("Cancel generation button is visible");
    cx.simulate_click(cancel.center(), Modifiers::none());
    wait_for(
        cx,
        &editor,
        "native pending generation cancellation",
        |editor| {
            editor.snapshot.as_ref().is_some_and(|state| {
                state.ui["generationJobs"]
                    .as_array()
                    .is_some_and(Vec::is_empty)
            }) && editor.elements().any(|element| {
                element["id"] == cancelled_id
                    && element["customData"]["generationData"]["code"]
                        == "ERR_GENERATION_INTERRUPTED"
            })
        },
    );
    assert!(
        service.call("get_generations", json!({}))["jobs"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(cx.debug_bounds("generation-cancel").is_none());

    service.call("select", json!({"ids":["source-frame"]}));
    wait_for(cx, &editor, "magic frame selected again", |editor| {
        editor.ids() == ["source-frame"]
    });
    draw(cx, &editor);
    let convert = cx.debug_bounds("generation-begin").unwrap();
    cx.simulate_click(convert.center(), Modifiers::none());
    wait_for(cx, &editor, "second source generation", |editor| {
        editor.snapshot.as_ref().is_some_and(|state| {
            state.ui["generationJobs"]
                .as_array()
                .is_some_and(|jobs| jobs.len() == 1)
        })
    });
    let job = service.call("get_generations", json!({}))["jobs"][0].clone();
    let html = "<!DOCTYPE html><html><body>Agent-generated local page</body></html>";
    // A persistent agent connection explicitly claims and completes native work.
    let (agent, _events) = service.client();
    agent.send("generation_claim", json!({"jobId":job["jobId"]}));
    agent.send(
        "generation_finish",
        json!({"jobId":job["jobId"],"result":{"status":"done","html":html}}),
    );
    wait_for(cx, &editor, "agent-generated canonical HTML", |editor| {
        editor.elements().any(|element| {
            element["id"] == job["iframeId"]
                && element["customData"]["generationData"]["html"] == html
        })
    });
    assert!(cx.debug_bounds("generation-waiting").is_none());
    let copy = cx
        .debug_bounds("generation-copy-source")
        .expect("Copy source button is visible");
    cx.simulate_click(copy.center(), Modifiers::none());
    assert_eq!(
        cx.read_from_clipboard()
            .and_then(|item| item.text())
            .as_deref(),
        Some(html)
    );
    let error = cx.read_entity(&editor, |editor, _| editor.error.clone());
    assert!(error.is_none(), "Generation controls failed: {error:?}");
}
