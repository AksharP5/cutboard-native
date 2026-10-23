use super::*;
use gpui::{TouchEvent, TouchId, TouchSource};
use wayland_protocols::wp::tablet::zv2::client::{
    zwp_tablet_manager_v2, zwp_tablet_pad_dial_v2, zwp_tablet_pad_group_v2, zwp_tablet_pad_ring_v2,
    zwp_tablet_pad_strip_v2, zwp_tablet_pad_v2, zwp_tablet_seat_v2, zwp_tablet_tool_v2,
    zwp_tablet_v2,
};

/// A frame may contain both down and up. Keep those transitions in order while
/// coalescing the axes of each contact segment, regardless of axis event order.
struct TabletContact<T> {
    target: Option<T>,
    position: Point<Pixels>,
    pressure: Option<f32>,
    supports_pressure: bool,
    active: Option<TouchId>,
    pending: SmallVec<[(T, TouchEvent); 2]>,
    axis_sample: Option<usize>,
    delivered: Option<(T, TouchEvent)>,
    frame_time: TouchTimestamp,
}

impl<T: Clone + PartialEq> TabletContact<T> {
    fn new() -> Self {
        Self {
            target: None,
            position: Point::default(),
            pressure: None,
            supports_pressure: false,
            active: None,
            pending: SmallVec::new(),
            axis_sample: None,
            delivered: None,
            frame_time: TouchTimestamp::default(),
        }
    }

    fn proximity_in(&mut self, target: T) {
        self.proximity_out();
        self.target = Some(target);
        self.position = Point::default();
        self.pressure = None;
        self.axis_sample = None;
    }

    fn proximity_out(&mut self) {
        self.finish(TouchPhase::Cancelled);
        self.target = None;
        self.pressure = None;
        self.axis_sample = None;
    }

    fn down(&mut self, id: TouchId) {
        if self.active.is_some() || self.target.is_none() {
            return;
        }
        self.active = Some(id);
        self.push(id, TouchPhase::Started);
    }

    fn up(&mut self) {
        self.finish(TouchPhase::Ended);
    }

    fn finish(&mut self, phase: TouchPhase) {
        let Some(id) = self.active.take() else {
            return;
        };
        if let Some((_, last)) = self.pending.last_mut()
            && last.id == id
            && last.phase == TouchPhase::Moved
        {
            last.phase = phase;
            return;
        }
        self.push(id, phase);
    }

    fn motion(&mut self, position: Point<Pixels>) {
        self.position = position;
        self.update_axes();
    }

    fn pressure(&mut self, pressure: u32) {
        if self.supports_pressure {
            self.pressure = Some(pressure.min(65535) as f32 / 65535.0);
            self.update_axes();
        }
    }

    fn update_axes(&mut self) {
        if self.target.is_none() {
            return;
        }
        // Axes following up still belong to that terminal sample, until
        // proximity changes or a new contact starts.
        if let Some(index) = self.axis_sample {
            let (_, last) = &mut self.pending[index];
            last.position = self.position;
            last.force = self.pressure;
        } else if let Some(id) = self.active {
            self.push(id, TouchPhase::Moved);
        }
    }

    fn push(&mut self, id: TouchId, phase: TouchPhase) {
        if let Some(target) = self.target.clone() {
            self.pending.push((
                target,
                TouchEvent {
                    id,
                    phase,
                    source: TouchSource::Pen,
                    position: self.position,
                    force: self.pressure,
                    ..Default::default()
                },
            ));
            self.axis_sample = Some(self.pending.len() - 1);
        }
    }

    fn frame(&mut self, time: u32, modifiers: Modifiers) -> SmallVec<[(T, TouchEvent); 2]> {
        let timestamp = self.frame_time.extend(time);
        let mut events = std::mem::take(&mut self.pending);
        self.axis_sample = None;
        for (target, event) in &mut events {
            event.timestamp = Some(timestamp);
            event.modifiers = modifiers;
            self.delivered = match event.phase {
                TouchPhase::Started | TouchPhase::Moved => Some((target.clone(), event.clone())),
                TouchPhase::Ended | TouchPhase::Cancelled => None,
            };
        }
        events
    }

