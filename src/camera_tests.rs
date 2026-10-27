use super::*;
use crate::native_tests::{QuitOnDrop, Service};
use gpui::{AppContext, TestAppContext, TestDispatcher};
use std::time::{Duration, Instant};

#[test]
fn native_camera_converges_for_both_snapshot_and_acknowledgement_orders() {
    let service = Service::start();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(824),
        Some("camera_acknowledgement"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    let (client, source) = service.client();
    let (delivery, events) = async_channel::unbounded();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));

    for (index, snapshot_first) in [true, false].into_iter().enumerate() {
        let zoom = 1.25 + index as f64;
        let scroll = (120. + index as f64, 60. + index as f64);
        let target = service.call(
            "set_viewport",
            json!({"zoom":zoom,"scrollX":scroll.0,"scrollY":scroll.1}),
        )["revision"]
            .as_u64()
            .unwrap();
        let request = 100 + index as u64;
        cx.update(|_, cx| {
            editor.update(cx, |editor, _| {
                editor.zoom = 1.;
                editor.scroll = (100., 50.);
                editor.pending_viewport.set(Some(request));
                editor
                    .client
                    .send_with_context("set_viewport", json!({}), request);
            });
        });

        // Buffer the real IPC events, then deliver each stream in a fixed order.
        let start = Instant::now();
        let mut state = None;
        let mut acknowledgement = None;
        loop {
            match source.try_recv() {
                Ok(ipc::Event::State(update)) if update.snapshot.revision >= target => {
                    state = Some(update);
                }
                Ok(ipc::Event::Result {
                    method,
                    value,
                    context,
                }) if method == "set_viewport" && context == Some(request) => {
                    acknowledgement = Some((value, context));
                }
                Ok(ipc::Event::Error(error) | ipc::Event::CommandError { error, .. }) => {
                    panic!("{error}");
                }
                _ => {}
            }
            if state.as_ref().is_some_and(|update| {
                acknowledgement.as_ref().is_some_and(|(value, _)| {
                    update.snapshot.revision >= value["revision"].as_u64().unwrap()
                })
            }) {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "Missing camera IPC events"
            );
            std::thread::sleep(Duration::from_millis(1));
        }
        let (value, context) = acknowledgement.unwrap();
        let state = ipc::Event::State(state.unwrap());
        let acknowledgement = ipc::Event::Result {
            method: "set_viewport".into(),
            value,
            context,
        };
        let events = if snapshot_first {
            [state, acknowledgement]
        } else {
            [acknowledgement, state]
        };
        for (step, event) in events.into_iter().enumerate() {
            delivery.send_blocking(event).unwrap();
            cx.run_until_parked();
            if step == 0 {
                assert_eq!(
                    cx.read_entity(&editor, |editor, _| (editor.zoom, editor.scroll)),
                    (1., (100., 50.))
                );
            }
        }
        assert_eq!(
            cx.read_entity(&editor, |editor, _| editor.pending_viewport.get()),
            None
        );
        assert_eq!(
            cx.read_entity(&editor, |editor, _| (editor.zoom, editor.scroll)),
            (zoom, scroll)
        );
    }
    let state = service.call("get_state", json!({}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["canUndo"], false);
}
