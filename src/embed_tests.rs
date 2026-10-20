use super::native_tests::{QuitOnDrop, Service, draw, wait_for};
use super::*;
use gpui::{AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext};
use std::time::{Duration, Instant};

const HTML: &str = r#"<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#ff0000;font:20px sans-serif}
button,input{position:absolute;box-sizing:border-box;font:20px sans-serif}
button{left:20px;top:20px;width:140px;height:48px}input{left:20px;top:88px;width:250px;height:40px}
</style><script>function paint(color){document.documentElement.style.background=color;document.body.style.background=color}</script>
<button onclick="paint('#00aa00')">Green</button><input aria-label="Name" value="initial" onkeydown="if(event.key==='x'){event.preventDefault();paint('#ff00ff')}" oninput="paint(this.value==='edited'?'#0000ff':this.value==='日本語😀'?'#800080':'#ffff00')">"#;

fn fixture(service: &Service, overlays: bool) {
    let mut elements = vec![
        json!({"id":"page","type":"iframe","x":400,"y":300,"width":340,"height":260,
        "customData":{"generationData":{"status":"done","html":HTML}}}),
    ];
    if overlays {
        elements.extend([
            json!({"id":"frame","type":"frame","name":"Frame title","x":580,"y":500,"width":120,"height":80,"children":[]}),
            json!({"id":"feedback","type":"rectangle","x":450,"y":440,"width":130,"height":70,"fillStyle":"solid","backgroundColor":"#ffffff","roughness":0}),
            json!({"id":"text","type":"text","text":"Native overlay","x":460,"y":480,"fontSize":30,"fontFamily":2}),
        ]);
    } else {
        elements
            .push(json!({"id":"other","type":"rectangle","x":900,"y":300,"width":80,"height":60}));
    }
    service.call("create_elements", json!({"elements":elements}));
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("save", json!({}));
}

fn browser_pixel(editor: &Editor, x: f64, y: f64) -> Option<[u8; 4]> {
    let image = editor.browser.as_ref()?.image.as_ref()?;
    let size = image.size(0);
    let width = usize::try_from(size.width.0).ok()?;
    let height = usize::try_from(size.height.0).ok()?;
    let scale = width as f64 / f64::from(editor.bounds.get().size.width);
    let (x, y) = ((x * scale).floor() as usize, (y * scale).floor() as usize);
    if x >= width || y >= height {
        return None;
    }
    image
        .as_bytes(0)?
        .get((y * width + x) * 4..(y * width + x + 1) * 4)?
        .try_into()
        .ok()
}

fn click_embed_control(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    selector: &'static str,
) {
    draw(cx, editor);
    let bounds = cx
        .debug_bounds(selector)
        .unwrap_or_else(|| panic!("Missing native embed control: {selector}"));
    cx.simulate_click(bounds.center(), Modifiers::none());
}

