use super::*;

const FIRST: &str = "12345678-1234-1234-1234-123456789abc";
const SECOND: &str = "12345678-1234-1234-1234-123456789abd";
const PRECISE: Rgba = [
    0.123456789012345,
    0.987654321098765,
    0.345678901234567,
    0.456789012345678,
];

#[test]
fn color_records_preserve_native_doubles_and_expire_request_authority() {
    let record = json!({"id":FIRST,"popupId":null,"rgba":PRECISE});
    let parsed = parse_records(json!([record.clone()])).unwrap();
    assert_eq!(parsed[0].rgba, PRECISE);
    assert_eq!(hex(PRECISE), "#1ffc5874");
    assert_eq!(
        rgba("#1ffc5874").unwrap(),
        [31., 252., 88., 116.].map(|v| v / 255.)
    );
    assert_eq!(rgba("#0088cc").unwrap(), [0., 136. / 255., 204. / 255., 1.]);
    for invalid in ["", "#123", "#1234567", "#123456789", "#abcdefgg", "red"] {
        assert!(rgba(invalid).is_err(), "Accepted {invalid}");
    }
    for channels in [
        json!([0, 0, 1]),
        json!([0, 0, 0, 1, 1]),
        json!([0, -0.01, 0, 1]),
        json!([0, 0, 1.01, 1]),
        json!([0, 0, 0, null]),
    ] {
        let mut invalid = record.clone();
        invalid["rgba"] = channels;
        assert!(parse_records(json!([invalid])).is_err());
    }
    let invalid = Record {
        id: FIRST.into(),
        popup_id: None,
        rgba: [f64::NAN, 0., 0., 1.],
    };
    assert!(invalid.validate().is_err());
    assert!(parse_records(json!([{"id":"invalid","popupId":null,"rgba":[0,0,0,1]}])).is_err());
    assert!(parse_records(json!([record, {"id":SECOND,"popupId":null,"rgba":[0,0,0,1]}])).is_err());
    let mut state = State::default();
    state.replace(parsed);
    state
        .requests
        .insert(1, Request::Preview { id: FIRST.into() });
    state.requests.insert(
        2,
        Request::Terminal {
            id: FIRST.into(),
            finish: false,
        },
    );
    assert!(state.preview_pending(FIRST));
    assert!(state.terminal_pending(FIRST));
    state.clear();
    assert!(!state.contains(FIRST));
    assert!(state.complete(1).is_none());
    assert!(state.complete(2).is_none());
}

#[test]
fn browser_picker_has_no_drawing_eyedropper_and_distinguishes_edits_from_updates() {
    use gpui::{AppContext, TestAppContext, TestDispatcher};

    struct PickerView(gpui::Entity<color_picker::ColorPicker>);
    impl Render for PickerView {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div().child(self.0.clone())
        }
    }
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(158),
        Some("browser_color_picker"),
        platform.text_system(),
    );
    app.update(text_input::bind_keys);
    let (view, cx) = app.add_window_view(|_, cx| {
        PickerView(color_picker::ColorPicker::create_browser(&hex(PRECISE), false, cx).unwrap())
    });
    let picker = cx.read_entity(&view, |view, _| view.0.clone());
    cx.simulate_resize(size(px(320.), px(600.)));
    cx.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
    });
    assert!(
        cx.debug_bounds("color-control-2").is_some(),
        "The native browser chooser permits alpha"
    );
    assert!(cx.debug_bounds("color-eyedropper").is_none());
    assert_eq!(
        cx.read_entity(&picker, |picker, cx| picker.edited_color(cx).unwrap()),
        None
    );
    cx.update(|window, cx| picker.focus_handle(cx).focus(window, cx));
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("#00ff0080");
    cx.run_until_parked();
    assert_eq!(
        cx.read_entity(&picker, |picker, cx| picker.edited_color(cx).unwrap()),
        Some("#00ff0080".into())
    );
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("#12");
    cx.run_until_parked();
    assert!(
        cx.read_entity(&picker, |picker, cx| picker.edited_color(cx))
            .is_err()
    );
    cx.update(|window, cx| {
        picker.update(cx, |picker, cx| {
            picker.set_color("#12345678", window, cx).unwrap()
        })
    });
    cx.run_until_parked();
    assert_eq!(
        cx.read_entity(&picker, |picker, cx| picker.edited_color(cx).unwrap()),
        None
    );
}