    /// Removal has no frame timestamp. Discard unfinished hardware state and
    /// cancel only the contact the application has already received.
    fn cancel(&mut self) -> Option<(T, TouchEvent)> {
        self.pending.clear();
        self.axis_sample = None;
        self.active = None;
        self.target = None;
        self.pressure = None;
        self.delivered.take().map(|(target, mut event)| {
            event.phase = TouchPhase::Cancelled;
            (target, event)
        })
    }

    fn targets(&self, predicate: impl Fn(&T) -> bool) -> bool {
        self.target.as_ref().is_some_and(&predicate)
            || self.pending.iter().any(|(target, _)| predicate(target))
            || self
                .delivered
                .as_ref()
                .is_some_and(|(target, _)| predicate(target))
    }
}

#[derive(Clone, PartialEq)]
pub(super) struct TabletTarget {
    tablet: ObjectId,
    surface: ObjectId,
}

struct TabletTool {
    proxy: zwp_tablet_tool_v2::ZwpTabletToolV2,
    is_pen: bool,
    proximity_serial: Option<u32>,
    contact: TabletContact<TabletTarget>,
}

#[derive(Default)]
pub(super) struct TabletSeat {
    seat: Option<zwp_tablet_seat_v2::ZwpTabletSeatV2>,
    tablets: HashMap<ObjectId, zwp_tablet_v2::ZwpTabletV2>,
    tools: HashMap<ObjectId, TabletTool>,
}

impl TabletSeat {
    pub(super) fn bind(
        &mut self,
        manager: Option<&zwp_tablet_manager_v2::ZwpTabletManagerV2>,
        seat: &wl_seat::WlSeat,
        qh: &QueueHandle<WaylandClientStatePtr>,
    ) {
        self.seat = manager.map(|manager| manager.get_tablet_seat(seat, qh, ()));
    }

    pub(super) fn handle_tool_event(
        &mut self,
        proxy: &zwp_tablet_tool_v2::ZwpTabletToolV2,
        event: zwp_tablet_tool_v2::Event,
        ids: &mut TouchIdAllocator,
        modifiers: Modifiers,
    ) -> SmallVec<[(TabletTarget, TouchEvent); 2]> {
        if let zwp_tablet_tool_v2::Event::Removed = event {
            return self.remove_tool(&proxy.id()).into_iter().collect();
        }
        let Some(tool) = self.tools.get_mut(&proxy.id()) else {
            return SmallVec::new();
        };
        match event {
            zwp_tablet_tool_v2::Event::Type { tool_type } => {
                tool.is_pen = tool_type == WEnum::Value(zwp_tablet_tool_v2::Type::Pen);
            }
            zwp_tablet_tool_v2::Event::Capability { capability } => {
                if capability == WEnum::Value(zwp_tablet_tool_v2::Capability::Pressure) {
                    tool.contact.supports_pressure = true;
                }
            }
            zwp_tablet_tool_v2::Event::ProximityIn {
                serial,
                tablet,
                surface,
            } => {
                tool.proximity_serial = Some(serial);
                tool.contact.proximity_in(TabletTarget {
                    tablet: tablet.id(),
                    surface: surface.id(),
                });
            }
            zwp_tablet_tool_v2::Event::ProximityOut => {
                tool.proximity_serial = None;
                tool.contact.proximity_out();
            }
            zwp_tablet_tool_v2::Event::Down { .. } if tool.is_pen => {
                tool.contact.down(ids.next_id())
            }
            zwp_tablet_tool_v2::Event::Up => tool.contact.up(),
            zwp_tablet_tool_v2::Event::Motion { x, y } => {
                tool.contact.motion(point(px(x as f32), px(y as f32)))
            }
            zwp_tablet_tool_v2::Event::Pressure { pressure } => tool.contact.pressure(pressure),
            zwp_tablet_tool_v2::Event::Frame { time } => {
                return tool.contact.frame(time, modifiers);
            }
            // Eraser, barrel buttons, tilt and hover UX remain separate work.
            _ => {}
        }
        SmallVec::new()
    }

    fn cancel_matching(
        &mut self,
        predicate: impl Fn(&TabletTarget) -> bool,
    ) -> Vec<(TabletTarget, TouchEvent)> {
        let mut events = Vec::new();
        for tool in self.tools.values_mut() {
            if tool.contact.targets(&predicate) {
                tool.proximity_serial = None;
                events.extend(tool.contact.cancel());
            }
        }
        events.sort_unstable_by_key(|(_, event)| event.id);
        events
    }

