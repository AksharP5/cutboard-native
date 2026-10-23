use super::*;
use gpui::{TouchEvent, TouchId, TouchSource};
use std::collections::VecDeque;
use wayland_client::protocol::wl_touch;

type TouchEvents = SmallVec<[(ObjectId, TouchEvent); 4]>;

#[derive(Default)]
pub(super) struct TouchSeat {
    proxy: Option<wl_touch::WlTouch>,
    contacts: HashMap<i32, (ObjectId, TouchEvent)>,
    pending: VecDeque<(ObjectId, TouchEvent)>,
    delivered: HashMap<TouchId, (ObjectId, TouchEvent)>,
    time: TouchTimestamp,
}

impl TouchSeat {
    pub(super) fn set_capability(
        &mut self,
        enabled: bool,
        seat: &wl_seat::WlSeat,
        qh: &QueueHandle<WaylandClientStatePtr>,
    ) -> TouchEvents {
        if !enabled {
            return self.teardown();
        }
        if self.proxy.is_none() {
            self.proxy = Some(seat.get_touch(qh, ()));
        }
        SmallVec::new()
    }

    pub(super) fn handle_event(
        &mut self,
        proxy: &wl_touch::WlTouch,
        event: wl_touch::Event,
        ids: &mut TouchIdAllocator,
        serial_tracker: &mut SerialTracker,
        modifiers: Modifiers,
        has_window: impl Fn(&ObjectId) -> bool,
    ) -> TouchEvents {
        if self.proxy.as_ref() != Some(proxy) {
            return SmallVec::new();
        }
        match event {
            wl_touch::Event::Down {
                serial,
                time,
                surface,
                id,
                x,
                y,
            } => {
                let surface = surface.id();
                if self.contacts.contains_key(&id) || !has_window(&surface) {
                    return SmallVec::new();
                }
                serial_tracker.update(SerialKind::TouchPress, serial);
                let event = TouchEvent {
                    id: ids.next_id(),
                    phase: TouchPhase::Started,
                    source: TouchSource::Touch,
                    position: point(px(x as f32), px(y as f32)),
                    force: None,
                    timestamp: Some(self.time.extend(time)),
                    modifiers,
                    ..Default::default()
                };
                self.contacts.insert(id, (surface.clone(), event.clone()));
                self.pending.push_back((surface, event));
            }
            wl_touch::Event::Motion { time, id, x, y } => {
                let Some((surface, event)) = self.contacts.get_mut(&id) else {
                    return SmallVec::new();
                };
                event.phase = TouchPhase::Moved;
                event.position = point(px(x as f32), px(y as f32));
                event.timestamp = Some(self.time.extend(time));
                event.modifiers = modifiers;
                self.pending.push_back((surface.clone(), event.clone()));
            }
            wl_touch::Event::Up { time, id, .. } => {
                let Some((surface, mut event)) = self.contacts.remove(&id) else {
                    return SmallVec::new();
                };
                event.phase = TouchPhase::Ended;
                event.timestamp = Some(self.time.extend(time));
                event.modifiers = modifiers;
                self.pending.push_back((surface, event));
            }
            wl_touch::Event::Cancel => return self.cancel_matching(|_| true),
            // Shape/orientation do not report force and do not classify palms.
            _ => {}
        }
        SmallVec::new()
    }

    // Drain one sample at a time, outside the window callback's borrow. Closing
    // a window from that callback can then discard the rest of its frame.
    fn next_frame_event(&mut self) -> Option<(ObjectId, TouchEvent)> {
        let (surface, event) = self.pending.pop_front()?;
        match event.phase {
            TouchPhase::Started | TouchPhase::Moved => {
                self.delivered
                    .insert(event.id, (surface.clone(), event.clone()));
            }
            TouchPhase::Ended | TouchPhase::Cancelled => {
                self.delivered.remove(&event.id);
            }
        }
        Some((surface, event))
    }

