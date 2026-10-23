use gpui::{
    AnyWindowHandle, AppContext as _, Context, DispatchPhase, Empty, Entity, HitboxBehavior,
    InputEvent as _, InteractiveElement as _, IntoElement, LongPressEvent, Modifiers,
    MouseDownEvent, MouseEvent, MouseMoveEvent, MouseUpEvent, ParentElement as _, Render,
    ScrollWheelEvent, StatefulInteractiveElement as _, StyleRefinement, Styled as _,
    TestAppContext, TouchDragEvent, TouchEvent, TouchId, TouchPhase, TouchSource,
    VisualTestContext, Window, WindowHandle, WindowVisibility, canvas, div, point, px,
};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::Duration,
};

#[derive(Default)]
struct TouchLog {
    raw: Vec<(usize, TouchEvent)>,
    mouse: Vec<&'static str>,
    clicks: usize,
    paints: usize,
}

struct TouchCanvas {
    log: Rc<RefCell<TouchLog>>,
    generation: usize,
    listen: bool,
    remove_on_start: bool,
    overlay: Option<HitboxBehavior>,
}

impl TouchCanvas {
    fn new(log: Rc<RefCell<TouchLog>>) -> Self {
        Self {
            log,
            generation: 0,
            listen: true,
            remove_on_start: false,
            overlay: None,
        }
    }
}

impl Render for TouchCanvas {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let log = self.log.clone();
        let clicks = self.log.clone();
        let generation = self.generation;
        let listen = self.listen;
        let remove_on_start = self.remove_on_start;
        let mut element = div()
            .id("touch-canvas")
            .relative()
            .size(px(100.))
            .on_click(move |_, _, _| clicks.borrow_mut().clicks += 1)
            .child(
                canvas(
                    |bounds, window, _| window.insert_hitbox(bounds, HitboxBehavior::Normal),
                    move |_, hitbox, window, _| {
                        log.borrow_mut().paints += 1;
                        record_mouse::<MouseDownEvent>(window, &log, "down");
                        record_mouse::<MouseMoveEvent>(window, &log, "move");
                        record_mouse::<MouseUpEvent>(window, &log, "up");
                        record_mouse::<ScrollWheelEvent>(window, &log, "scroll");
                        record_mouse::<TouchDragEvent>(window, &log, "drag");
                        record_mouse::<LongPressEvent>(window, &log, "long press");
                        if listen {
                            window.on_raw_touch(&hitbox, move |event, window, _| {
                                log.borrow_mut().raw.push((generation, event.clone()));
                                if remove_on_start && event.phase == TouchPhase::Started {
                                    window.remove_window();
                                }
                                event.source == TouchSource::Pen
                                    && event.phase == TouchPhase::Started
                            });
                        }
                    },
                )
                .size_full(),
            );
        if let Some(behavior) = self.overlay {
            let log = self.log.clone();
            let control = div()
                .id("occluding-control")
                .absolute()
                .top_0()
                .left_0()
                .size_full()
                .on_click(move |_, _, cx| {
                    log.borrow_mut().clicks += 1;
                    cx.stop_propagation();
                });
            element = element.child(match behavior {
                HitboxBehavior::Normal => control,
                HitboxBehavior::BlockMouse => control.occlude(),
                HitboxBehavior::BlockMouseExceptScroll => control.block_mouse_except_scroll(),
            });
        }
        element
    }
}

fn record_mouse<E: MouseEvent>(
    window: &mut Window,
    log: &Rc<RefCell<TouchLog>>,
    name: &'static str,
) {
    let log = log.clone();
    window.on_mouse_event(move |_: &E, phase, _, _| {
        if phase == DispatchPhase::Bubble {
            log.borrow_mut().mouse.push(name);
        }
    });
}

fn touch_window(cx: &mut TestAppContext) -> (WindowHandle<TouchCanvas>, Rc<RefCell<TouchLog>>) {
    let log = Rc::new(RefCell::new(TouchLog::default()));
    let window = cx.add_window({
        let log = log.clone();
        move |_, _| TouchCanvas::new(log)
    });
    draw_touch_window(window.into(), cx);
    (window, log)
}

fn draw_touch_window(window: AnyWindowHandle, cx: &mut TestAppContext) {
    cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
        .unwrap();
}

fn pen(id: u64, phase: TouchPhase, x: f32) -> TouchEvent {
    TouchEvent {
        id: TouchId(id),
        source: TouchSource::Pen,
        phase,
        position: point(px(x), px(10.)),
        force: Some(0.75),
        timestamp: Some(Duration::from_millis(123)),
        modifiers: Modifiers {
            shift: true,
            ..Default::default()
        },
        ..Default::default()
    }
}