    pub(super) fn cancel_window(&mut self, surface: &ObjectId) -> Vec<(TabletTarget, TouchEvent)> {
        self.cancel_matching(|target| &target.surface == surface)
    }

    fn remove_tool(&mut self, id: &ObjectId) -> Option<(TabletTarget, TouchEvent)> {
        let mut tool = self.tools.remove(id)?;
        let cancelled = tool.contact.cancel();
        tool.proxy.destroy();
        cancelled
    }

    fn remove_tablet(&mut self, id: &ObjectId) -> Vec<(TabletTarget, TouchEvent)> {
        let cancelled = self.cancel_matching(|target| &target.tablet == id);
        if let Some(tablet) = self.tablets.remove(id) {
            tablet.destroy();
        }
        cancelled
    }

    pub(super) fn teardown(&mut self) -> Vec<(TabletTarget, TouchEvent)> {
        let events = self.cancel_matching(|_| true);
        for (_, tool) in self.tools.drain() {
            tool.proxy.destroy();
        }
        for (_, tablet) in self.tablets.drain() {
            tablet.destroy();
        }
        if let Some(seat) = self.seat.take() {
            seat.destroy();
        }
        events
    }
}

pub(super) fn deliver(
    this: &WaylandClientStatePtr,
    events: impl IntoIterator<Item = (TabletTarget, TouchEvent)>,
) {
    for (target, event) in events {
        let window = this
            .try_get_client()
            .and_then(|client| client.borrow().windows.get(&target.surface).cloned());
        if let Some(window) = window {
            window.handle_input(PlatformInput::Touch(event));
        }
    }
}

delegate_noop!(WaylandClientStatePtr: ignore zwp_tablet_manager_v2::ZwpTabletManagerV2);

impl Dispatch<zwp_tablet_seat_v2::ZwpTabletSeatV2, ()> for WaylandClientStatePtr {
    fn event(
        this: &mut Self,
        seat: &zwp_tablet_seat_v2::ZwpTabletSeatV2,
        event: zwp_tablet_seat_v2::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let client = this.get_client();
        let mut state = client.borrow_mut();
        let current = state.tablet.seat.as_ref() == Some(seat);
        match event {
            zwp_tablet_seat_v2::Event::TabletAdded { id } if current => {
                state.tablet.tablets.insert(id.id(), id);
            }
            zwp_tablet_seat_v2::Event::ToolAdded { id } if current => {
                state.tablet.tools.insert(
                    id.id(),
                    TabletTool {
                        proxy: id,
                        is_pen: false,
                        proximity_serial: None,
                        contact: TabletContact::new(),
                    },
                );
            }
            zwp_tablet_seat_v2::Event::TabletAdded { id } => id.destroy(),
            zwp_tablet_seat_v2::Event::ToolAdded { id } => id.destroy(),
            // Pad controls are not mapped to arbitrary mouse or keyboard actions.
            zwp_tablet_seat_v2::Event::PadAdded { id } => id.destroy(),
            _ => {}
        }
    }

    event_created_child!(WaylandClientStatePtr, zwp_tablet_seat_v2::ZwpTabletSeatV2, [
        zwp_tablet_seat_v2::EVT_TABLET_ADDED_OPCODE => (zwp_tablet_v2::ZwpTabletV2, ()),
        zwp_tablet_seat_v2::EVT_TOOL_ADDED_OPCODE => (zwp_tablet_tool_v2::ZwpTabletToolV2, ()),
        zwp_tablet_seat_v2::EVT_PAD_ADDED_OPCODE => (zwp_tablet_pad_v2::ZwpTabletPadV2, ()),
    ]);
}

impl Dispatch<zwp_tablet_v2::ZwpTabletV2, ()> for WaylandClientStatePtr {
    fn event(
        this: &mut Self,
        tablet: &zwp_tablet_v2::ZwpTabletV2,
        event: zwp_tablet_v2::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let zwp_tablet_v2::Event::Removed = event {
            let client = this.get_client();
            let mut state = client.borrow_mut();
            let events = state.tablet.remove_tablet(&tablet.id());
            drop(state);
            deliver(this, events);
        }
    }
}