#[test]
#[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
fn native_browser_colors_share_preview_finish_cancel_and_preserve_drawing() {
    use crate::native_tests::{QuitOnDrop, Service, draw, wait_for};
    use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};

    fn agent(
        cx: &mut VisualTestContext,
        editor: &Entity<Editor>,
        service: &Service,
        method: &'static str,
        params: Value,
    ) -> Value {
        let socket = service.socket.clone();
        let request = std::thread::spawn(move || ipc::request(&socket, method, params));
        wait_for(cx, editor, "agent browser color command", |_| {
            request.is_finished()
        });
        request.join().unwrap().unwrap()
    }
    fn source_click(
        cx: &mut VisualTestContext,
        editor: &Entity<Editor>,
        service: &Service,
        x: f64,
        y: f64,
    ) {
        for phase in ["down", "up"] {
            agent(
                cx,
                editor,
                service,
                "embed_browser",
                json!({"id":"color-source","operation":"pointer","input":{"phase":phase,"x":x,"y":y}}),
            );
        }
    }
    fn open(cx: &VisualTestContext, editor: &Entity<Editor>) -> (u64, String) {
        cx.read_entity(editor, |e, _| match &e.dialog {
            Some(Dialog::BrowserColor(open)) => (open.epoch, open.record.id.clone()),
            _ => panic!("Expected a native browser color chooser"),
        })
    }
    fn pixel(e: &Editor, child: bool) -> Option<[u8; 4]> {
        let browser = e.browser.as_ref()?;
        let image = if child {
            browser.popup_image.as_ref()?
        } else {
            browser.image.as_ref()?
        };
        let width = image.size(0).width.0 as usize;
        let logical = if child {
            e.popup_bounds.get().size.width
        } else {
            e.bounds.get().size.width
        };
        let scale = width as f64 / f64::from(logical);
        let (x, y) = if child { (330., 300.) } else { (450., 420.) };
        let offset = (((y * scale).floor() as usize) * width + (x * scale).floor() as usize) * 4;
        image.as_bytes(0)?.get(offset..offset + 4)?.try_into().ok()
    }
    fn click(cx: &mut VisualTestContext, editor: &Entity<Editor>, selector: &'static str) {
        draw(cx, editor);
        let bounds = cx
            .debug_bounds(selector)
            .unwrap_or_else(|| panic!("Missing {selector}"));
        cx.simulate_click(bounds.center(), Modifiers::none());
    }

    let service = Service::start();
    let child = "<!doctype html><meta charset=utf-8><title>Page color child</title><style>html,body{margin:0;height:100%;background:#0088cc}input{position:absolute;left:20px;top:20px;width:120px;height:44px}</style><input type=color value=#123456 oninput=\"document.body.style.background=this.value\">";
    let child_literal = serde_json::to_string(child)
        .unwrap()
        .replace('&', "&amp;")
        .replace('"', "&quot;");
    let html = format!(
        "<!doctype html><meta charset=utf-8><style>html,body{{margin:0;height:100%;background:#112233}}input,button{{position:absolute;left:20px;width:120px;height:44px}}</style><input type=color value=#123456 style='top:20px' oninput=\"document.body.style.background=this.value\"><button style='top:90px' onclick=\"const p=window.open('','page-colors');p.document.write({child_literal});p.document.close()\">Open child</button>"
    );
    service.call("create_elements", json!({"elements":[{"id":"color-source","type":"iframe","x":300,"y":160,"width":160,"height":300,"customData":{"generationData":{"status":"done","html":html}}}]}));
    service.call("select", json!({"ids":[]}));
    service.call("set_active_embed", json!({"id":"color-source"}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(159),
        Some("native_browser_colors"),
        platform.text_system(),
        Box::new(gpui_platform::current_headless_renderer),
        assets::Assets,
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(476.), px(524.)));
    wait_for(cx, &editor, "actual source color page", |e| {
        e.browser.as_ref().is_some_and(|browser| browser.loaded())
            && pixel(e, false) == Some([51, 34, 17, 255])
    });
    let before = service.call("get_state", json!({}));
    let form = cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            e.start_property("link", json!("preserved page-color draft"), vec![], cx);
            match &e.dialog {
                Some(Dialog::Property { input, .. }) => input.clone(),
                _ => unreachable!(),
            }
        })
    });
    source_click(cx, &editor, &service, 340., 200.);
    wait_for(cx, &editor, "color request waits behind native form", |e| {
        e.browser_color_chooser.records.len() == 1
    });
    cx.read_entity(&editor, |e, cx| {
        assert!(matches!(&e.dialog,Some(Dialog::Property{input,..})if input==&form));
        assert_eq!(form.read(cx).content.as_ref(), "preserved page-color draft");
    });
    cx.update(|window, cx| editor.update(cx, |e, cx| e.cancel_dialog(window, cx)));
    wait_for(cx, &editor, "native browser color picker", |e| {
        matches!(e.dialog, Some(Dialog::BrowserColor(_)))
    });
    draw(cx, &editor);
    assert!(cx.debug_bounds("color-eyedropper").is_none());
    assert!(cx.debug_bounds("color-control-2").is_some());
    for (key, backwards) in [("tab", false), ("shift-tab", true)] {
        for step in 1..=12 {
            cx.simulate_keystrokes(key);
            cx.update(|window, cx| {
                let Some(Dialog::BrowserColor(open)) = &editor.read(cx).dialog else {
                    panic!("Tab dismissed the browser color picker");
                };
                let controls = open
                    .picker
                    .read(cx)
                    .control_focus_handles(cx)
                    .into_iter()
                    .chain(open.buttons.iter().cloned())
                    .collect::<Vec<_>>();
                let expected = if backwards {
                    (3 + 12 - step) % 6
                } else {
                    (3 + step) % 6
                };
                assert!(
                    controls[expected].is_focused(window),
                    "{key} step {step} escaped the six picker controls"
                );
            });
        }
    }
    cx.simulate_keystrokes("escape");
    wait_for(
        cx,
        &editor,
        "Escape still cancels after local Tab wrapping",
        |e| e.dialog.is_none() && e.browser_color_chooser.records.is_empty(),
    );
    source_click(cx, &editor, &service, 450., 400.);
    source_click(cx, &editor, &service, 340., 200.);
    wait_for(cx, &editor, "color request after ordinary page blur", |e| {
        matches!(e.dialog, Some(Dialog::BrowserColor(_)))
    });
    let (epoch, first) = open(cx, &editor);
    cx.update(|_, cx| editor.update(cx, |e, cx| {
        e.preview_browser_color(epoch, &first, "#ff0000", cx);
        e.flush_browser_color_preview(cx);
        e.preview_browser_color(epoch, &first, "#0000ff", cx);
        e.preview_browser_color(epoch, &first, "#00ff0080", cx);
        e.flush_browser_color_preview(cx);
        assert_eq!(e.browser_color_chooser.requests.values().filter(|request| matches!(request,Request::Preview{id}if id==&first)).count(), 1);
        assert!(matches!(&e.dialog,Some(Dialog::BrowserColor(open))if open.latest_preview==Some([0.,1.,0.,128./255.])));
    }));
    wait_for(
        cx,
        &editor,
        "latest native preview reaches real page",
        |e| {
            e.browser_color_chooser
                .records
                .first()
                .is_some_and(|record| record.rgba == [0., 1., 0., 128. / 255.])
                && !e.browser_color_chooser.preview_pending(&first)
                && pixel(e, false) == Some([0, 255, 0, 255])
                && matches!(&e.dialog,Some(Dialog::BrowserColor(open))if open.latest_preview.is_none())
        },
    );
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("#ff0000");
    wait_for(cx, &editor, "native hex previews actual source", |e| {
        pixel(e, false) == Some([0, 0, 255, 255])
    });
    click(cx, &editor, "browser-color-cancel");
    wait_for(
        cx,
        &editor,
        "native Cancel restores actual initial value",
        |e| e.dialog.is_none() && pixel(e, false) == Some([86, 52, 18, 255]),
    );

    // WebKitGTK 2.54.1 leaves :open after a custom request ends. A real page
    // blur is required between same-input requests; focus cycling is ineffective.
    source_click(cx, &editor, &service, 450., 400.);
    source_click(cx, &editor, &service, 340., 200.);
    wait_for(
        cx,
        &editor,
        "fresh color request after ordinary page blur",
        |e| matches!(e.dialog, Some(Dialog::BrowserColor(_))),
    );
    let (_, precise) = open(cx, &editor);
    assert_ne!(first, precise);
    assert_eq!(
        agent(
            cx,
            &editor,
            &service,
            "browser_color_chooser",
            json!({"action":"set","chooserId":precise,"rgba":PRECISE})
        )["chooser"]["rgba"],
        json!(PRECISE)
    );
    wait_for(
        cx,
        &editor,
        "exact native doubles reach unedited picker",
        |e| {
            e.browser_color_chooser
                .records
                .first()
                .is_some_and(|record| record.rgba == PRECISE)
                && pixel(e, false) == Some([88, 252, 31, 255])
        },
    );
    cx.read_entity(&editor, |e, cx| {
        let Some(Dialog::BrowserColor(open)) = &e.dialog else {
            unreachable!()
        };
        assert_eq!(open.picker.read(cx).edited_color(cx).unwrap(), None);
        assert!(open.latest_preview.is_none());
    });
    click(cx, &editor, "browser-color-choose");
    wait_for(
        cx,
        &editor,
        "untouched native finish retains page color",
        |e| e.dialog.is_none() && pixel(e, false) == Some([88, 252, 31, 255]),
    );
    source_click(cx, &editor, &service, 450., 400.);
    source_click(cx, &editor, &service, 340., 200.);
    wait_for(cx, &editor, "agent color request", |e| {
        matches!(e.dialog, Some(Dialog::BrowserColor(_)))
    });
    let (_, cancelled) = open(cx, &editor);
    agent(
        cx,
        &editor,
        &service,
        "browser_color_chooser",
        json!({"action":"set","chooserId":cancelled,"rgba":[0,0,1,0.4]}),
    );
    wait_for(
        cx,
        &editor,
        "agent preview is shared with native picker",
        |e| pixel(e, false) == Some([255, 0, 0, 255]),
    );
    agent(
        cx,
        &editor,
        &service,
        "browser_color_chooser",
        json!({"action":"cancel","chooserId":cancelled}),
    );
    wait_for(
        cx,
        &editor,
        "agent cancellation closes only its picker",
        |e| e.dialog.is_none() && pixel(e, false) == Some([88, 252, 31, 255]),
    );
    source_click(cx, &editor, &service, 450., 400.);
    source_click(cx, &editor, &service, 340., 200.);
    wait_for(cx, &editor, "replacement color request", |e| {
        matches!(e.dialog, Some(Dialog::BrowserColor(_)))
    });
    let (_, current) = open(cx, &editor);
    cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            e.decide_browser_color(epoch, &cancelled, Decision::Cancel, cx)
        })
    });
    assert_eq!(
        agent(
            cx,
            &editor,
            &service,
            "browser_color_chooser",
            json!({"action":"finish","chooserId":current,"rgba":[1,0,0,1]})
        )["finished"],
        true
    );
    wait_for(cx, &editor, "agent atomic finish reaches source", |e| {
        e.dialog.is_none() && pixel(e, false) == Some([0, 0, 255, 255])
    });

    source_click(cx, &editor, &service, 340., 280.);
    wait_for(cx, &editor, "actual related color page", |e| {
        e.popup_input_ready()
            && e.browser.as_ref().is_some_and(|browser| {
                browser
                    .popups
                    .selected()
                    .is_some_and(|page| page.title == "Page color child")
            })
            && pixel(e, true) == Some([204, 136, 0, 255])
    });
    let body = cx.debug_bounds("popup-body").unwrap();
    cx.simulate_click(body.origin + point(px(60.), px(40.)), Modifiers::none());
    wait_for(
        cx,
        &editor,
        "related-page native picker",
        |e| matches!(&e.dialog,Some(Dialog::BrowserColor(open))if open.record.popup_id.is_some()),
    );
    cx.simulate_keystrokes("ctrl-a");
    cx.simulate_input("#00aa88");
    wait_for(cx, &editor, "related page displays native preview", |e| {
        pixel(e, true) == Some([136, 170, 0, 255])
    });
    draw(cx, &editor);
    assert!(cx.debug_bounds("color-eyedropper").is_none());
    let choose = cx.debug_bounds("browser-color-choose").unwrap();
    assert!(choose.bottom() <= px(524.) && choose.top() >= px(0.));
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        cx.update(|window, _| window.render_to_image().unwrap())
            .save(directory.join("related-color-chooser-476x524.png"))
            .unwrap();
    }
    click(cx, &editor, "browser-color-choose");
    wait_for(cx, &editor, "native related finish retains color", |e| {
        e.dialog.is_none() && pixel(e, true) == Some([136, 170, 0, 255])
    });
    let assert_unchanged = |before: &Value, after: &Value| {
        for field in ["document", "dirty", "canUndo", "canRedo", "revision"] {
            assert_eq!(after[field], before[field], "Browser color changed {field}");
        }
        assert_eq!(after["ui"]["activeEmbedId"], before["ui"]["activeEmbedId"]);
        assert_eq!(after["ui"]["selectedIds"], before["ui"]["selectedIds"]);
    };
    assert_unchanged(&before, &service.call("get_state", json!({})));
    service.call("set_viewport", json!({"theme":"dark"}));
    wait_for(cx, &editor, "dark native browser controls", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|snapshot| snapshot.ui["theme"] == "dark")
    });
    let before_restart = service.call("get_state", json!({}));
    let body = cx.debug_bounds("popup-body").unwrap();
    cx.simulate_click(body.origin + point(px(300.), px(200.)), Modifiers::none());
    cx.simulate_click(body.origin + point(px(60.), px(40.)), Modifiers::none());
    wait_for(cx, &editor, "color request before helper restart", |e| {
        matches!(e.dialog, Some(Dialog::BrowserColor(_)))
    });
    draw(cx, &editor);
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        cx.update(|window, _| window.render_to_image().unwrap())
            .save(PathBuf::from(directory).join("related-color-chooser-dark-476x524.png"))
            .unwrap();
    }
    let (old_epoch, stale) = open(cx, &editor);
    cx.update(|window, cx| editor.update(cx, |e, cx| e.restart_browser(None, window, cx)));
    wait_for(
        cx,
        &editor,
        "helper restart expires native color authority",
        |e| {
            e.browser_epoch != old_epoch
                && e.dialog.is_none()
                && e.browser_color_chooser.records.is_empty()
                && e.browser.as_ref().is_some_and(|browser| browser.loaded())
        },
    );
    cx.update(|_, cx| {
        editor.update(cx, |e, cx| {
            e.decide_browser_color(old_epoch, &stale, Decision::Cancel, cx)
        })
    });
    let after = service.call("get_state", json!({}));
    assert_unchanged(&before_restart, &after);
    assert_eq!(
        agent(cx, &editor, &service, "browser_audio", json!({}))["muted"],
        true
    );
    assert!(
        cx.read_entity(&editor, |e, _| e.error.is_none()),
        "Unexpected native error: {:?}",
        cx.read_entity(&editor, |e, _| e.error.clone())
    );
}