fn wait_browser(
    cx: &mut VisualTestContext,
    editor: &Entity<Editor>,
    description: &str,
    condition: impl Fn(&Editor) -> bool,
) {
    let start = Instant::now();
    loop {
        cx.run_until_parked();
        draw(cx, editor);
        if cx.read_entity(editor, |editor, _| condition(editor)) {
            return;
        }
        assert!(
            start.elapsed() < Duration::from_secs(15),
            "Timed out waiting for {description}; UI error: {:?}; browser pixel: {:?}",
            cx.read_entity(editor, |editor, _| editor.error.clone()),
            cx.read_entity(editor, |editor, _| browser_pixel(editor, 700., 530.))
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
#[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
fn native_browser_downloads_save_exact_blob_bytes_without_drawing_changes() {
    let service = Service::start();
    let name = format!("embedded-{}.bin", "x".repeat(240));
    let html = r#"<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:white}a{position:absolute;left:20px;top:20px;width:200px;height:60px;font:20px sans-serif}</style><a download="embedded.bin">Download binary</a><script>document.querySelector('a').href=URL.createObjectURL(new Blob([Uint8Array.from({length:256},(_,i)=>i)],{type:'application/octet-stream'}))</script>"#.replace("embedded.bin", &name);
    service.call("create_elements", json!({"elements":[{"id":"page","type":"iframe","x":400,"y":300,"width":340,"height":260,"customData":{"generationData":{"status":"done","html":html}}}]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(79),
        Some("native_embed_downloads"),
        platform.text_system(),
        Box::new(gpui_platform::current_headless_renderer),
        assets::Assets,
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_browser(cx, &editor, "download page loaded", |e| {
        e.browser.as_ref().is_some_and(|browser| browser.loaded())
    });
    service.call("set_active_embed", json!({"id":"page"}));
    wait_browser(cx, &editor, "download page active", |e| {
        e.browser
            .as_ref()
            .is_some_and(|browser| browser.active_id.as_deref() == Some("page"))
    });
    let before = service.call("get_state", json!({}));
    cx.simulate_click(point(px(470.), px(350.)), Modifiers::none());
    wait_browser(cx, &editor, "blob destination prompt", |e| {
        e.browser_downloads
            .rows()
            .any(|download| download.status == browser_downloads::Status::Requested)
    });
    assert!(
        !cx.did_prompt_for_new_path(),
        "An agent may decide the destination without an orphaned OS picker"
    );
    let id = cx.read_entity(&editor, |e, _| {
        let download = e.browser_downloads.rows().next().unwrap();
        assert_eq!(download.suggested_name, name);
        download.id.clone()
    });
    assert!(cx.debug_bounds("browser-downloads").is_some());
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        cx.simulate_resize(size(px(476.), px(900.)));
        wait_browser(cx, &editor, "narrow download prompt", |e| {
            f64::from(e.bounds.get().size.width) == 476.
        });
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        capture(cx, "narrow downloads popover")
            .save(directory.join("embed-downloads-476-gpu.png"))
            .unwrap();
        cx.simulate_resize(size(px(1440.), px(900.)));
        wait_browser(cx, &editor, "restored download viewport", |e| {
            f64::from(e.bounds.get().size.width) == 1440.
        });
    }
    let save = cx.debug_bounds("download-save").unwrap();
    cx.simulate_click(save.center(), Modifiers::none());
    assert!(cx.did_prompt_for_new_path());
    let existing = service.directory.join("existing.bin");
    std::fs::write(&existing, b"keep existing bytes").unwrap();
    cx.simulate_new_path_selection(|suggested| {
        assert!(suggested.is_absolute());
        Some(existing.clone())
    });
    wait_browser(cx, &editor, "existing destination rejected", |e| {
        e.error
            .as_ref()
            .is_some_and(|error| error.contains("exist"))
    });
    assert_eq!(std::fs::read(&existing).unwrap(), b"keep existing bytes");
    assert!(cx.read_entity(&editor, |e, _| e.browser_downloads.requested(&id)));
    assert!(!cx.did_prompt_for_new_path());
    cx.update(|_, cx| editor.update(cx, |e, _| e.error = None));
    draw(cx, &editor);
    let save = cx.debug_bounds("download-save").unwrap();
    cx.simulate_click(save.center(), Modifiers::none());
    let saved = service.directory.join("saved.bin");
    cx.simulate_new_path_selection(|_| Some(saved.clone()));
    wait_browser(cx, &editor, "download finished", |e| {
        e.browser_downloads.rows().any(|download| {
            download.id == id && download.status == browser_downloads::Status::Finished
        })
    });
    assert_eq!(
        std::fs::read(&saved).unwrap(),
        (0..=255_u8).collect::<Vec<_>>()
    );

    // An agent can save while the human picker is open. Its decision wins;
    // cancelling that stale picker must not cancel the agent's transfer.
    cx.simulate_click(point(px(470.), px(350.)), Modifiers::none());
    wait_browser(cx, &editor, "second blob requested", |e| {
        e.browser_downloads.rows().any(|download| {
            download.id != id && download.status == browser_downloads::Status::Requested
        })
    });
    let second = cx.read_entity(&editor, |e, _| {
        e.browser_downloads
            .rows()
            .find(|download| {
                download.id != id && download.status == browser_downloads::Status::Requested
            })
            .unwrap()
            .id
            .clone()
    });
    let save = cx.debug_bounds("download-save").unwrap();
    cx.simulate_click(save.center(), Modifiers::none());
    assert!(cx.did_prompt_for_new_path());
    let agent_path = service.directory.join("agent.bin");
    let socket = service.socket.clone();
    let input = json!({"action":"save","downloadId":second,"path":agent_path});
    let agent = std::thread::spawn(move || ipc::request(&socket, "browser_download", input));
    wait_browser(cx, &editor, "agent saves during native picker", |e| {
        agent.is_finished()
            && e.browser_downloads.rows().any(|download| {
                download.id == second && download.status == browser_downloads::Status::Finished
            })
    });
    let result = agent.join().unwrap().unwrap();
    assert_eq!(result["download"]["id"], second);
    assert!(matches!(
        result["download"]["status"].as_str(),
        Some("in_progress" | "finished")
    ));
    cx.simulate_new_path_selection(|_| None);
    cx.run_until_parked();
    assert_eq!(
        std::fs::read(&agent_path).unwrap(),
        (0..=255_u8).collect::<Vec<_>>()
    );
    assert!(cx.read_entity(&editor, |e, _| {
        e.browser_downloads.rows().any(|download| {
            download.id == second && download.status == browser_downloads::Status::Finished
        }) && e.error.is_none()
    }));
    cx.simulate_click(point(px(470.), px(350.)), Modifiers::none());
    wait_browser(cx, &editor, "native cancellation destination prompt", |e| {
        e.browser_downloads
            .rows()
            .any(|download| download.status == browser_downloads::Status::Requested)
    });
    let cancel = cx.debug_bounds("download-cancel").unwrap();
    cx.simulate_click(cancel.center(), Modifiers::none());
    wait_browser(cx, &editor, "native download cancelled", |e| {
        e.browser_downloads
            .rows()
            .any(|download| download.status == browser_downloads::Status::Cancelled)
    });
    assert!(!cx.did_prompt_for_new_path());
    let after_downloads = service.call("get_state", json!({}));
    for field in ["document", "dirty", "canUndo", "canRedo"] {
        assert_eq!(
            after_downloads[field], before[field],
            "Downloads must not change {field}"
        );
    }

    // Global commands remain usable after the source embed is deleted.
    service.call("delete_elements", json!({"ids":["page"]}));
    wait_browser(cx, &editor, "embed deletion observed", |e| {
        !e.elements().any(|element| element["id"] == "page")
    });
    let socket = service.socket.clone();
    let list = std::thread::spawn(move || {
        ipc::request(&socket, "browser_download", json!({"action":"list"}))
    });
    wait_browser(cx, &editor, "global downloads after embed deletion", |_| {
        list.is_finished()
    });
    assert_eq!(
        list.join().unwrap().unwrap()["downloads"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    service.call("undo", json!({}));
    let after = service.call("get_state", json!({}));
    assert_eq!(after["dirty"], before["dirty"]);
    assert_eq!(after["canUndo"], before["canUndo"]);
    assert_eq!(after["document"]["files"], before["document"]["files"]);
    assert_eq!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    service.call("set_active_embed", json!({"id":"page"}));
    wait_browser(cx, &editor, "restored download page active", |e| {
        e.browser
            .as_ref()
            .is_some_and(|browser| browser.active_id.as_deref() == Some("page"))
    });
    cx.simulate_click(point(px(470.), px(350.)), Modifiers::none());
    wait_browser(cx, &editor, "restart fixture blob requested", |e| {
        e.browser_downloads
            .rows()
            .any(|download| download.status == browser_downloads::Status::Requested)
    });
    let (old_epoch, pending) = cx.read_entity(&editor, |e, _| {
        (
            e.browser_epoch,
            e.browser_downloads
                .rows()
                .find(|download| download.status == browser_downloads::Status::Requested)
                .unwrap()
                .clone(),
        )
    });
    let save = cx.debug_bounds("download-save").unwrap();
    cx.simulate_click(save.center(), Modifiers::none());
    assert!(cx.did_prompt_for_new_path());
    cx.update(|window, cx| editor.update(cx, |e, cx| e.restart_browser(None, window, cx)));
    wait_browser(
        cx,
        &editor,
        "new helper ready while old picker remains",
        |e| {
            e.browser_epoch != old_epoch
                && e.browser_restart.is_none()
                && e.browser.as_ref().is_some_and(|browser| browser.loaded())
        },
    );
    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            assert!(!e.browser_event(
                old_epoch,
                embeds::Event::Download(pending.clone()),
                window,
                cx
            ));
            assert!(e.browser_downloads.rows().next().is_none());
        })
    });
    let stale_path = service.directory.join("stale-picker.bin");
    cx.simulate_new_path_selection(|_| Some(stale_path.clone()));
    cx.run_until_parked();
    assert!(!stale_path.exists());
    assert!(
        cx.read_entity(&editor, |e, _| e.browser_downloads.rows().next().is_none()
            && e.error.is_none())
    );
}

#[test]
#[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
fn native_browser_audio_is_explicit_global_and_muted_after_restart() {
    let service = Service::start();
    // No media, WebAudio, network or sound source is present, including while enabled.
    service.call("create_elements", json!({"elements":[{"id":"silent","type":"iframe","x":400,"y":300,"width":340,"height":260,"customData":{"generationData":{"status":"done","html":"<!doctype html><html><body>Silent browser fixture</body></html>"}}}]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(80),
        Some("native_browser_audio"),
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
    let muted = embeds::Audio {
        muted: true,
        playing_audio: false,
    };
    let enabled = embeds::Audio {
        muted: false,
        playing_audio: false,
    };
    wait_browser(cx, &editor, "initial actual muted browser state", |e| {
        e.browser.as_ref().is_some_and(|browser| {
            browser.loaded() && browser.audio == Some(muted) && browser.audio_request.is_none()
        })
    });
    let before = service.call("get_state", json!({}));
    let menu = cx.debug_bounds("menu").unwrap();
    cx.simulate_click(menu.center(), Modifiers::none());
    draw(cx, &editor);
    let menu = cx.debug_bounds("main-menu").unwrap();
    assert!(menu.bottom() <= px(508.));
    cx.simulate_mouse_move(menu.center(), None, Modifiers::none());
    cx.simulate_event(ScrollWheelEvent {
        position: menu.center(),
        delta: gpui::ScrollDelta::Pixels(point(px(0.), px(-1000.))),
        ..Default::default()
    });
    cx.run_until_parked();
    draw(cx, &editor);
    let toggle = cx.debug_bounds("browser-audio-toggle").unwrap();
    assert!(
        menu.contains(&toggle.center()),
        "Menu {menu:?}, audio toggle {toggle:?}"
    );
    assert!(
        toggle.bottom() <= px(508.),
        "Audio must remain reachable in the 524px window"
    );
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        capture(cx, "narrow muted browser audio menu")
            .save(directory.join("embed-audio-muted-476x524-gpu.png"))
            .unwrap();
    }
    let toggle = cx.debug_bounds("browser-audio-toggle").unwrap();
    cx.simulate_click(toggle.center(), Modifiers::none());
    wait_browser(cx, &editor, "explicitly enabled silent browser", |e| {
        e.browser.as_ref().is_some_and(|browser| {
            browser.audio == Some(enabled) && browser.audio_request.is_none()
        })
    });
    let toggle = cx.debug_bounds("browser-audio-toggle").unwrap();
    cx.simulate_click(toggle.center(), Modifiers::none());
    wait_browser(cx, &editor, "explicitly muted browser", |e| {
        e.browser
            .as_ref()
            .is_some_and(|browser| browser.audio == Some(muted) && browser.audio_request.is_none())
    });
    let after = service.call("get_state", json!({}));
    for field in ["document", "dirty", "canUndo", "canRedo", "revision"] {
        assert_eq!(after[field], before[field], "Audio must not change {field}");
    }

    service.call("delete_elements", json!({"ids":["silent"]}));
    wait_browser(cx, &editor, "silent embed deletion", |e| {
        !e.elements().any(|element| element["id"] == "silent")
    });
    let before_agent = service.call("get_state", json!({}));
    let socket = service.socket.clone();
    let agent =
        std::thread::spawn(move || ipc::request(&socket, "browser_audio", json!({"muted":false})));
    wait_browser(
        cx,
        &editor,
        "agent changes global mute after iframe deletion",
        |e| {
            agent.is_finished()
                && e.browser
                    .as_ref()
                    .is_some_and(|browser| browser.audio == Some(enabled))
        },
    );
    assert_eq!(
        agent.join().unwrap().unwrap(),
        json!({"muted":false,"playingAudio":false})
    );
    let socket = service.socket.clone();
    let query = std::thread::spawn(move || ipc::request(&socket, "browser_audio", json!({})));
    wait_browser(cx, &editor, "global actual audio query", |_| {
        query.is_finished()
    });
    assert_eq!(
        query.join().unwrap().unwrap(),
        json!({"muted":false,"playingAudio":false})
    );
    let after_agent = service.call("get_state", json!({}));
    for field in ["document", "dirty", "canUndo", "canRedo", "revision"] {
        assert_eq!(
            after_agent[field], before_agent[field],
            "Agent audio must not change {field}"
        );
    }

    service.call("undo", json!({}));
    wait_browser(cx, &editor, "silent embed restored for restart", |e| {
        e.elements().any(|element| element["id"] == "silent")
    });
    let before_restart = service.call("get_state", json!({}));
    let old_epoch = cx.read_entity(&editor, |e, _| e.browser_epoch);
    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            e.menu = false;
            e.restart_browser(None, window, cx);
            assert!(
                e.browser.as_ref().unwrap().audio.is_none(),
                "Do not replay the old helper's unmuted state"
            );
        })
    });
    wait_browser(
        cx,
        &editor,
        "restarted browser reports default muted state",
        |e| {
            e.browser_epoch != old_epoch
                && e.browser_restart.is_none()
                && e.browser.as_ref().is_some_and(|browser| {
                    browser.audio == Some(muted) && browser.audio_request.is_none()
                })
        },
    );
    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            assert!(!e.browser_event(old_epoch, embeds::Event::Audio(enabled), window, cx));
            assert_eq!(e.browser.as_ref().unwrap().audio, Some(muted));
        })
    });
    let after_restart = service.call("get_state", json!({}));
    for field in ["document", "dirty", "canUndo", "canRedo", "revision"] {
        assert_eq!(
            after_restart[field], before_restart[field],
            "Browser restart must not change {field}"
        );
    }
}