impl Dispatch<zwp_tablet_tool_v2::ZwpTabletToolV2, ()> for WaylandClientStatePtr {
    fn event(
        this: &mut Self,
        proxy: &zwp_tablet_tool_v2::ZwpTabletToolV2,
        event: zwp_tablet_tool_v2::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let client = this.get_client();
        let mut state = client.borrow_mut();
        let WaylandClientState {
            tablet,
            touch_ids,
            modifiers,
            ..
        } = &mut *state;
        let events = tablet.handle_tool_event(proxy, event, touch_ids, *modifiers);
        drop(state);
        deliver(this, events);
    }
}

// A pad may already have queued child announcements when we destroy it. Give
// those objects dispatch data and release them as well.
impl Dispatch<zwp_tablet_pad_v2::ZwpTabletPadV2, ()> for WaylandClientStatePtr {
    fn event(
        _: &mut Self,
        _: &zwp_tablet_pad_v2::ZwpTabletPadV2,
        event: zwp_tablet_pad_v2::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let zwp_tablet_pad_v2::Event::Group { pad_group } = event {
            pad_group.destroy();
        }
    }
    event_created_child!(WaylandClientStatePtr, zwp_tablet_pad_v2::ZwpTabletPadV2, [
        zwp_tablet_pad_v2::EVT_GROUP_OPCODE => (zwp_tablet_pad_group_v2::ZwpTabletPadGroupV2, ()),
    ]);
}

impl Dispatch<zwp_tablet_pad_group_v2::ZwpTabletPadGroupV2, ()> for WaylandClientStatePtr {
    fn event(
        _: &mut Self,
        _: &zwp_tablet_pad_group_v2::ZwpTabletPadGroupV2,
        event: zwp_tablet_pad_group_v2::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            zwp_tablet_pad_group_v2::Event::Ring { ring } => ring.destroy(),
            zwp_tablet_pad_group_v2::Event::Strip { strip } => strip.destroy(),
            zwp_tablet_pad_group_v2::Event::Dial { dial } => dial.destroy(),
            _ => {}
        }
    }
    event_created_child!(WaylandClientStatePtr, zwp_tablet_pad_group_v2::ZwpTabletPadGroupV2, [
        zwp_tablet_pad_group_v2::EVT_RING_OPCODE => (zwp_tablet_pad_ring_v2::ZwpTabletPadRingV2, ()),
        zwp_tablet_pad_group_v2::EVT_STRIP_OPCODE => (zwp_tablet_pad_strip_v2::ZwpTabletPadStripV2, ()),
        zwp_tablet_pad_group_v2::EVT_DIAL_OPCODE => (zwp_tablet_pad_dial_v2::ZwpTabletPadDialV2, ()),
    ]);
}
delegate_noop!(WaylandClientStatePtr: ignore zwp_tablet_pad_ring_v2::ZwpTabletPadRingV2);
delegate_noop!(WaylandClientStatePtr: ignore zwp_tablet_pad_strip_v2::ZwpTabletPadStripV2);
delegate_noop!(WaylandClientStatePtr: ignore zwp_tablet_pad_dial_v2::ZwpTabletPadDialV2);

#[cfg(test)]
mod tests {
    use super::*;