fn dispatch(window: AnyWindowHandle, cx: &mut TestAppContext, event: TouchEvent) {
    cx.update_window(window, |_, window, cx| {
        window.dispatch_event(event.to_platform_input(), cx)
    })
    .unwrap();
}

#[gpui::test]
fn raw_touch_keeps_callback_after_redraw_bounds_exit_and_overlay(cx: &mut TestAppContext) {
    let (window, log) = touch_window(cx);
    VisualTestContext::from_window(window.into(), cx).deactivate_window();
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
    window
        .update(cx, |view, _, cx| {
            view.generation = 1;
            view.listen = false;
            view.overlay = Some(HitboxBehavior::BlockMouse);
            cx.notify();
        })
        .unwrap();
    draw_touch_window(window.into(), cx);
    dispatch(window.into(), cx, pen(1, TouchPhase::Moved, 200.));
    dispatch(window.into(), cx, pen(1, TouchPhase::Ended, 250.));

    let log = log.borrow();
    assert_eq!(
        log.raw
            .iter()
            .map(|(generation, event)| (*generation, event.phase, event.position.x))
            .collect::<Vec<_>>(),
        [
            (0, TouchPhase::Started, px(10.)),
            (0, TouchPhase::Moved, px(200.)),
            (0, TouchPhase::Ended, px(250.)),
        ]
    );
    let moved = &log.raw[1].1;
    assert_eq!(moved.source, TouchSource::Pen);
    assert_eq!(moved.force, Some(0.75));
    assert_eq!(moved.timestamp, Some(Duration::from_millis(123)));
    assert!(moved.modifiers.shift);
    assert!(log.mouse.is_empty());
    assert_eq!(log.clicks, 0);
}

#[gpui::test]
fn raw_touch_tracks_each_id_and_ignores_postterminal_events(cx: &mut TestAppContext) {
    let (window, log) = touch_window(cx);
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
    window
        .update(cx, |view, _, cx| {
            view.generation = 1;
            cx.notify();
        })
        .unwrap();
    draw_touch_window(window.into(), cx);
    dispatch(window.into(), cx, pen(2, TouchPhase::Started, 20.));
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 30.));
    dispatch(window.into(), cx, pen(2, TouchPhase::Moved, 150.));
    dispatch(window.into(), cx, pen(1, TouchPhase::Moved, -10.));
    dispatch(window.into(), cx, pen(2, TouchPhase::Ended, 150.));
    dispatch(window.into(), cx, pen(1, TouchPhase::Cancelled, -10.));
    for id in [1, 2, 99] {
        for phase in [TouchPhase::Moved, TouchPhase::Ended, TouchPhase::Cancelled] {
            dispatch(window.into(), cx, pen(id, phase, 10.));
        }
    }
    assert_eq!(
        log.borrow()
            .raw
            .iter()
            .map(|(generation, event)| (*generation, event.id.0, event.phase))
            .collect::<Vec<_>>(),
        [
            (0, 1, TouchPhase::Started),
            (1, 2, TouchPhase::Started),
            (1, 2, TouchPhase::Moved),
            (0, 1, TouchPhase::Moved),
            (1, 2, TouchPhase::Ended),
            (0, 1, TouchPhase::Cancelled),
        ]
    );
    assert!(log.borrow().mouse.is_empty());
    assert_eq!(log.borrow().clicks, 0);
}

#[gpui::test]
fn raw_touch_does_not_synthesize_tap_scroll_drag_or_long_press(cx: &mut TestAppContext) {
    let (window, log) = touch_window(cx);
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
    cx.executor().advance_clock(Duration::from_millis(501));
    cx.executor().run_until_parked();
    dispatch(window.into(), cx, pen(1, TouchPhase::Moved, 80.));
    dispatch(window.into(), cx, pen(1, TouchPhase::Ended, 80.));
    dispatch(window.into(), cx, pen(2, TouchPhase::Started, 10.));
    dispatch(window.into(), cx, pen(2, TouchPhase::Ended, 10.));
    cx.executor().advance_clock(Duration::from_millis(501));
    cx.executor().run_until_parked();

    assert_eq!(log.borrow().raw.len(), 5);
    assert!(log.borrow().mouse.is_empty());
    assert_eq!(log.borrow().clicks, 0);
}