    fn cancel_matching(&mut self, matches: impl Fn(&ObjectId) -> bool) -> TouchEvents {
        self.contacts.retain(|_, (surface, _)| !matches(surface));
        self.pending.retain(|(surface, _)| !matches(surface));
        let mut events: TouchEvents = SmallVec::new();
        self.delivered.retain(|_, (surface, event)| {
            if !matches(surface) {
                return true;
            }
            event.phase = TouchPhase::Cancelled;
            events.push((surface.clone(), event.clone()));
            false
        });
        events.sort_unstable_by_key(|(_, event)| event.id);
        events
    }

    pub(super) fn cancel_window(&mut self, surface: &ObjectId) -> TouchEvents {
        self.cancel_matching(|target| target == surface)
    }

    pub(super) fn teardown(&mut self) -> TouchEvents {
        let events = self.cancel_matching(|_| true);
        if let Some(proxy) = self.proxy.take() {
            proxy.release();
        }
        // A newly bound device may have a different timestamp base. The ID
        // allocator belongs to the client and must survive this reset.
        self.time = TouchTimestamp::default();
        events
    }
}

pub(super) fn deliver(this: &WaylandClientStatePtr, events: TouchEvents) {
    for (surface, event) in events {
        let window = this
            .try_get_client()
            .and_then(|client| client.borrow().windows.get(&surface).cloned());
        if let Some(window) = window {
            window.handle_input(PlatformInput::Touch(event));
        }
    }
}