    fn pen_contact() -> TabletContact<&'static str> {
        let mut contact = TabletContact::new();
        contact.supports_pressure = true;
        contact.proximity_in("canvas");
        contact
    }

    #[test]
    fn tablet_frame_coalesces_axes_in_either_order() {
        for pressure_first in [false, true] {
            for down_first in [false, true] {
                let mut pen = pen_contact();
                if down_first {
                    pen.down(TouchId(11));
                }
                if pressure_first {
                    pen.pressure(32768);
                }
                pen.motion(point(px(30.), px(40.)));
                if !pressure_first {
                    pen.pressure(32768);
                }
                if !down_first {
                    pen.down(TouchId(11));
                }
                let events = pen.frame(42, Modifiers::shift());
                let [(target, event)] = events.as_slice() else {
                    panic!("one start per frame");
                };
                assert_eq!(*target, "canvas");
                assert_eq!(event.id, TouchId(11));
                assert_eq!(event.source, TouchSource::Pen);
                assert_eq!(event.phase, TouchPhase::Started);
                assert_eq!(event.position, point(px(30.), px(40.)));
                assert!((event.force.unwrap() - 0.5000076).abs() < 0.0000001);
                assert_eq!(event.timestamp, Some(Duration::from_millis(42)));
                assert_eq!(event.modifiers, Modifiers::shift());

                pen.motion(point(px(45.), px(60.)));
                pen.pressure(65535);
                let moved = pen.frame(45, Modifiers::default());
                assert_eq!(moved.len(), 1);
                assert_eq!(moved[0].1.phase, TouchPhase::Moved);
                assert_eq!(moved[0].1.force, Some(1.0));
                assert_eq!(moved[0].1.position, point(px(45.), px(60.)));
            }
        }
    }

    #[test]
    fn tablet_hover_pressure_and_unsupported_pressure_do_not_invent_contacts_or_force() {
        let mut pen = pen_contact();
        pen.pressure(65535);
        pen.motion(point(px(10.), px(20.)));
        assert!(pen.frame(1, Modifiers::default()).is_empty());
        pen.down(TouchId(1));
        assert_eq!(pen.frame(2, Modifiers::default())[0].1.force, Some(1.0));

        let mut no_pressure = TabletContact::new();
        no_pressure.proximity_in("canvas");
        no_pressure.pressure(65535);
        no_pressure.down(TouchId(2));
        assert_eq!(no_pressure.frame(3, Modifiers::default())[0].1.force, None);

        let mut absent = pen_contact();
        absent.down(TouchId(3));
        assert_eq!(absent.frame(4, Modifiers::default())[0].1.force, None);
    }

    #[test]
    fn tablet_down_up_in_one_frame_preserves_both_transitions_and_source_pressure() {
        let mut pen = pen_contact();
        pen.motion(point(px(5.), px(6.)));
        pen.pressure(65535);
        pen.down(TouchId(8));
        pen.up();
        pen.pressure(0);
        pen.proximity_out();
        let events = pen.frame(4, Modifiers::default());
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].1.phase, TouchPhase::Started);
        assert_eq!(events[0].1.force, Some(1.0));
        assert_eq!(events[1].1.phase, TouchPhase::Ended);
        assert_eq!(events[1].1.force, Some(0.0));
        assert_eq!(events[0].1.id, events[1].1.id);
        assert_eq!(events[1].1.position, point(px(5.), px(6.)));
        assert!(pen.cancel().is_none());
        assert!(pen.frame(5, Modifiers::default()).is_empty());
    }

    #[test]
    fn tablet_up_retains_last_reported_force_and_proximity_loss_cancels_only_active_contact() {
        let mut pen = pen_contact();
        pen.down(TouchId(1));
        pen.pressure(65535);
        pen.frame(1, Modifiers::default());
        pen.up();
        pen.proximity_out();
        let events = pen.frame(2, Modifiers::default());
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].1.phase, TouchPhase::Ended);
        assert_eq!(events[0].1.force, Some(1.0));

        pen.proximity_in("canvas");
        pen.down(TouchId(2));
        pen.frame(3, Modifiers::default());
        pen.proximity_out();
        let events = pen.frame(4, Modifiers::default());
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].1.phase, TouchPhase::Cancelled);
        assert!(pen.cancel().is_none());
    }

    #[test]
    fn tablet_removal_without_frame_cancels_last_delivered_sample_once_and_discards_pending() {
        let mut pen = pen_contact();
        pen.motion(point(px(10.), px(20.)));
        pen.pressure(65535);
        pen.down(TouchId(9));
        pen.frame(7, Modifiers::shift());
        pen.motion(point(px(99.), px(100.)));
        pen.pressure(0);
        pen.up();
        pen.proximity_out();
        let (target, cancelled) = pen.cancel().expect("contact delivered before removal");
        assert_eq!(target, "canvas");
        assert_eq!(cancelled.id, TouchId(9));
        assert_eq!(cancelled.phase, TouchPhase::Cancelled);
        assert_eq!(cancelled.position, point(px(10.), px(20.)));
        assert_eq!(cancelled.force, Some(1.0));
        assert_eq!(cancelled.timestamp, Some(Duration::from_millis(7)));
        assert_eq!(cancelled.modifiers, Modifiers::shift());
        assert!(pen.cancel().is_none());
        pen.pressure(65535);
        pen.motion(point(px(200.), px(200.)));
        pen.up();
        assert!(pen.frame(8, Modifiers::default()).is_empty());

        pen.proximity_in("canvas");
        pen.down(TouchId(10));
        assert!(pen.cancel().is_none(), "unframed start was never delivered");
        assert!(pen.frame(9, Modifiers::default()).is_empty());
    }

    #[test]
    fn tablet_proximity_target_survives_up_out_and_new_window_in_one_frame() {
        let mut pen = pen_contact();
        pen.motion(point(px(10.), px(20.)));
        pen.down(TouchId(1));
        pen.up();
        pen.proximity_out();
        pen.proximity_in("other-window");
        pen.motion(point(px(90.), px(80.)));
        pen.pressure(65535);
        pen.down(TouchId(2));
        let events = pen.frame(6, Modifiers::default());
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].0, "canvas");
        assert_eq!(events[1].0, "canvas");
        assert_eq!(events[1].1.phase, TouchPhase::Ended);
        assert_eq!(events[1].1.position, point(px(10.), px(20.)));
        assert_eq!(events[1].1.force, None);
        assert_eq!(events[2].0, "other-window");
        assert_eq!(events[2].1.phase, TouchPhase::Started);
        assert_eq!(events[2].1.position, point(px(90.), px(80.)));
        assert_eq!(events[2].1.force, Some(1.0));
        assert!(!pen.targets(|target| *target == "canvas"));
        assert!(pen.targets(|target| *target == "other-window"));
    }

    #[test]
    fn tablet_reenter_same_window_does_not_rewrite_previous_terminal_sample() {
        let mut pen = pen_contact();
        pen.motion(point(px(1.), px(2.)));
        pen.down(TouchId(1));
        pen.up();
        pen.proximity_out();
        pen.proximity_in("canvas");
        pen.motion(point(px(90.), px(80.)));
        pen.pressure(65535);
        let events = pen.frame(1, Modifiers::default());
        assert_eq!(events.len(), 2);
        assert_eq!(events[1].1.phase, TouchPhase::Ended);
        assert_eq!(events[1].1.position, point(px(1.), px(2.)));
        assert_eq!(events[1].1.force, None);
    }

    #[test]
    fn tablet_ids_remain_fresh_after_seat_teardown_and_timestamp_wrap_is_monotonic() {
        let mut seat = TabletSeat::default();
        let mut ids = TouchIdAllocator::default();
        let first = ids.next_id();
        let second = ids.next_id();
        assert!(seat.teardown().is_empty());
        let third = ids.next_id();
        assert_ne!(first, second);
        assert_ne!(first, third);
        assert_ne!(second, third);

        let mut pen = pen_contact();
        pen.down(first);
        let before = pen.frame(u32::MAX - 2, Modifiers::default());
        pen.motion(point(px(2.), px(3.)));
        let after = pen.frame(2, Modifiers::default());
        assert_eq!(
            after[0].1.timestamp.unwrap() - before[0].1.timestamp.unwrap(),
            Duration::from_millis(5)
        );
    }

    #[test]
    fn tablet_and_touch_dispatch_share_ids_across_seat_teardown() {
        use super::super::touch::tests::TouchFixture;
        use wayland_client::protocol::wl_touch;

        let mut f = TouchFixture::new();
        let mut ids = TouchIdAllocator::default();
        let tool = zwp_tablet_tool_v2::ZwpTabletToolV2::inert(f.surfaces[0].backend().clone());
        let tablet_proxy = zwp_tablet_v2::ZwpTabletV2::inert(f.surfaces[0].backend().clone());
        let mut tablet = TabletSeat::default();
        tablet.tools.insert(
            tool.id(),
            TabletTool {
                proxy: tool.clone(),
                is_pen: true,
                proximity_serial: None,
                contact: TabletContact::new(),
            },
        );
        for event in [
            zwp_tablet_tool_v2::Event::ProximityIn {
                serial: 1,
                tablet: tablet_proxy.clone(),
                surface: f.surfaces[0].clone(),
            },
            zwp_tablet_tool_v2::Event::Down { serial: 2 },
        ] {
            assert!(
                tablet
                    .handle_tool_event(&tool, event, &mut ids, Modifiers::default())
                    .is_empty()
            );
        }
        let pen = tablet.handle_tool_event(
            &tool,
            zwp_tablet_tool_v2::Event::Frame { time: 1 },
            &mut ids,
            Modifiers::default(),
        );
        f.send(f.down(0, 0, 1), &mut ids, Modifiers::default());
        let touch = f.send(wl_touch::Event::Frame, &mut ids, Modifiers::default());
        assert_eq!(pen[0].1.id, TouchId(1));
        assert_eq!(pen[0].1.source, TouchSource::Pen);
        assert_eq!(touch[0].1.id, TouchId(2));
        assert_eq!(touch[0].1.source, TouchSource::Touch);
        assert_eq!(tablet.teardown()[0].1.id, TouchId(1));
        assert_eq!(f.touch.teardown()[0].1.id, TouchId(2));
        // A new tablet tool after seat loss still uses the client allocator.
        let mut replacement = TabletSeat::default();
        replacement.tools.insert(
            tool.id(),
            TabletTool {
                proxy: tool.clone(),
                is_pen: true,
                proximity_serial: None,
                contact: TabletContact::new(),
            },
        );
        for event in [
            zwp_tablet_tool_v2::Event::ProximityIn {
                serial: 3,
                tablet: tablet_proxy,
                surface: f.surfaces[0].clone(),
            },
            zwp_tablet_tool_v2::Event::Down { serial: 4 },
        ] {
            replacement.handle_tool_event(&tool, event, &mut ids, Modifiers::default());
        }
        let next = replacement.handle_tool_event(
            &tool,
            zwp_tablet_tool_v2::Event::Frame { time: 2 },
            &mut ids,
            Modifiers::default(),
        );
        assert_eq!(next[0].1.id, TouchId(3));
    }

    #[test]
    fn tablet_tool_device_window_and_seat_removal_cancel_active_contact_without_a_frame() {
        // This socket never connects to a compositor. Inert protocol objects
        // let the real removal methods release ownership without a display.
        let (socket, _peer) = UnixStream::pair().unwrap();
        let connection = Connection::from_socket(socket).unwrap();
        let backend = connection.backend().downgrade();
        let surface = connection.display().id();
        let id = ObjectId::null();
        drop(connection);

        for removal in ["tool", "tablet", "window", "seat"] {
            for delivered in [false, true] {
                let mut seat = TabletSeat::default();
                seat.seat = Some(zwp_tablet_seat_v2::ZwpTabletSeatV2::inert(backend.clone()));
                seat.tablets.insert(
                    id.clone(),
                    zwp_tablet_v2::ZwpTabletV2::inert(backend.clone()),
                );
                let touch = TouchIdAllocator::default().next_id();
                let mut contact = TabletContact::new();
                contact.supports_pressure = true;
                contact.proximity_in(TabletTarget {
                    tablet: id.clone(),
                    surface: surface.clone(),
                });
                contact.motion(point(px(10.), px(20.)));
                contact.pressure(65535);
                contact.down(touch);
                if delivered {
                    assert_eq!(contact.frame(7, Modifiers::shift()).len(), 1);
                }
                contact.motion(point(px(90.), px(80.)));
                contact.pressure(0);
                seat.tools.insert(
                    id.clone(),
                    TabletTool {
                        proxy: zwp_tablet_tool_v2::ZwpTabletToolV2::inert(backend.clone()),
                        is_pen: true,
                        proximity_serial: Some(42),
                        contact,
                    },
                );
                assert!(
                    seat.cancel_window(&id).is_empty(),
                    "unrelated window must not cancel"
                );
                let events = match removal {
                    "tool" => seat.remove_tool(&id).into_iter().collect::<Vec<_>>(),
                    "tablet" => seat.remove_tablet(&id),
                    "window" => seat.cancel_window(&surface),
                    "seat" => seat.teardown(),
                    _ => unreachable!(),
                };
                assert_eq!(events.len(), usize::from(delivered), "{removal}");
                if delivered {
                    let (target, event) = &events[0];
                    assert_eq!(target.surface, surface);
                    assert_eq!(event.id, touch);
                    assert_eq!(event.phase, TouchPhase::Cancelled);
                    assert_eq!(event.position, point(px(10.), px(20.)));
                    assert_eq!(event.force, Some(1.0));
                    assert_eq!(event.timestamp, Some(Duration::from_millis(7)));
                }
                for tool in seat.tools.values_mut() {
                    tool.contact.up();
                    assert!(tool.contact.frame(8, Modifiers::default()).is_empty());
                    assert!(tool.contact.target.is_none());
                    assert!(tool.proximity_serial.is_none());
                }
                assert!(seat.teardown().is_empty(), "cleanup must not cancel twice");
                assert!(seat.tools.is_empty());
                assert!(seat.tablets.is_empty());
                assert!(seat.seat.is_none());
            }
        }
    }
}
