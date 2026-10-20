use gpui::{Bounds, Div, Pixels, div, prelude::*};
use serde::Serialize;
use serde_json::Value;
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    rc::Rc,
};

/// Source snapScrollToDevicePixels aligns canvas painting, while DOM overlays keep raw scroll.
pub fn canvas_scroll(scroll: (f64, f64), zoom: f64, scale: f64) -> (f64, f64) {
    let pixels = zoom * scale;
    if pixels <= 0. {
        return scroll;
    }
    // JavaScript Math.round breaks negative half ties toward positive infinity.
    let snap = |value: f64| (value * pixels + 0.5).floor() / pixels;
    (snap(scroll.0), snap(scroll.1))
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UiName {
    StylesPanel,
    Sidebar,
    Stats,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Side {
    Left,
    Right,
}

#[derive(Clone, PartialEq, Serialize)]
struct SideUi {
    name: UiName,
    side: Side,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    visible: bool,
}

struct Panel {
    name: UiName,
    bounds: Rc<Cell<Option<Bounds<Pixels>>>>,
}

struct Retained {
    rect: SideUi,
    viewport_width: f64,
}

#[derive(Clone, PartialEq, Serialize)]
struct Viewport {
    width: f64,
    height: f64,
    scale: f64,
    #[serde(rename = "sideUi")]
    side_ui: Vec<SideUi>,
}

#[derive(Default)]
struct State {
    canvas: Bounds<Pixels>,
    scale: Option<f64>,
    panels: Vec<Panel>,
    retained: BTreeMap<UiName, Retained>,
    sent: Option<Viewport>,
}

#[derive(Clone, Default)]
pub struct Measurements(Rc<RefCell<State>>);

impl Measurements {
    pub fn invalidate(&self) {
        self.0.borrow_mut().sent = None;
    }

    /// Register only the panels included in this render. Their slots are overwritten on prepaint.
    pub fn begin_frame(&self) {
        self.0.borrow_mut().panels.clear();
    }

    pub fn set_canvas(&self, bounds: Bounds<Pixels>) {
        self.0.borrow_mut().canvas = bounds;
    }

    pub fn set_scale(&self, scale: f64) {
        self.0.borrow_mut().scale = Some(scale);
    }

    pub fn observe(&self, name: UiName, panel: Div) -> Div {
        let bounds = Rc::new(Cell::new(None));
        self.0.borrow_mut().panels.push(Panel {
            name,
            bounds: bounds.clone(),
        });
        // Measure the completed panel's border-box, without changing its padding or layout.
        let panel = panel.debug_selector(move || {
            match name {
                UiName::StylesPanel => "viewport-styles-panel",
                UiName::Sidebar => "viewport-sidebar",
                UiName::Stats => "viewport-stats",
            }
            .into()
        });
        div()
            .absolute()
            .inset_0()
            .child(panel)
            .on_children_prepainted(move |children, _, _| bounds.set(children.first().copied()))
    }

    /// Flush after all panels have prepainted. Unchanged frames produce no RPC payload.
    pub fn take_changed(&self) -> Option<Value> {
        let mut state = self.0.borrow_mut();
        let canvas = state.canvas;
        let width = f64::from(canvas.size.width);
        let height = f64::from(canvas.size.height);
        if !width.is_finite() || !height.is_finite() || width <= 0. || height <= 0. {
            return None;
        }
        let mut visible = BTreeMap::<UiName, Bounds<Pixels>>::new();
        for panel in &state.panels {
            if let Some(bounds) = panel.bounds.get() {
                visible
                    .entry(panel.name)
                    .and_modify(|current| *current = current.union(&bounds))
                    .or_insert(bounds);
            }
        }
        for (name, bounds) in &visible {
            let left = f64::from(bounds.left() - canvas.left());
            let top = f64::from(bounds.top() - canvas.top());
            let right = f64::from(bounds.right() - canvas.left());
            let bottom = f64::from(bounds.bottom() - canvas.top());
            let side = match name {
                UiName::StylesPanel => Side::Left,
                UiName::Sidebar | UiName::Stats => Side::Right,
            };
            state.retained.insert(
                *name,
                Retained {
                    rect: SideUi {
                        name: *name,
                        side,
                        left,
                        top,
                        right,
                        bottom,
                        visible: true,
                    },
                    viewport_width: width,
                },
            );
        }
        let side_ui = state
            .retained
            .iter()
            .map(|(name, retained)| {
                let mut rect = retained.rect.clone();
                rect.visible = visible.contains_key(name);
                if !rect.visible && rect.side == Side::Right {
                    let dx = width - retained.viewport_width;
                    rect.left += dx;
                    rect.right += dx;
                }
                rect
            })
            .collect();
        let viewport = Viewport {
            width,
            height,
            scale: state.scale.unwrap_or(1.),
            side_ui,
        };
        if state.sent.as_ref() == Some(&viewport) {
            return None;
        }
        let params =
            serde_json::to_value(&viewport).expect("Native viewport dimensions are finite");
        state.sent = Some(viewport);
        Some(params)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{
        Context, IntoElement, Modifiers, MouseButton, Render, TestAppContext, TestDispatcher,
        VisualTestContext, Window, canvas, point, px, size,
    };
    use serde_json::json;

    #[test]
    fn canvas_scroll_matches_the_source_at_fractional_scales_and_negative_half_pixels() {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let mut cases = Vec::new();
        for zoom in [0.25, 1., 4.] {
            for scale in [1., 1.25, 2.] {
                for pixel in [0.5, -0.5, 1.5, -1.5, 0.3125, -0.3125] {
                    cases.push(json!({"scrollX":pixel / (zoom * scale),"scrollY":-pixel / (zoom * scale),"zoom":zoom,"scale":scale}));
                }
            }
        }
        let mut child = Command::new("bun")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .args([
                "-e",
                r#"
                import {snapScrollToDevicePixels} from '@excalidraw/excalidraw/renderer/helpers';
                const cases=JSON.parse(await Bun.stdin.text());
                console.log(JSON.stringify(cases.map(({scrollX,scrollY,zoom,scale})=>{
                    const state=snapScrollToDevicePixels({scrollX,scrollY,zoom:{value:zoom}},scale);
                    return [state.scrollX,state.scrollY];
                })));
            "#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&cases).unwrap())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let expected: Vec<[f64; 2]> = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(expected.len(), cases.len());
        for (case, expected) in cases.iter().zip(expected) {
            assert_eq!(
                canvas_scroll(
                    (
                        case["scrollX"].as_f64().unwrap(),
                        case["scrollY"].as_f64().unwrap()
                    ),
                    case["zoom"].as_f64().unwrap(),
                    case["scale"].as_f64().unwrap()
                ),
                (expected[0], expected[1])
            );
        }
    }

    fn bounds(x: f32, y: f32, width: f32, height: f32) -> Bounds<Pixels> {
        Bounds::new(point(px(x), px(y)), size(px(width), px(height)))
    }

    fn measured(tracker: &Measurements, name: UiName, bounds: Bounds<Pixels>) {
        tracker.observe(name, div());
        tracker
            .0
            .borrow()
            .panels
            .last()
            .unwrap()
            .bounds
            .set(Some(bounds));
    }

    #[test]
    fn measurements_are_relative_union_visible_panels_and_publish_only_changes() {
        let tracker = Measurements::default();
        tracker.begin_frame();
        tracker.set_canvas(bounds(25., 40., 1000., 700.));
        measured(&tracker, UiName::StylesPanel, bounds(41., 116., 252., 544.));
        measured(&tracker, UiName::Sidebar, bounds(689., 105., 320., 570.));
        measured(&tracker, UiName::Sidebar, bounds(669., 106., 340., 568.));
        measured(&tracker, UiName::Stats, bounds(689., 106., 320., 400.));
        let payload = tracker.take_changed().unwrap();
        assert_eq!(payload["width"], 1000.);
        assert_eq!(payload["height"], 700.);
        assert_eq!(
            payload["sideUi"],
            json!([
                {"name":"stylesPanel","side":"left","left":16.,"top":76.,"right":268.,"bottom":620.,"visible":true},
                {"name":"sidebar","side":"right","left":644.,"top":65.,"right":984.,"bottom":635.,"visible":true},
                {"name":"stats","side":"right","left":664.,"top":66.,"right":984.,"bottom":466.,"visible":true},
            ])
        );
        assert!(tracker.take_changed().is_none());
        tracker.invalidate();
        assert_eq!(tracker.take_changed().unwrap(), payload);
        assert!(tracker.take_changed().is_none());
        // A layout-only prepaint overwrites an existing slot instead of accumulating old bounds.
        tracker.0.borrow().panels[2]
            .bounds
            .set(Some(bounds(679., 106., 330., 568.)));
        assert_eq!(tracker.take_changed().unwrap()["sideUi"][1]["left"], 654.);
        assert!(tracker.take_changed().is_none());
    }

    #[test]
    fn hidden_panels_keep_measured_edge_footprints_through_resize() {
        let tracker = Measurements::default();
        tracker.set_canvas(bounds(0., 0., 1000., 700.));
        measured(&tracker, UiName::StylesPanel, bounds(16., 76., 252., 544.));
        measured(&tracker, UiName::Sidebar, bounds(644., 65., 340., 570.));
        tracker.take_changed().unwrap();
        tracker.begin_frame();
        tracker.set_canvas(bounds(0., 0., 800., 600.));
        let hidden = tracker.take_changed().unwrap();
        assert_eq!(hidden["sideUi"][0]["right"], 268.);
        assert_eq!(hidden["sideUi"][1]["left"], 444.);
        assert_eq!(hidden["sideUi"][1]["right"], 784.);
        assert!(
            hidden["sideUi"]
                .as_array()
                .unwrap()
                .iter()
                .all(|panel| panel["visible"] == false)
        );
        assert!(tracker.take_changed().is_none());
        tracker.set_canvas(bounds(0., 0., 1200., 600.));
        assert_eq!(tracker.take_changed().unwrap()["sideUi"][1]["left"], 844.);
    }

    struct Probe {
        viewport: Measurements,
        sidebar: bool,
        clicks: usize,
    }

    impl Render for Probe {
        fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            self.viewport.begin_frame();
            let canvas_viewport = self.viewport.clone();
            div()
                .size_full()
                .relative()
                .child(
                    div()
                        .absolute()
                        .inset_0()
                        .child(
                            canvas(
                                move |bounds, _, _| canvas_viewport.set_canvas(bounds),
                                |_, _, _, _| {},
                            )
                            .size_full(),
                        )
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(|probe, _, _, _| probe.clicks += 1),
                        ),
                )
                .child(
                    self.viewport.observe(
                        UiName::StylesPanel,
                        div()
                            .absolute()
                            .occlude()
                            .left(px(16.))
                            .top(px(76.))
                            .bottom(px(80.))
                            .w(px(252.))
                            .border_1()
                            .p_3(),
                    ),
                )
                .child(
                    self.viewport.observe(
                        UiName::Stats,
                        div()
                            .absolute()
                            .occlude()
                            .right(px(16.))
                            .top(px(66.))
                            .bottom(px(65.))
                            .w(px(320.))
                            .border_1()
                            .p_3(),
                    ),
                )
                .when(self.sidebar, |root| {
                    root.child(
                        self.viewport.observe(
                            UiName::Sidebar,
                            div()
                                .absolute()
                                .occlude()
                                .right(px(16.))
                                .top(px(65.))
                                .bottom(px(65.))
                                .w(px(340.))
                                .border_1()
                                .p_3(),
                        ),
                    )
                })
                .child(
                    div()
                        .id("viewport-toggle")
                        .debug_selector(|| "viewport-toggle".into())
                        .absolute()
                        .left(px(276.))
                        .top(px(10.))
                        .w(px(40.))
                        .h(px(30.))
                        .on_click(cx.listener(|probe, _, _, cx| {
                            probe.sidebar = !probe.sidebar;
                            cx.notify();
                        })),
                )
        }
    }

    #[test]
    fn native_prepaint_measures_border_boxes_and_hidden_narrow_panels_without_blocking_canvas() {
        let platform = gpui_platform::current_platform(true);
        let mut app = TestAppContext::build_with_text_system(
            TestDispatcher::new(601),
            Some("native_viewport"),
            platform.text_system(),
        );
        let viewport = Measurements::default();
        let (probe, cx) = app.add_window_view(|_, _| Probe {
            viewport: viewport.clone(),
            sidebar: true,
            clicks: 0,
        });
        let draw = |cx: &mut VisualTestContext| {
            cx.update(|window, cx| {
                window.refresh();
                window.draw(cx).clear(cx);
            })
        };
        cx.simulate_resize(size(px(1000.), px(700.)));
        draw(cx);
        let visible = viewport.take_changed().unwrap();
        for (index, selector) in [
            (0, "viewport-styles-panel"),
            (1, "viewport-sidebar"),
            (2, "viewport-stats"),
        ] {
            let actual = cx.debug_bounds(selector).unwrap();
            let rect = &visible["sideUi"][index];
            assert_eq!(rect["left"], f64::from(actual.left()));
            assert_eq!(rect["right"], f64::from(actual.right()));
            assert_eq!(rect["top"], f64::from(actual.top()));
            assert_eq!(rect["bottom"], f64::from(actual.bottom()));
        }
        assert_eq!(visible["sideUi"][0]["right"], 268.);
        cx.simulate_click(point(px(400.), px(300.)), Modifiers::none());
        cx.run_until_parked();
        assert_eq!(cx.read_entity(&probe, |probe, _| probe.clicks), 1);
        draw(cx);
        assert!(viewport.take_changed().is_none());
        let toggle = cx.debug_bounds("viewport-toggle").unwrap().center();
        cx.simulate_click(toggle, Modifiers::none());
        cx.run_until_parked();
        draw(cx);
        let hidden = viewport.take_changed().unwrap();
        assert_eq!(hidden["sideUi"][1]["visible"], false);
        assert_eq!(hidden["sideUi"][1]["left"], 644.);
        cx.simulate_resize(size(px(320.), px(700.)));
        draw(cx);
        let narrow = viewport.take_changed().unwrap();
        assert_eq!(narrow["sideUi"][1]["left"], -36.);
        assert_eq!(narrow["sideUi"][1]["right"], 304.);
        assert_eq!(narrow["sideUi"][1]["side"], "right");
        assert_eq!(narrow["sideUi"][1]["visible"], false);
        let toggle = cx.debug_bounds("viewport-toggle").unwrap().center();
        cx.simulate_click(toggle, Modifiers::none());
        cx.run_until_parked();
        draw(cx);
        let reopened = viewport.take_changed().unwrap();
        assert_eq!(reopened["sideUi"][1]["left"], -36.);
        assert_eq!(reopened["sideUi"][1]["visible"], true);
        assert_eq!(reopened["sideUi"][1]["side"], "right");
        app.quit();
    }
}