#[gpui::test]
fn raw_touch_occlusion_and_decline_preserve_ordinary_control_taps(cx: &mut TestAppContext) {
    for behavior in [
        HitboxBehavior::BlockMouse,
        HitboxBehavior::BlockMouseExceptScroll,
    ] {
        let (window, log) = touch_window(cx);
        window
            .update(cx, |view, _, cx| {
                view.overlay = Some(behavior);
                cx.notify();
            })
            .unwrap();
        draw_touch_window(window.into(), cx);
        dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
        dispatch(window.into(), cx, pen(1, TouchPhase::Ended, 10.));
        assert!(log.borrow().raw.is_empty());
        assert_eq!(log.borrow().clicks, 1);

        window
            .update(cx, |view, _, cx| {
                view.overlay = None;
                cx.notify();
            })
            .unwrap();
        draw_touch_window(window.into(), cx);
        for phase in [TouchPhase::Started, TouchPhase::Ended] {
            dispatch(
                window.into(),
                cx,
                TouchEvent {
                    source: TouchSource::Touch,
                    ..pen(2, phase, 10.)
                },
            );
        }
        assert_eq!(log.borrow().raw.len(), 1);
        assert_eq!(log.borrow().raw[0].1.phase, TouchPhase::Started);
        assert_eq!(log.borrow().clicks, 2);
    }
}

#[gpui::test]
fn raw_touch_source_and_lifecycle_cancellation_are_delivered_once(cx: &mut TestAppContext) {
    for loss in ["hide", "remove"] {
        let (window, log) = touch_window(cx);
        dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
        dispatch(window.into(), cx, pen(30, TouchPhase::Started, 15.));
        dispatch(window.into(), cx, pen(2, TouchPhase::Started, 20.));
        dispatch(window.into(), cx, pen(1, TouchPhase::Cancelled, 30.));
        dispatch(window.into(), cx, pen(2, TouchPhase::Moved, 40.));
        match loss {
            "hide" => cx.simulate_window_visibility_change(window.into(), WindowVisibility::Hidden),
            "remove" => {
                cx.update_window(window.into(), |_, window, _| window.remove_window())
                    .unwrap();
            }
            _ => unreachable!(),
        }
        if loss != "remove" {
            cx.simulate_window_visibility_change(window.into(), WindowVisibility::Hidden);
            for id in [1, 2, 30] {
                dispatch(window.into(), cx, pen(id, TouchPhase::Cancelled, 50.));
                dispatch(window.into(), cx, pen(id, TouchPhase::Ended, 50.));
            }
        }
        let log = log.borrow();
        assert_eq!(log.raw.len(), 7, "{loss}");
        let source_cancel = &log.raw[3].1;
        assert_eq!(source_cancel.phase, TouchPhase::Cancelled);
        assert_eq!(source_cancel.timestamp, Some(Duration::from_millis(123)));
        assert_eq!(source_cancel.position.x, px(30.));
        let lifecycle_cancel = &log.raw[5].1;
        assert_eq!(lifecycle_cancel.id, TouchId(2));
        assert_eq!(lifecycle_cancel.phase, TouchPhase::Cancelled);
        assert_eq!(lifecycle_cancel.position.x, px(40.));
        assert_eq!(lifecycle_cancel.timestamp, None);
        assert_eq!(lifecycle_cancel.source, TouchSource::Pen);
        assert_eq!(log.raw[6].1.id, TouchId(30));
        assert_eq!(log.raw[6].1.phase, TouchPhase::Cancelled);
        assert!(log.mouse.is_empty());
        assert_eq!(log.clicks, 0);
    }
}

#[gpui::test]
fn raw_touch_survives_active_window_changes(cx: &mut TestAppContext) {
    let (window, log) = touch_window(cx);
    cx.update_window(window.into(), |_, window, _| window.activate_window())
        .unwrap();
    cx.executor().run_until_parked();
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));

    let other = cx.add_window(|_, _| Empty);
    cx.update_window(other.into(), |_, window, _| window.activate_window())
        .unwrap();
    cx.executor().run_until_parked();
    dispatch(window.into(), cx, pen(1, TouchPhase::Moved, 20.));
    VisualTestContext::from_window(window.into(), cx).deactivate_window();
    dispatch(window.into(), cx, pen(1, TouchPhase::Ended, 30.));

    assert_eq!(
        log.borrow()
            .raw
            .iter()
            .map(|(_, event)| event.phase)
            .collect::<Vec<_>>(),
        [TouchPhase::Started, TouchPhase::Moved, TouchPhase::Ended]
    );
    assert!(log.borrow().mouse.is_empty());
}

#[gpui::test]
fn raw_touch_hidden_window_rejects_new_contact_without_replaying_on_show(cx: &mut TestAppContext) {
    let (window, log) = touch_window(cx);
    cx.simulate_window_visibility_change(window.into(), WindowVisibility::Hidden);
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
    cx.simulate_window_visibility_change(window.into(), WindowVisibility::Visible);
    dispatch(window.into(), cx, pen(1, TouchPhase::Moved, 20.));
    dispatch(window.into(), cx, pen(1, TouchPhase::Ended, 30.));
    assert!(log.borrow().raw.is_empty());
    assert!(log.borrow().mouse.is_empty());

    dispatch(window.into(), cx, pen(2, TouchPhase::Started, 10.));
    dispatch(window.into(), cx, pen(2, TouchPhase::Ended, 10.));
    assert_eq!(log.borrow().raw.len(), 2);
    assert_eq!(log.borrow().raw[0].1.id, TouchId(2));
    assert_eq!(log.borrow().raw[1].1.phase, TouchPhase::Ended);
}