#[test]
#[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
fn native_opaque_embed_receives_real_pointer_and_keyboard_without_canvas_edits() {
    let service = Service::start();
    fixture(&service, false);
    let before = service.call("get_scene", json!({}))["elements"].clone();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(71),
        Some("native_embed_input"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    let initial: ipc::Snapshot =
        serde_json::from_value(service.call("get_state", json!({}))).unwrap();
    cx.update(|window, cx| {
        editor.update(cx, |editor, cx| {
            editor.snapshot = Some(initial);
            editor.sync_browser(window, cx);
            assert!(!editor.browser.as_ref().unwrap().loaded());
            // Restored active embeds can receive modifier releases during startup.
            // There is no loaded page to receive these, and they must not be replayed.
            for key in ["Control", "Alt", "Shift"] {
                editor.send_browser("key", json!({"phase":"up","key":key}));
            }
        })
    });
    wait_browser(cx, &editor, "opaque iframe's actual red pixels", |e| {
        browser_pixel(e, 700., 530.) == Some([0, 0, 255, 255])
    });
    let plans = service.call("get_embeds", json!({}));
    assert_eq!(
        plans["embeds"][0]["resolution"]["sandbox"]["allowSameOrigin"],
        false
    );
    assert!(
        !plans["embeds"][0]["resolution"]["attributes"]["sandbox"]
            .as_str()
            .unwrap()
            .contains("allow-same-origin")
    );
    service.call("set_active_embed", json!({"id":"page"}));
    wait_browser(cx, &editor, "browser activation", |e| {
        e.browser
            .as_ref()
            .is_some_and(|browser| browser.active_id.as_deref() == Some("page"))
    });
    assert!(
        cx.debug_bounds("native-canvas")
            .unwrap()
            .contains(&point(px(470.), px(350.)))
    );
    cx.simulate_click(point(px(470.), px(350.)), Modifiers::none());
    wait_browser(cx, &editor, "real DOM button click", |e| {
        browser_pixel(e, 700., 530.) == Some([0, 170, 0, 255])
    });
    cx.simulate_click(point(px(500.), px(410.)), Modifiers::none());
    wait_browser(cx, &editor, "editable input metadata", |e| {
        e.browser_text.enabled()
    });
    cx.simulate_keystrokes("ctrl-a e d i t e d");
    wait_browser(
        cx,
        &editor,
        "Ctrl+A replacement inside the opaque iframe",
        |e| browser_pixel(e, 700., 530.) == Some([255, 0, 0, 255]),
    );
    cx.simulate_keystrokes("x");
    wait_browser(
        cx,
        &editor,
        "page keydown prevents ordinary character insertion",
        |e| browser_pixel(e, 700., 530.) == Some([255, 0, 255, 255]),
    );
    cx.simulate_keystrokes("ctrl-a");
    wait_browser(cx, &editor, "browser select-all acknowledgement", |e| {
        e.browser_text.selected_range() == Some(0..6)
    });
    cx.update(|window, cx| {
        editor.update(cx, |editor, cx| {
            gpui::EntityInputHandler::replace_and_mark_text_in_range(
                editor,
                None,
                "日本😀",
                None,
                window,
                cx,
            );
            gpui::EntityInputHandler::replace_and_mark_text_in_range(
                editor,
                None,
                "日本語😀",
                None,
                window,
                cx,
            );
            assert_eq!(
                gpui::EntityInputHandler::marked_text_range(editor, window, cx),
                Some(0..5)
            );
        })
    });
    wait_browser(
        cx,
        &editor,
        "trusted preedit input inside the opaque iframe",
        |e| browser_pixel(e, 700., 530.) == Some([128, 0, 128, 255]),
    );
    cx.update(|window, cx| {
        editor.update(cx, |editor, cx| {
            gpui::EntityInputHandler::replace_text_in_range(editor, None, "日本語😀", window, cx);
        })
    });
    wait_browser(cx, &editor, "native composition commit", |e| {
        e.browser_text.selected_range() == Some(5..5)
            && !e.browser_text.composing()
            && e.browser_text.settled()
    });
    cx.update(|window, cx| {
        editor.update(cx, |editor, cx| {
            gpui::EntityInputHandler::replace_and_mark_text_in_range(
                editor, None, "中", None, window, cx,
            );
            gpui::EntityInputHandler::replace_text_in_range(editor, Some(5..6), "", window, cx);
        })
    });
    wait_browser(
        cx,
        &editor,
        "native empty commit removes only the draft",
        |e| {
            browser_pixel(e, 700., 530.) == Some([128, 0, 128, 255])
                && e.browser_text.selected_range() == Some(5..5)
                && !e.browser_text.composing()
                && e.browser_text.settled()
        },
    );
    let state = service.call("get_state", json!({}));
    assert_eq!(state["document"]["elements"], before);
    assert_eq!(state["ui"]["selectedIds"], json!(["page"]));
    assert_eq!(state["ui"]["tool"], "selection");
    assert_eq!(state["dirty"], false);
    assert!(cx.read_entity(&editor, |e, _| e.dialog.is_none() && e.error.is_none()));
    service.call("set_active_embed", json!({"id":null}));
    service.call("undo", json!({}));
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .iter()
            .all(|element| element["isDeleted"] == true)
    );
}