impl Dispatch<wl_touch::WlTouch, ()> for WaylandClientStatePtr {
    fn event(
        this: &mut Self,
        proxy: &wl_touch::WlTouch,
        event: wl_touch::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let client = this.get_client();
        let mut state = client.borrow_mut();
        if state.touch.proxy.as_ref() != Some(proxy) {
            return;
        }
        let frame = matches!(event, wl_touch::Event::Frame);
        let WaylandClientState {
            touch,
            touch_ids,
            serial_tracker,
            modifiers,
            windows,
            ..
        } = &mut *state;
        let events =
            touch.handle_event(proxy, event, touch_ids, serial_tracker, *modifiers, |id| {
                windows.contains_key(id)
            });
        drop(state);
        deliver(this, events);
        if frame {
            loop {
                let mut state = client.borrow_mut();
                let Some((surface, event)) = state.touch.next_frame_event() else {
                    break;
                };
                let window = state.windows.get(&surface).cloned();
                drop(state);
                if let Some(window) = window {
                    window.handle_input(PlatformInput::Touch(event));
                }
            }
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    struct Registry;
    delegate_noop!(Registry: ignore wl_registry::WlRegistry);

    pub(crate) struct TouchFixture {
        // Isolated local sockets only. No compositor, GPU, window or desktop.
        _connection: Connection,
        _peer: UnixStream,
        qh: QueueHandle<WaylandClientStatePtr>,
        seat: wl_seat::WlSeat,
        pub(crate) touch: TouchSeat,
        proxy: wl_touch::WlTouch,
        serial_tracker: SerialTracker,
        pub(crate) surfaces: [wl_surface::WlSurface; 2],
    }

    impl TouchFixture {
        pub(crate) fn new() -> Self {
            let (socket, peer) = UnixStream::pair().unwrap();
            let connection = Connection::from_socket(socket).unwrap();
            let registry_queue = connection.new_event_queue::<Registry>();
            let registry = connection
                .display()
                .get_registry(&registry_queue.handle(), ());
            let queue = connection.new_event_queue::<WaylandClientStatePtr>();
            let qh = queue.handle();
            let compositor = registry.bind::<wl_compositor::WlCompositor, _, _>(1, 4, &qh, ());
            let surfaces = [
                compositor.create_surface(&qh, ()),
                compositor.create_surface(&qh, ()),
            ];
            let seat = registry.bind::<wl_seat::WlSeat, _, _>(2, 5, &qh, ());
            let mut touch = TouchSeat::default();
            assert!(touch.set_capability(true, &seat, &qh).is_empty());
            let proxy = touch.proxy.clone().unwrap();
            Self {
                _connection: connection,
                _peer: peer,
                qh,
                seat,
                touch,
                proxy,
                serial_tracker: SerialTracker::new(),
                surfaces,
            }
        }

        pub(crate) fn send(
            &mut self,
            event: wl_touch::Event,
            ids: &mut TouchIdAllocator,
            modifiers: Modifiers,
        ) -> TouchEvents {
            let frame = matches!(event, wl_touch::Event::Frame)
                && self.touch.proxy.as_ref() == Some(&self.proxy);
            let mut events = self.touch.handle_event(
                &self.proxy,
                event,
                ids,
                &mut self.serial_tracker,
                modifiers,
                |id| self.surfaces.iter().any(|surface| surface.id() == *id),
            );
            if frame {
                events.extend(std::iter::from_fn(|| self.touch.next_frame_event()));
            }
            events
        }

        pub(crate) fn down(&self, id: i32, window: usize, time: u32) -> wl_touch::Event {
            wl_touch::Event::Down {
                serial: 1,
                time,
                surface: self.surfaces[window].clone(),
                id,
                x: 10.25,
                y: 20.5,
            }
        }

        fn frame(&mut self, ids: &mut TouchIdAllocator) -> TouchEvents {
            self.send(wl_touch::Event::Frame, ids, Modifiers::default())
        }
    }

    #[test]
    fn touch_frame_preserves_contact_order_id_reuse_and_terminal_coordinates() {
        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        assert!(
            f.send(f.down(7, 0, 10), &mut ids, Modifiers::shift())
                .is_empty()
        );
        assert!(
            f.send(f.down(9, 1, 11), &mut ids, Modifiers::default())
                .is_empty()
        );
        // A duplicate live down cannot steal capture or allocate another ID.
        f.send(f.down(7, 1, 12), &mut ids, Modifiers::default());
        f.send(
            wl_touch::Event::Motion {
                time: 12,
                id: 9,
                x: 31.5,
                y: 42.25,
            },
            &mut ids,
            Modifiers::shift(),
        );
        f.send(
            wl_touch::Event::Motion {
                time: 13,
                id: 7,
                x: -3.5,
                y: 1000.25,
            },
            &mut ids,
            Modifiers::default(),
        );
        f.send(
            wl_touch::Event::Up {
                serial: 2,
                time: 14,
                id: 7,
            },
            &mut ids,
            Modifiers::shift(),
        );
        f.send(f.down(7, 1, 15), &mut ids, Modifiers::default());
        f.send(
            wl_touch::Event::Up {
                serial: 3,
                time: 16,
                id: 7,
            },
            &mut ids,
            Modifiers::default(),
        );
        let events = f.frame(&mut ids);
        assert_eq!(
            events
                .iter()
                .map(|(_, e)| (e.id, e.phase))
                .collect::<Vec<_>>(),
            vec![
                (TouchId(1), TouchPhase::Started),
                (TouchId(2), TouchPhase::Started),
                (TouchId(2), TouchPhase::Moved),
                (TouchId(1), TouchPhase::Moved),
                (TouchId(1), TouchPhase::Ended),
                (TouchId(3), TouchPhase::Started),
                (TouchId(3), TouchPhase::Ended),
            ]
        );
        assert_eq!(
            events
                .iter()
                .map(|(_, e)| e.timestamp.unwrap().as_millis())
                .collect::<Vec<_>>(),
            vec![10, 11, 12, 13, 14, 15, 16]
        );
        assert_eq!(
            events.iter().map(|(s, _)| s.clone()).collect::<Vec<_>>(),
            vec![
                f.surfaces[0].id(),
                f.surfaces[1].id(),
                f.surfaces[1].id(),
                f.surfaces[0].id(),
                f.surfaces[0].id(),
                f.surfaces[1].id(),
                f.surfaces[1].id(),
            ]
        );
        assert_eq!(events[4].1.position, point(px(-3.5), px(1000.25)));
        assert_eq!(events[6].1.position, point(px(10.25), px(20.5)));
        assert_eq!(events[0].1.modifiers, Modifiers::shift());
        assert_eq!(events[3].1.modifiers, Modifiers::default());
        assert_eq!(events[4].1.modifiers, Modifiers::shift());
        assert!(events.iter().all(|(_, e)| e.source == TouchSource::Touch
            && e.force.is_none()
            && e.predicted_position.is_none()));
        assert!(f.frame(&mut ids).is_empty());
        assert_eq!(
            f.touch
                .teardown()
                .iter()
                .map(|(_, e)| e.id)
                .collect::<Vec<_>>(),
            vec![TouchId(2)]
        );
    }

    #[test]
    fn touch_motion_and_up_keep_down_surface_without_pointer_focus() {
        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        f.send(f.down(1, 0, 1), &mut ids, Modifiers::default());
        f.frame(&mut ids);
        // Only down consults the window map; motion never consults mouse focus.
        let events = f.touch.handle_event(
            &f.proxy,
            wl_touch::Event::Motion {
                time: 2,
                id: 1,
                x: 501.5,
                y: -40.25,
            },
            &mut ids,
            &mut f.serial_tracker,
            Modifiers::shift(),
            |_| panic!("continuation must keep capture"),
        );
        assert!(events.is_empty());
        let moved = f.frame(&mut ids);
        assert_eq!(moved[0].0, f.surfaces[0].id());
        assert_eq!(moved[0].1.position, point(px(501.5), px(-40.25)));
        f.send(
            wl_touch::Event::Up {
                serial: 2,
                time: 7,
                id: 1,
            },
            &mut ids,
            Modifiers::default(),
        );
        let up = f.frame(&mut ids);
        assert_eq!(up[0].0, f.surfaces[0].id());
        assert_eq!(up[0].1.position, moved[0].1.position);
        assert_eq!(up[0].1.timestamp, Some(Duration::from_millis(7)));
        f.send(
            wl_touch::Event::Motion {
                time: 8,
                id: 1,
                x: 0.,
                y: 0.,
            },
            &mut ids,
            Modifiers::default(),
        );
        f.send(
            wl_touch::Event::Up {
                serial: 3,
                time: 9,
                id: 1,
            },
            &mut ids,
            Modifiers::default(),
        );
        assert!(f.frame(&mut ids).is_empty());
        assert!(f.touch.teardown().is_empty());
    }

    #[test]
    fn touch_cancel_without_frame_discards_unseen_starts_and_reused_ids() {
        for delivered in [false, true] {
            let mut f = TouchFixture::new();
            let mut ids = TouchIdAllocator::default();
            f.send(f.down(5, 0, 10), &mut ids, Modifiers::shift());
            if delivered {
                f.frame(&mut ids);
            }
            f.send(
                wl_touch::Event::Motion {
                    time: 11,
                    id: 5,
                    x: 80.,
                    y: 90.,
                },
                &mut ids,
                Modifiers::default(),
            );
            f.send(
                wl_touch::Event::Up {
                    serial: 2,
                    time: 12,
                    id: 5,
                },
                &mut ids,
                Modifiers::default(),
            );
            f.send(f.down(5, 1, 13), &mut ids, Modifiers::default());
            let events = f.send(wl_touch::Event::Cancel, &mut ids, Modifiers::default());
            assert_eq!(events.len(), usize::from(delivered));
            if delivered {
                let (surface, event) = &events[0];
                assert_eq!(*surface, f.surfaces[0].id());
                assert_eq!(event.id, TouchId(1));
                assert_eq!(event.phase, TouchPhase::Cancelled);
                assert_eq!(event.position, point(px(10.25), px(20.5)));
                assert_eq!(event.timestamp, Some(Duration::from_millis(10)));
                assert_eq!(event.modifiers, Modifiers::shift());
            }
            assert!(
                f.send(wl_touch::Event::Cancel, &mut ids, Modifiers::default())
                    .is_empty()
            );
            f.send(
                wl_touch::Event::Motion {
                    time: 14,
                    id: 5,
                    x: 0.,
                    y: 0.,
                },
                &mut ids,
                Modifiers::default(),
            );
            f.send(
                wl_touch::Event::Up {
                    serial: 3,
                    time: 15,
                    id: 5,
                },
                &mut ids,
                Modifiers::default(),
            );
            assert!(f.frame(&mut ids).is_empty());
            f.send(f.down(5, 0, 16), &mut ids, Modifiers::default());
            assert_eq!(f.frame(&mut ids)[0].1.id, TouchId(3));
        }
    }

    #[test]
    fn touch_window_removal_preserves_other_contacts_and_pending_order() {
        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        for (id, window) in [(8, 0), (3, 1), (1, 0)] {
            f.send(f.down(id, window, 1), &mut ids, Modifiers::default());
        }
        f.frame(&mut ids);
        f.send(
            wl_touch::Event::Up {
                serial: 2,
                time: 2,
                id: 8,
            },
            &mut ids,
            Modifiers::default(),
        );
        // Reuse the removed window's compositor ID on the surviving window.
        f.send(f.down(8, 1, 3), &mut ids, Modifiers::default());
        f.send(
            wl_touch::Event::Motion {
                time: 4,
                id: 3,
                x: 30.,
                y: 40.,
            },
            &mut ids,
            Modifiers::default(),
        );
        f.send(
            wl_touch::Event::Motion {
                time: 5,
                id: 1,
                x: 50.,
                y: 60.,
            },
            &mut ids,
            Modifiers::default(),
        );
        let cancelled = f.touch.cancel_window(&f.surfaces[0].id());
        assert_eq!(
            cancelled
                .iter()
                .map(|(_, e)| (e.id, e.phase))
                .collect::<Vec<_>>(),
            vec![
                (TouchId(1), TouchPhase::Cancelled),
                (TouchId(3), TouchPhase::Cancelled)
            ]
        );
        assert!(f.touch.cancel_window(&f.surfaces[0].id()).is_empty());
        f.send(
            wl_touch::Event::Up {
                serial: 3,
                time: 6,
                id: 1,
            },
            &mut ids,
            Modifiers::default(),
        );
        let events = f.frame(&mut ids);
        assert_eq!(
            events
                .iter()
                .map(|(_, e)| (e.id, e.phase))
                .collect::<Vec<_>>(),
            vec![
                (TouchId(4), TouchPhase::Started),
                (TouchId(2), TouchPhase::Moved)
            ]
        );
        assert!(
            events
                .iter()
                .all(|(surface, _)| *surface == f.surfaces[1].id())
        );
        assert!(
            f.touch
                .handle_event(
                    &f.proxy,
                    f.down(20, 0, 7),
                    &mut ids,
                    &mut f.serial_tracker,
                    Modifiers::default(),
                    |_| false
                )
                .is_empty()
        );
        assert!(f.frame(&mut ids).is_empty());
        assert_eq!(f.touch.teardown().len(), 2);
        assert!(f.touch.teardown().is_empty());
    }

    #[test]
    fn touch_window_cleanup_during_frame_discards_remaining_replay() {
        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        f.send(f.down(1, 0, 1), &mut ids, Modifiers::default());
        f.send(f.down(2, 0, 2), &mut ids, Modifiers::default());
        f.send(f.down(3, 1, 3), &mut ids, Modifiers::default());
        f.send(
            wl_touch::Event::Motion {
                time: 4,
                id: 1,
                x: 99.,
                y: 100.,
            },
            &mut ids,
            Modifiers::default(),
        );
        let (_, start) = f.touch.next_frame_event().unwrap();
        assert_eq!(start.id, TouchId(1));
        let cancelled = f.touch.cancel_window(&f.surfaces[0].id());
        assert_eq!(cancelled.len(), 1);
        assert_eq!(cancelled[0].1.id, start.id);
        assert_eq!(cancelled[0].1.position, start.position);
        let remaining = f.frame(&mut ids);
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].1.id, TouchId(3));
    }