#[gpui::test]
fn raw_touch_removal_from_started_cancels_once(cx: &mut TestAppContext) {
    let (window, log) = touch_window(cx);
    window
        .update(cx, |view, _, cx| {
            view.remove_on_start = true;
            cx.notify();
        })
        .unwrap();
    draw_touch_window(window.into(), cx);
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
    assert_eq!(
        log.borrow()
            .raw
            .iter()
            .map(|(_, event)| event.phase)
            .collect::<Vec<_>>(),
        [TouchPhase::Started, TouchPhase::Cancelled]
    );
    assert!(cx.update_window(window.into(), |_, _, _| ()).is_err());
    assert!(log.borrow().mouse.is_empty());
}

#[gpui::test]
fn raw_touch_shutdown_cancels_before_quit_observers(cx: &mut TestAppContext) {
    let (window, log) = touch_window(cx);
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
    let quit_observed = Rc::new(Cell::new(false));
    cx.update({
        let log = log.clone();
        let quit_observed = quit_observed.clone();
        move |cx| {
            cx.on_app_quit(move |_| {
                assert_eq!(
                    log.borrow()
                        .raw
                        .iter()
                        .map(|(_, event)| event.phase)
                        .collect::<Vec<_>>(),
                    [TouchPhase::Started, TouchPhase::Cancelled]
                );
                quit_observed.set(true);
                async {}
            })
            .detach();
        }
    });
    cx.update(|cx| cx.shutdown());
    assert!(quit_observed.get());
    assert_eq!(log.borrow().raw.len(), 2);
    assert!(log.borrow().mouse.is_empty());
}

struct NestedTouchCanvases(Rc<RefCell<Vec<&'static str>>>);

impl Render for NestedTouchCanvases {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let surface = |name, claim| {
            let log = self.0.clone();
            canvas(
                |bounds, window, _| window.insert_hitbox(bounds, HitboxBehavior::Normal),
                move |_, hitbox, window, _| {
                    window.on_raw_touch(&hitbox, move |_, _, _| {
                        log.borrow_mut().push(name);
                        claim
                    });
                },
            )
            .absolute()
            .size(px(100.))
        };
        div()
            .relative()
            .size(px(100.))
            .child(surface("parent", true))
            .child(
                div()
                    .relative()
                    .size(px(50.))
                    .child(surface("child", false)),
            )
    }
}

#[gpui::test]
fn raw_touch_offers_only_last_eligible_listener_even_when_it_declines(cx: &mut TestAppContext) {
    let log = Rc::new(RefCell::new(Vec::new()));
    let window = cx.add_window({
        let log = log.clone();
        move |_, _| NestedTouchCanvases(log)
    });
    draw_touch_window(window.into(), cx);
    dispatch(window.into(), cx, pen(1, TouchPhase::Started, 10.));
    dispatch(window.into(), cx, pen(1, TouchPhase::Ended, 10.));
    assert_eq!(log.borrow().as_slice(), ["child"]);
}

struct CachedTouchCanvas(Entity<TouchCanvas>);

impl Render for CachedTouchCanvas {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.0
            .clone()
            .cached(StyleRefinement::default().size(px(100.)))
    }
}

#[gpui::test]
fn raw_touch_cached_frames_preserve_registration_for_new_contacts(cx: &mut TestAppContext) {
    let log = Rc::new(RefCell::new(TouchLog::default()));
    let window = cx.add_window({
        let log = log.clone();
        move |_, cx| CachedTouchCanvas(cx.new(|_| TouchCanvas::new(log)))
    });
    dispatch(window.into(), cx, pen(99, TouchPhase::Moved, 10.));
    draw_touch_window(window.into(), cx);
    let paints = log.borrow().paints;
    assert!(paints > 0);
    for id in [1, 2, 3] {
        draw_touch_window(window.into(), cx);
        dispatch(window.into(), cx, pen(id, TouchPhase::Started, 10.));
        dispatch(window.into(), cx, pen(id, TouchPhase::Ended, 10.));
    }
    assert_eq!(
        log.borrow().paints,
        paints,
        "child must actually reuse its paint"
    );
    assert_eq!(log.borrow().raw.len(), 6);
    assert!(log.borrow().mouse.is_empty());
}