fn capture(cx: &mut VisualTestContext, stage: &str) -> image::RgbaImage {
    eprintln!("Embedded GPU capture {stage}: begin");
    let image = cx.update(|window, _| {
        window
            .render_to_image()
            .expect("Headless GPU readback failed")
    });
    eprintln!("Embedded GPU capture {stage}: complete");
    image
}

fn pixels_in(
    image: &image::RgbaImage,
    bounds: (f32, f32, f32, f32),
    scale: f32,
    matches: impl Fn([u8; 4]) -> bool,
) -> usize {
    let (left, top, right, bottom) = bounds;
    ((left * scale).floor().max(0.) as u32..((right * scale).ceil() as u32).min(image.width()))
        .flat_map(|x| {
            ((top * scale).floor().max(0.) as u32
                ..((bottom * scale).ceil() as u32).min(image.height()))
                .map(move |y| (x, y))
        })
        .filter(|&(x, y)| matches(image.get_pixel(x, y).0))
        .count()
}

#[test]
#[ignore = "requires XWayland/X11, GTK/WebKitGTK and a working GPU or software GPU backend"]
fn native_embed_gpu_composes_below_feedback_titles_dialogs_and_wysiwyg_at_fractional_dpr() {
    eprintln!("Embedded GPU test: initialize native renderer");
    let service = Service::start();
    fixture(&service, true);
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(72),
        Some("native_embed_gpu"),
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
    eprintln!("Embedded GPU test: wait for browser pixels");
    wait_browser(cx, &editor, "fractional-DPR browser pixels", |e| {
        browser_pixel(e, 700., 530.) == Some([0, 0, 255, 255])
    });
    let scale = cx.update(|window, _| window.scale_factor());
    assert_eq!(scale, 1.5);
    let initial = capture(cx, "browser");
    assert_eq!(initial.dimensions(), (2160, 1350));
    assert_eq!(initial.get_pixel(1050, 795).0, [255, 0, 0, 255]);
    assert!(
        pixels_in(&initial, (580., 478., 700., 500.), scale, |[r, g, b, a]| a
            == 255
            && r == 153
            && g == 153
            && b == 153)
            > 30,
        "source frame title must paint above opaque browser content"
    );
    service.call("select", json!({"ids":["feedback"]}));
    wait_for(
        cx,
        &editor,
        "source selection feedback over the browser",
        |e| e.ids() == ["feedback"],
    );
    let feedback = capture(cx, "selection feedback");
    assert!(
        pixels_in(
            &feedback,
            (443., 432., 588., 518.),
            scale,
            |[r, g, b, a]| a > 200 && b > r.saturating_add(30) && b > g.saturating_add(30)
        ) > 50,
        "native selection feedback must paint above the browser"
    );
    draw(cx, &editor);
    let button = cx
        .debug_bounds("edit-property:strokeColor")
        .expect("native property button");
    cx.simulate_click(button.center(), Modifiers::none());
    wait_for(cx, &editor, "native color picker above browser", |e| {
        matches!(e.dialog, Some(Dialog::Color { .. }))
    });
    let dialog = capture(cx, "color dialog");
    let bounds = cx.debug_bounds("dialog").unwrap();
    let intersection = (
        f32::from(bounds.left()).max(405.) + 4.,
        f32::from(bounds.top()).max(305.) + 4.,
        f32::from(bounds.right()).min(735.) - 4.,
        f32::from(bounds.bottom()).min(555.) - 4.,
    );
    assert!(intersection.0 < intersection.2 && intersection.1 < intersection.3);
    assert!(
        pixels_in(&dialog, intersection, scale, |[r, g, b, a]| a == 255
            && !(r > 240 && g < 10 && b < 10))
            > 1000,
        "native modal must occlude browser pixels"
    );
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "color dialog closed", |e| e.dialog.is_none());
    service.call("select", json!({"ids":["text"]}));
    wait_for(cx, &editor, "covered native text selected", |e| {
        e.ids() == ["text"]
    });
    let covered = capture(cx, "covered text");
    cx.simulate_keystrokes("enter");
    wait_for(cx, &editor, "native WYSIWYG above browser", |e| {
        matches!(e.dialog, Some(Dialog::Text { .. }))
    });
    let editing = capture(cx, "native text editing");
    let dark = |[r, g, b, a]: [u8; 4]| a > 200 && r < 80 && g < 80 && b < 80;
    assert!(
        pixels_in(&editing, (455., 477., 705., 525.), scale, dark)
            > pixels_in(&covered, (455., 477., 705., 525.), scale, dark) + 100,
        "WYSIWYG glyphs must paint above opaque embedded content"
    );
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        for (name, image) in [
            ("browser", initial),
            ("feedback", feedback),
            ("dialog", dialog),
            ("covered", covered),
            ("editing", editing),
        ] {
            image
                .save(directory.join(format!("embed-{name}-1.5dpr-gpu.png")))
                .unwrap();
        }
    }
    cx.simulate_keystrokes("escape");
    wait_for(cx, &editor, "native text finished", |e| e.dialog.is_none());
    eprintln!("Embedded GPU test: complete");
}