    #[test]
    fn touch_capability_and_seat_loss_cancel_once_reject_old_proxy_and_keep_ids() {
        for capability_loss in [false, true] {
            let mut f = TouchFixture::new();
            let mut ids = TouchIdAllocator::default();
            f.send(f.down(1, 0, 1), &mut ids, Modifiers::default());
            f.frame(&mut ids);
            f.send(
                wl_touch::Event::Motion {
                    time: 2,
                    id: 1,
                    x: 80.,
                    y: 90.,
                },
                &mut ids,
                Modifiers::default(),
            );
            assert!(f.touch.set_capability(true, &f.seat, &f.qh).is_empty());
            assert_eq!(f.touch.proxy.as_ref(), Some(&f.proxy));
            let events = if capability_loss {
                f.touch.set_capability(false, &f.seat, &f.qh)
            } else {
                f.touch.teardown()
            };
            assert_eq!(events.len(), 1);
            assert_eq!(events[0].1.phase, TouchPhase::Cancelled);
            assert_eq!(events[0].1.position, point(px(10.25), px(20.5)));
            assert!(f.touch.set_capability(false, &f.seat, &f.qh).is_empty());
            assert!(f.touch.next_frame_event().is_none());
            assert!(f.touch.proxy.is_none());
            // Old events remain invalid even after the capability returns.
            assert!(f.touch.set_capability(true, &f.seat, &f.qh).is_empty());
            assert_ne!(f.touch.proxy.as_ref(), Some(&f.proxy));
            f.send(f.down(2, 0, 3), &mut ids, Modifiers::default());
            f.send(
                wl_touch::Event::Motion {
                    time: 3,
                    id: 1,
                    x: 0.,
                    y: 0.,
                },
                &mut ids,
                Modifiers::default(),
            );
            f.send(
                wl_touch::Event::Up {
                    serial: 3,
                    time: 4,
                    id: 1,
                },
                &mut ids,
                Modifiers::default(),
            );
            assert!(f.frame(&mut ids).is_empty());
            assert!(
                f.send(wl_touch::Event::Cancel, &mut ids, Modifiers::default())
                    .is_empty()
            );
            f.proxy = f.touch.proxy.clone().unwrap();
            f.send(f.down(1, 0, 5), &mut ids, Modifiers::default());
            let fresh = f.frame(&mut ids);
            assert_eq!(fresh[0].1.id, TouchId(2));
            assert_eq!(fresh[0].1.timestamp, Some(Duration::from_millis(5)));
        }
    }

    #[test]
    fn touch_timestamp_wrap_extends_each_ordered_sample_across_contacts() {
        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        f.send(f.down(1, 0, u32::MAX - 2), &mut ids, Modifiers::default());
        f.send(f.down(2, 0, u32::MAX), &mut ids, Modifiers::default());
        f.send(
            wl_touch::Event::Motion {
                time: 2,
                id: 1,
                x: 30.,
                y: 40.,
            },
            &mut ids,
            Modifiers::default(),
        );
        f.send(
            wl_touch::Event::Up {
                serial: 2,
                time: 2,
                id: 1,
            },
            &mut ids,
            Modifiers::default(),
        );
        let events = f.frame(&mut ids);
        assert_eq!(
            events
                .iter()
                .map(|(_, e)| e.timestamp.unwrap().as_millis())
                .collect::<Vec<_>>(),
            vec![4294967293, 4294967295, 4294967298, 4294967298]
        );
        assert_eq!(events[3].1.position, point(px(30.), px(40.)));
        let cancelled = f.send(wl_touch::Event::Cancel, &mut ids, Modifiers::default());
        assert_eq!(
            cancelled[0].1.timestamp,
            Some(Duration::from_millis(4294967295))
        );
    }

    #[test]
    fn touch_shape_orientation_and_unknown_ids_do_not_invent_force_or_contacts() {
        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        f.send(
            wl_touch::Event::Motion {
                time: 1,
                id: 8,
                x: 0.,
                y: 0.,
            },
            &mut ids,
            Modifiers::default(),
        );
        f.send(
            wl_touch::Event::Up {
                serial: 1,
                time: 2,
                id: 8,
            },
            &mut ids,
            Modifiers::default(),
        );
        assert!(f.frame(&mut ids).is_empty());
        f.send(f.down(8, 0, 3), &mut ids, Modifiers::default());
        f.send(
            wl_touch::Event::Shape {
                id: 8,
                major: 100.,
                minor: 80.,
            },
            &mut ids,
            Modifiers::default(),
        );
        f.send(
            wl_touch::Event::Orientation {
                id: 8,
                orientation: 90.,
            },
            &mut ids,
            Modifiers::default(),
        );
        let events = f.frame(&mut ids);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].1.id, TouchId(1));
        assert_eq!(events[0].1.force, None);
    }

    #[test]
    fn touch_down_selection_serial_is_available_before_frame_and_orders_wrap_and_zero() {
        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        assert!(f.serial_tracker.selection_serial().is_none());
        for (id, serial) in [(1, u32::MAX), (2, 0)] {
            let events = f.send(
                wl_touch::Event::Down {
                    serial,
                    time: id as u32,
                    surface: f.surfaces[0].clone(),
                    id,
                    x: 10.,
                    y: 20.,
                },
                &mut ids,
                Modifiers::default(),
            );
            assert!(events.is_empty());
            assert_eq!(
                f.serial_tracker.get(SerialKind::TouchPress).as_raw(),
                serial
            );
            assert_eq!(
                f.serial_tracker.selection_serial().unwrap().as_raw(),
                serial
            );
        }
        // Delivery of an older touch frame cannot replace newer keyboard input.
        f.serial_tracker.update(SerialKind::KeyPress, 1);
        assert_eq!(f.frame(&mut ids).len(), 2);
        assert_eq!(f.serial_tracker.selection_serial().unwrap().as_raw(), 1);
        f.send(
            wl_touch::Event::Up {
                serial: 2,
                time: 3,
                id: 2,
            },
            &mut ids,
            Modifiers::default(),
        );
        assert_eq!(f.serial_tracker.selection_serial().unwrap().as_raw(), 1);
        f.serial_tracker.update(SerialKind::MousePress, 3);
        f.frame(&mut ids);
        assert_eq!(f.serial_tracker.selection_serial().unwrap().as_raw(), 3);
    }

    #[test]
    fn touch_rejected_down_does_not_replace_selection_serial() {
        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        let unknown_window = f.down(1, 0, 1);
        assert!(
            f.touch
                .handle_event(
                    &f.proxy,
                    unknown_window,
                    &mut ids,
                    &mut f.serial_tracker,
                    Modifiers::default(),
                    |_| false,
                )
                .is_empty()
        );
        assert!(f.serial_tracker.selection_serial().is_none());
        f.send(f.down(1, 0, 2), &mut ids, Modifiers::default());
        assert_eq!(f.serial_tracker.selection_serial().unwrap().as_raw(), 1);
        f.send(
            wl_touch::Event::Down {
                serial: 99,
                time: 3,
                surface: f.surfaces[1].clone(),
                id: 1,
                x: 30.,
                y: 40.,
            },
            &mut ids,
            Modifiers::default(),
        );
        assert_eq!(f.serial_tracker.selection_serial().unwrap().as_raw(), 1);
        f.touch.teardown();
        f.touch.set_capability(true, &f.seat, &f.qh);
        // The old proxy stays invalid after a replacement has been bound.
        assert!(
            f.touch
                .handle_event(
                    &f.proxy,
                    wl_touch::Event::Down {
                        serial: 100,
                        time: 4,
                        surface: f.surfaces[0].clone(),
                        id: 2,
                        x: 10.,
                        y: 20.,
                    },
                    &mut ids,
                    &mut f.serial_tracker,
                    Modifiers::default(),
                    |_| panic!("retired proxy must be rejected before window lookup"),
                )
                .is_empty()
        );
        assert_eq!(f.serial_tracker.get(SerialKind::TouchPress).as_raw(), 1);
        assert_eq!(f.serial_tracker.selection_serial().unwrap().as_raw(), 1);
        assert!(f.touch.next_frame_event().is_none());
    }
}