#[test]
#[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
fn native_embed_switch_orders_agent_input_and_recovers_after_helper_exit_without_replay() {
    let service = Service::start();
    let page = |id: &str, initial: &str, clicked: &str| {
        let html = format!(
            "<!doctype html><style>html,body{{margin:0;height:100%;background:{initial}}}</style><body onclick=\"document.documentElement.style.background='{clicked}';this.style.background='{clicked}'\">"
        );
        json!({"id":id,"type":"iframe","x":400,"y":300,"width":340,"height":260,
            "customData":{"generationData":{"status":"done","html":html}}})
    };
    service.call(
        "create_elements",
        json!({"elements":[page("a","#ff0000","#00ff00"),page("b","#0000ff","#ffff00"),
        {"id":"other","type":"rectangle","x":900,"y":300,"width":80,"height":60}]}),
    );
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("save", json!({}));
    let before = service.call("get_scene", json!({}))["elements"].clone();
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(73),
        Some("native_embed_switch_eof"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_browser(cx, &editor, "overlapping opaque iframe B", |e| {
        browser_pixel(e, 700., 530.) == Some([255, 0, 0, 255])
    });
    service.call("set_active_embed", json!({"id":"a"}));
    wait_browser(cx, &editor, "iframe A active beneath B", |e| {
        e.browser
            .as_ref()
            .is_some_and(|browser| browser.active_id.as_deref() == Some("a"))
    });
    let socket = service.socket.clone();
    let driver = std::thread::spawn(move || -> anyhow::Result<()> {
        ipc::request(&socket, "set_active_embed", json!({"id":"b"}))?;
        for phase in ["down", "up"] {
            let result = ipc::request(
                &socket,
                "embed_browser",
                json!({"id":"b","operation":"pointer","input":{"phase":phase,"x":600,"y":450,"button":"left"}}),
            )?;
            assert!(
                result["handled"].is_boolean(),
                "Expected a real GDK browser input result: {result}"
            );
        }
        let inspected = ipc::request(
            &socket,
            "embed_browser",
            json!({"id":"b","operation":"inspect"}),
        )?;
        assert!(
            inspected["frames"]
                .as_array()
                .unwrap()
                .iter()
                .any(|frame| frame["id"] == "b")
        );
        let screenshot = ipc::request(
            &socket,
            "embed_browser",
            json!({"id":"b","operation":"screenshot"}),
        )?;
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(screenshot["data"].as_str().unwrap())?;
        let image = image::load_from_memory(&bytes)?.into_rgba8();
        let dpr = inspected["viewport"]["dpr"].as_f64().unwrap();
        assert_eq!(
            image.get_pixel((600. * dpr) as u32, (450. * dpr) as u32).0,
            [255, 255, 0, 255]
        );
        Ok(())
    });
    // Wayland may suspend painting on another workspace. Browser commands and
    // screenshots must complete without a render or a browser-frame paint ACK.
    let started = Instant::now();
    while !driver.is_finished() {
        cx.run_until_parked();
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "Browser control waited for canvas paint"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    driver
        .join()
        .expect("Agent input thread panicked")
        .expect("Agent browser input failed");
    wait_browser(
        cx,
        &editor,
        "B received the input instead of underlying A",
        |e| browser_pixel(e, 700., 530.) == Some([0, 255, 255, 255]),
    );
    let state = service.call("get_state", json!({}));
    assert_eq!(state["document"]["elements"], before);
    assert_eq!(state["ui"]["activeEmbedId"], "b");
    assert_eq!(state["ui"]["tool"], "selection");
    assert_eq!(state["dirty"], false);
    // One undo still removes the original insertion: browser input added no edit.
    service.call("undo", json!({}));
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .iter()
            .all(|element| element["isDeleted"] == true)
    );
    service.call("redo", json!({}));
    service.call("set_active_embed", json!({"id":"b"}));
    wait_browser(
        cx,
        &editor,
        "browser focused again after scene restoration",
        |e| {
            e.browser
                .as_ref()
                .is_some_and(|browser| browser.active_id.as_deref() == Some("b"))
        },
    );
    let (old_epoch, helper) = cx.read_entity(&editor, |e, _| {
        (e.browser_epoch, e.browser.as_ref().unwrap().process_id())
    });
    // Pause only this test's helper so a real broker request remains in flight.
    assert_eq!(
        unsafe { libc::kill(helper as libc::pid_t, libc::SIGSTOP) },
        0
    );
    let socket = service.socket.clone();
    let interrupted = std::thread::spawn(move || {
        ipc::request(
            &socket,
            "embed_browser",
            json!({"id":"b","operation":"screenshot"}),
        )
    });
    wait_browser(
        cx,
        &editor,
        "agent request dispatched to paused helper",
        |e| !e.browser_requests.is_empty(),
    );
    assert_eq!(
        unsafe { libc::kill(helper as libc::pid_t, libc::SIGKILL) },
        0
    );
    wait_browser(cx, &editor, "helper crash releases browser focus", |e| {
        e.browser.is_none()
            && e.browser_failed
            && e.snapshot
                .as_ref()
                .is_some_and(|state| state.ui["activeEmbedId"].is_null())
    });
    let error = interrupted.join().unwrap().unwrap_err().to_string();
    assert!(error.contains("outcome is unknown"), "{error}");
    assert!(cx.debug_bounds("restart-browser").is_some());
    let socket = service.socket.clone();
    let restarted = std::thread::spawn(move || {
        ipc::request(
            &socket,
            "embed_browser",
            json!({"id":"b","operation":"restart"}),
        )
    });
    wait_browser(cx, &editor, "explicit agent restart in progress", |e| {
        e.browser_restart.is_some()
    });
    let socket = service.socket.clone();
    let concurrent = std::thread::spawn(move || {
        ipc::request(
            &socket,
            "embed_browser",
            json!({"id":"b","operation":"restart"}),
        )
    });
    cx.update(|window,cx| editor.update(cx,|e,cx| {
        let epoch=e.browser_epoch;
        e.browser_requests.insert(1,("stale-collision".into(),"old-token".into()));
        let old_frame=serde_json::from_value(json!({"sequence":1,"generation":1,"target":{"popupId":null,"presentationSerial":0,"navigationSerial":0,"generation":1},"width":1,"height":1,"stride":4,"byteLength":4})).unwrap();
        let old_ime=serde_json::from_value(json!({"target":{"popupId":null,"presentationSerial":0,"navigationSerial":0,"generation":1},"generation":1,"serial":999,"afterRequest":999,"focused":true,"purpose":"free-form","surrounding":{"text":"stale","cursor":5,"selection":5},"preedit":null})).unwrap();
        for event in [embeds::Event::Ready,embeds::Event::Result{id:1,result:Ok(json!("stale"))},embeds::Event::Frame(old_frame),embeds::Event::Ime(old_ime),embeds::Event::Fullscreen(Some("b".into())),embeds::Event::Fullscreen(None),embeds::Event::Error("late helper EOF".into())] {
            assert!(!e.browser_event(old_epoch,event,window,cx));
            assert_eq!(e.browser_epoch,epoch);
            assert!(e.browser.is_some() && e.browser_restart.is_some());
            assert!(e.browser_fullscreen.is_none(), "An old helper cannot reenter fullscreen after restart");
            assert!(e.browser_requests.contains_key(&1));
        }
        e.browser_requests.remove(&1);
    }));
    let started = Instant::now();
    while !restarted.is_finished() || !concurrent.is_finished() {
        cx.run_until_parked();
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "Browser restart did not complete"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        restarted.join().unwrap().unwrap(),
        json!({"restarted":true})
    );
    let busy = concurrent.join().unwrap().unwrap_err().to_string();
    assert!(busy.contains("already restarting"), "{busy}");
    wait_browser(
        cx,
        &editor,
        "restarted page has its initial blue pixels",
        |e| browser_pixel(e, 700., 530.) == Some([255, 0, 0, 255]),
    );
    assert!(cx.read_entity(&editor, |e, _| e.browser_restart.is_none()
        && !e.browser_failed
        && e.error.is_none()));
    service.call("set_active_embed", json!({"id":"b"}));
    wait_browser(cx, &editor, "replacement browser is active", |e| {
        e.browser
            .as_ref()
            .is_some_and(|browser| browser.active_id.as_deref() == Some("b"))
    });
    cx.simulate_click(point(px(600.), px(450.)), Modifiers::none());
    wait_browser(cx, &editor, "fresh helper receives pointer input", |e| {
        browser_pixel(e, 700., 530.) == Some([0, 255, 255, 255])
    });
    cx.update(|window, cx| {
        editor.update(cx, |e, cx| {
            e.focus.focus(window, cx);
            e.send_browser("close", json!({}));
        })
    });
    wait_browser(
        cx,
        &editor,
        "clean helper EOF exposes restart control",
        |e| e.browser_failed && e.browser.is_none(),
    );
    let retry = cx.debug_bounds("restart-browser").unwrap();
    cx.simulate_click(retry.center(), Modifiers::none());
    wait_browser(
        cx,
        &editor,
        "native restart button restores the browser",
        |e| {
            e.browser_restart.is_none()
                && !e.browser_failed
                && browser_pixel(e, 700., 530.) == Some([255, 0, 0, 255])
        },
    );
    cx.update(|_, cx| editor.update(cx, |e, _| e.send_browser("close", json!({}))));
    wait_browser(cx, &editor, "final helper EOF returns canvas keys", |e| {
        e.browser_failed && e.browser.is_none()
    });
    let undo = service.call("undo", json!({}));
    let scene = service.call("get_scene", json!({}));
    let live = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|element| element["isDeleted"] != true)
        .map(|element| element["id"].clone())
        .collect::<Vec<_>>();
    assert!(live.is_empty(), "undo={undo}, live={live:?}");
    service.call("redo", json!({}));
    cx.simulate_keystrokes("ctrl-a");
    wait_for(
        cx,
        &editor,
        "Ctrl+A reaches the canvas after browser exit",
        |e| e.ids() == ["a", "b", "other"],
    );
    let after = service.call("get_state", json!({}));
    assert_eq!(after["dirty"], false);
    assert_eq!(after["ui"]["tool"], "selection");
    assert!(cx.read_entity(&editor, |e, _| e.browser.is_none() && e.dialog.is_none()));
}

#[test]
#[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
fn native_inactive_generation_previews_allow_agent_inspect_and_screenshot_without_edits() {
    let service = Service::start();
    service.call(
        "create_elements",
        json!({"elements":[
            {"id":"pending","type":"iframe","x":400,"y":300,"width":340,"height":260,
                "customData":{"generationData":{"status":"pending"}}},
            {"id":"ready","type":"iframe","x":800,"y":300,"width":340,"height":260,
                "customData":{"generationData":{"status":"done","html":"<!doctype html><style>html,body{margin:0;height:100%;background:#c020e0}</style>"}}}
        ]}),
    );
    service.call("set_tool", json!({"tool":"selection"}));
    service.call("select", json!({"ids":[]}));
    service.call("save", json!({}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_text_system(
        TestDispatcher::new(74),
        Some("native_inactive_generation_preview"),
        platform.text_system(),
    );
    let _shutdown = QuitOnDrop(app.clone());
    text_input::register_fonts(app.text_system()).unwrap();
    app.update(text_input::bind_keys);
    let (client, events) = service.client();
    let (editor, cx) = app.add_window_view(|window, cx| service.editor(client, events, window, cx));
    cx.simulate_resize(size(px(1440.), px(900.)));
    wait_browser(cx, &editor, "inactive generated page pixels", |e| {
        browser_pixel(e, 1000., 430.) == Some([224, 32, 192, 255])
    });
    let before = service.call("get_state", json!({}));
    assert!(before["ui"]["activeEmbedId"].is_null());
    assert_eq!(before["ui"]["selectedIds"], json!([]));
    assert_eq!(before["dirty"], false);
    let pending = before["ui"]["embeds"]
        .as_array()
        .unwrap()
        .iter()
        .find(|plan| plan["id"] == "pending")
        .unwrap();
    assert_eq!(pending["pendingOverlay"], true);
    assert_eq!(pending["interactive"], false);

    let socket = service.socket.clone();
    let driver = std::thread::spawn(move || -> anyhow::Result<()> {
        let mut pending_bounds = None;
        let mut ready_bounds = None;
        let mut scale = 1.;
        for id in ["pending", "ready"] {
            let inspected = ipc::request(
                &socket,
                "embed_browser",
                json!({"id":id,"operation":"inspect"}),
            )?;
            scale = inspected["viewport"]["dpr"].as_f64().unwrap() as f32;
            let frame = inspected["frames"]
                .as_array()
                .unwrap()
                .iter()
                .find(|frame| frame["id"] == id)
                .unwrap();
            assert_eq!(frame["visible"], true);
            let bounds = &frame["bounds"];
            let rectangle = (
                bounds["x"].as_f64().unwrap() as f32,
                bounds["y"].as_f64().unwrap() as f32,
                bounds["width"].as_f64().unwrap() as f32,
                bounds["height"].as_f64().unwrap() as f32,
            );
            assert!(rectangle.2 > 0. && rectangle.3 > 0.);
            if id == "pending" {
                pending_bounds = Some(rectangle);
            } else {
                ready_bounds = Some(rectangle);
            }
        }
        let screenshot = ipc::request(
            &socket,
            "embed_browser",
            json!({"id":"pending","operation":"screenshot"}),
        )?;
        assert_eq!(screenshot["format"], "png");
        assert_eq!(screenshot["mimeType"], "image/png");
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(screenshot["data"].as_str().unwrap())?;
        let image = image::load_from_memory(&bytes)?.into_rgba8();
        assert_eq!(image.width(), screenshot["width"].as_u64().unwrap() as u32);
        assert_eq!(
            image.height(),
            screenshot["height"].as_u64().unwrap() as u32
        );
        let (x, y, width, height) = ready_bounds.unwrap();
        assert_eq!(
            image
                .get_pixel(
                    ((x + width / 2.) * scale) as u32,
                    ((y + height / 2.) * scale) as u32
                )
                .0,
            [192, 32, 224, 255]
        );
        let (x, y, width, height) = pending_bounds.unwrap();
        assert!(
            pixels_in(
                &image,
                (
                    x + width - 180.,
                    y + height - 65.,
                    x + width - 8.,
                    y + height - 8.
                ),
                scale,
                |[r, g, b, a]| a > 100 && r < 200 && r.abs_diff(g) < 5 && r.abs_diff(b) < 5,
            ) > 500,
            "Agent screenshot must contain the source pending-generation badge"
        );
        Ok(())
    });
    wait_browser(cx, &editor, "inactive preview broker replies", |_| {
        driver.is_finished()
    });
    driver
        .join()
        .expect("Preview broker thread panicked")
        .expect("Inactive preview broker request failed");
    let after = service.call("get_state", json!({}));
    assert_eq!(after["document"], before["document"]);
    for key in ["dirty", "canUndo", "canRedo"] {
        assert_eq!(after[key], before[key]);
    }
    assert_eq!(after["ui"]["selectedIds"], before["ui"]["selectedIds"]);
    assert!(after["ui"]["activeEmbedId"].is_null());
    assert!(cx.read_entity(&editor, |e, _| {
        e.browser.as_ref().unwrap().active_id.is_none()
    }));
    service.call("undo", json!({}));
    assert!(
        service.call("get_scene", json!({}))["elements"]
            .as_array()
            .unwrap()
            .iter()
            .all(|element| element["isDeleted"] == true),
        "Preview reads must leave the original insertion as the next undo step"
    );
}

#[test]
#[ignore = "requires XWayland/X11, GTK/WebKitGTK and a working GPU or software GPU backend"]
fn native_embed_fullscreen_routes_real_input_and_restores_presentation_without_drawing_edits() {
    let service = Service::start();
    fixture(&service, true);
    service.call("create_elements", json!({"elements":[{
        "id":"other-page","type":"iframe","x":950,"y":600,"width":280,"height":200,
        "customData":{"generationData":{"status":"done","html":"<!doctype html><body style='margin:0;background:#008000'>Other page</body>"}}
    }]}));
    service.call("select", json!({"ids":["page"]}));
    service.call("set_interface", json!({"fullscreen":false}));
    service.call("save", json!({}));
    let before = service.call("get_state", json!({}));
    let saved = service.call("export_file", json!({"format":"excalidraw"}));
    let platform = gpui_platform::current_platform(true);
    let mut app = TestAppContext::build_with_renderer(
        TestDispatcher::new(75),
        Some("native_embed_fullscreen"),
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
    wait_browser(
        cx,
        &editor,
        "selected done page's red browser pixels",
        |e| e.ids() == ["page"] && browser_pixel(e, 700., 530.) == Some([0, 0, 255, 255]),
    );
    assert!(!cx.update(|window, _| window.is_fullscreen()));
    assert!(cx.debug_bounds("menu").is_some());
    let enter = |cx: &mut VisualTestContext| {
        click_embed_control(cx, &editor, "generation-fullscreen");
        wait_browser(cx, &editor, "actual native fullscreen event", |e| {
            e.browser_fullscreen.as_deref() == Some("page")
                && e.browser
                    .as_ref()
                    .is_some_and(|browser| browser.active_id.as_deref() == Some("page"))
        });
        assert!(cx.update(|window, _| window.is_fullscreen()));
    };
    enter(cx);
    wait_browser(
        cx,
        &editor,
        "fullscreen pixels outside the original canvas rectangle",
        |e| browser_pixel(e, 1200., 700.) == Some([0, 0, 255, 255]),
    );
    assert!(cx.debug_bounds("exit-browser-fullscreen").is_some());
    for selector in [
        "menu",
        "tool-strip",
        "native-canvas",
        "generation-fullscreen",
    ] {
        assert!(
            cx.debug_bounds(selector).is_none(),
            "Fullscreen retained native control {selector}"
        );
    }
    let scale = cx.update(|window, _| window.scale_factor());
    let fullscreen = capture(cx, "fullscreen page without canvas feedback");
    assert_eq!(
        fullscreen
            .get_pixel((1200. * scale) as u32, (700. * scale) as u32)
            .0,
        [255, 0, 0, 255]
    );
    assert_eq!(
        pixels_in(&fullscreen, (440., 280., 760., 600.), scale, |pixel| pixel
            != [255, 0, 0, 255]),
        0,
        "Fullscreen must hide native selection feedback, frame titles and scene elements"
    );

    // Both controls are outside the iframe's original canonical bounds.
    cx.simulate_click(point(px(80.), px(40.)), Modifiers::none());
    wait_browser(
        cx,
        &editor,
        "fullscreen DOM button receives viewport coordinates",
        |e| browser_pixel(e, 1200., 700.) == Some([0, 170, 0, 255]),
    );
    cx.simulate_click(point(px(80.), px(105.)), Modifiers::none());
    wait_browser(cx, &editor, "fullscreen editable input metadata", |e| {
        e.browser_text.enabled()
    });
    cx.simulate_keystrokes("ctrl-a e d i t e d");
    wait_browser(
        cx,
        &editor,
        "fullscreen input replaces text inside the real iframe",
        |e| {
            browser_pixel(e, 1200., 700.) == Some([255, 0, 0, 255])
                && e.browser_text.selected_range() == Some(6..6)
        },
    );
    let edited = capture(cx, "fullscreen edited page");
    assert_eq!(
        edited
            .get_pixel((1200. * scale) as u32, (700. * scale) as u32)
            .0,
        [0, 0, 255, 255]
    );
    cx.simulate_keystrokes("escape");
    wait_browser(
        cx,
        &editor,
        "Escape exits actual browser fullscreen and preserves page state",
        |e| {
            e.browser_fullscreen.is_none()
                && browser_pixel(e, 700., 530.) == Some([255, 0, 0, 255])
                && browser_pixel(e, 1300., 700.) == Some([0, 0, 0, 0])
        },
    );
    assert!(!cx.update(|window, _| window.is_fullscreen()));
    assert!(cx.debug_bounds("menu").is_some());
    assert!(cx.debug_bounds("tool-strip").is_some());
    assert!(cx.debug_bounds("exit-browser-fullscreen").is_none());
    let restored = capture(cx, "normal canvas with retained edited page");
    let after = service.call("get_state", json!({}));
    for key in ["elements", "files"] {
        assert_eq!(after["document"][key], before["document"][key]);
    }
    assert_eq!(
        service.call("export_file", json!({"format":"excalidraw"})),
        saved
    );
    for key in ["dirty", "canUndo", "canRedo"] {
        assert_eq!(after[key], before[key]);
    }
    assert_eq!(after["ui"]["selectedIds"], json!(["page"]));
    assert_eq!(after["ui"]["tool"], "selection");

    // The next drawing undo still removes only the most recent insertion.
    service.call("undo", json!({}));
    wait_browser(
        cx,
        &editor,
        "browser input leaves the next drawing undo intact",
        |e| {
            e.elements().any(|element| element["id"] == "page")
                && !e.elements().any(|element| element["id"] == "other-page")
                && browser_pixel(e, 700., 530.) == Some([255, 0, 0, 255])
        },
    );
    service.call("redo", json!({}));
    service.call("select", json!({"ids":["page"]}));
    service.call("set_interface", json!({"fullscreen":true}));
    wait_browser(cx, &editor, "pre-existing native window fullscreen", |e| {
        e.ids() == ["page"]
            && e.snapshot
                .as_ref()
                .is_some_and(|state| state.ui["fullscreen"] == true)
    });
    assert!(cx.update(|window, _| window.is_fullscreen()));
    enter(cx);
    click_embed_control(cx, &editor, "exit-browser-fullscreen");
    wait_browser(
        cx,
        &editor,
        "native Exit fullscreen preserves the earlier window mode",
        |e| {
            e.browser_fullscreen.is_none() && browser_pixel(e, 700., 530.) == Some([255, 0, 0, 255])
        },
    );
    assert!(cx.update(|window, _| window.is_fullscreen()));
    assert_eq!(
        service.call("get_state", json!({}))["ui"]["fullscreen"],
        true
    );
    service.call("set_interface", json!({"fullscreen":false}));
    wait_browser(cx, &editor, "ordinary window mode restored", |e| {
        e.snapshot
            .as_ref()
            .is_some_and(|state| state.ui["fullscreen"] == false)
    });
    assert!(!cx.update(|window, _| window.is_fullscreen()));

    cx.update(|window, _| window.toggle_fullscreen());
    draw(cx, &editor);
    assert!(
        cx.update(|window, _| window.is_fullscreen()),
        "A redraw must preserve an independent window-manager fullscreen change"
    );
    enter(cx);
    click_embed_control(cx, &editor, "exit-browser-fullscreen");
    wait_browser(
        cx,
        &editor,
        "browser exit preserves actual window-manager fullscreen",
        |e| {
            e.browser_fullscreen.is_none() && browser_pixel(e, 700., 530.) == Some([255, 0, 0, 255])
        },
    );
    assert!(cx.update(|window, _| window.is_fullscreen()));
    assert_eq!(
        service.call("get_state", json!({}))["ui"]["fullscreen"],
        false
    );
    cx.update(|window, _| window.toggle_fullscreen());
    draw(cx, &editor);
    assert!(!cx.update(|window, _| window.is_fullscreen()));

    enter(cx);
    service.call("set_active_embed", json!({"id":"other-page"}));
    wait_browser(
        cx,
        &editor,
        "changing the active iframe exits old fullscreen",
        |e| {
            e.browser_fullscreen.is_none()
                && e.snapshot
                    .as_ref()
                    .is_some_and(|state| state.ui["activeEmbedId"] == "other-page")
        },
    );
    assert!(!cx.update(|window, _| window.is_fullscreen()));
    service.call("select", json!({"ids":["page"]}));
    wait_browser(
        cx,
        &editor,
        "original page selected for fullscreen again",
        |e| e.ids() == ["page"],
    );
    enter(cx);
    service.call("delete_elements", json!({"ids":["page"]}));
    wait_browser(
        cx,
        &editor,
        "deleting the fullscreen iframe releases native presentation",
        |e| e.browser_fullscreen.is_none() && !e.elements().any(|element| element["id"] == "page"),
    );
    assert!(!cx.update(|window, _| window.is_fullscreen()));
    assert!(cx.debug_bounds("menu").is_some());
    service.call("undo", json!({}));
    wait_browser(
        cx,
        &editor,
        "undo restores the source iframe without reentering fullscreen",
        |e| e.browser_fullscreen.is_none() && e.elements().any(|element| element["id"] == "page"),
    );
    let scene = service.call("get_scene", json!({}));
    let page = scene["elements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|element| element["id"] == "page")
        .unwrap();
    assert_eq!(page["customData"]["generationData"]["html"], HTML);
    assert_eq!(service.call("get_state", json!({}))["dirty"], false);
    assert!(cx.read_entity(&editor, |e, _| e.error.is_none()));
    if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory).unwrap();
        for (name, image) in [
            ("fullscreen", fullscreen),
            ("fullscreen-edited", edited),
            ("fullscreen-restored", restored),
        ] {
            image
                .save(directory.join(format!("embed-{name}-1.5dpr-gpu.png")))
                .unwrap();
        }
    }
}
