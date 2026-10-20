use std::{cell::Cell, rc::Rc};

use gpui::{
    App, Bounds, Context, Entity, EntityInputHandler, EventEmitter, FocusHandle, Focusable,
    KeyDownEvent, MouseButton, Pixels, Point, Render, Window, canvas, div, linear_color_stop,
    linear_gradient, prelude::*, px, rgb, rgba,
};

use crate::text_input::TextInput;

#[derive(Clone, serde::Deserialize)]
pub struct ColorPalette {
    pub groups: Vec<ColorGroup>,
}

#[derive(Clone, serde::Deserialize)]
pub struct ColorGroup {
    pub name: String,
    pub colors: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ColorPickerEvent {
    ColorChanged(String),
    EyedropperRequested,
    Submit,
}

#[derive(Clone, Copy, Debug)]
struct Color {
    hue: f32,
    saturation: f32,
    value: f32,
    alpha: f32,
}

impl Color {
    fn parse(text: &str) -> anyhow::Result<Self> {
        let text = text.trim();
        let text = if text.eq_ignore_ascii_case("transparent") {
            "00000000"
        } else {
            text.strip_prefix('#').unwrap_or(text)
        };
        anyhow::ensure!(
            matches!(text.len(), 3 | 4 | 6 | 8) && text.bytes().all(|c| c.is_ascii_hexdigit()),
            "Enter a 3, 4, 6 or 8 digit hex color"
        );
        let text = if text.len() <= 4 {
            text.chars().flat_map(|c| [c, c]).collect::<String>()
        } else {
            text.to_owned()
        };
        let channel =
            |offset| u8::from_str_radix(&text[offset..offset + 2], 16).unwrap() as f32 / 255.;
        let (red, green, blue) = (channel(0), channel(2), channel(4));
        let value = red.max(green).max(blue);
        let delta = value - red.min(green).min(blue);
        let hue = if delta == 0. {
            0.
        } else if value == red {
            ((green - blue) / delta).rem_euclid(6.) / 6.
        } else if value == green {
            ((blue - red) / delta + 2.) / 6.
        } else {
            ((red - green) / delta + 4.) / 6.
        };
        Ok(Self {
            hue,
            saturation: if value == 0. { 0. } else { delta / value },
            value,
            alpha: if text.len() == 8 { channel(6) } else { 1. },
        })
    }

    fn rgba(self) -> u32 {
        let hue = self.hue.rem_euclid(1.) * 6.;
        let chroma = self.value * self.saturation;
        let x = chroma * (1. - (hue % 2. - 1.).abs());
        let (red, green, blue) = match hue as u8 {
            0 => (chroma, x, 0.),
            1 => (x, chroma, 0.),
            2 => (0., chroma, x),
            3 => (0., x, chroma),
            4 => (x, 0., chroma),
            _ => (chroma, 0., x),
        };
        let minimum = self.value - chroma;
        let byte = |value: f32| (value.clamp(0., 1.) * 255.).round() as u32;
        (byte(red + minimum) << 24)
            | (byte(green + minimum) << 16)
            | (byte(blue + minimum) << 8)
            | byte(self.alpha)
    }

    fn hex(self) -> String {
        let color = self.rgba();
        if color & 255 == 255 {
            format!("#{:06x}", color >> 8)
        } else {
            format!("#{color:08x}")
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Control {
    Plane,
    Hue,
    Alpha,
}

pub struct ColorPicker {
    color: Color,
    palette: ColorPalette,
    hex: Entity<TextInput>,
    dark: bool,
    dragging: Option<Control>,
    bounds: [Rc<Cell<Bounds<Pixels>>>; 3],
    focus: [FocusHandle; 3],
    error: bool,
    edited: bool,
    eyedropper_enabled: bool,
}

impl EventEmitter<ColorPickerEvent> for ColorPicker {}

impl ColorPicker {
    /// The service normalizes existing CSS colors to hex through get_color_palette.
    pub fn create(
        initial: &str,
        palette: ColorPalette,
        dark: bool,
        cx: &mut App,
    ) -> anyhow::Result<Entity<Self>> {
        let color = Color::parse(initial)?;
        Ok(cx.new(|cx| Self::new(color, palette, dark, cx)))
    }

    pub fn create_browser(initial: &str, dark: bool, cx: &mut App) -> anyhow::Result<Entity<Self>> {
        let picker = Self::create(initial, ColorPalette { groups: Vec::new() }, dark, cx)?;
        picker.update(cx, |picker, _| picker.eyedropper_enabled = false);
        Ok(picker)
    }

    fn new(color: Color, palette: ColorPalette, dark: bool, cx: &mut Context<Self>) -> Self {
        let hex = cx.new(|cx| {
            let mut input = TextInput::new(&color.hex(), cx);
            input.single_line = true;
            input.accessibility_label = "Hex color".into();
            input
        });
        cx.observe(&hex, |picker, input, cx| {
            picker.edited |= input.read(cx).content.as_ref() != picker.color.hex();
            let parsed = Color::parse(&input.read(cx).content);
            picker.error = parsed.is_err();
            if let Ok(color) = parsed
                && color.hex() != picker.color.hex()
            {
                picker.color = color;
                cx.emit(ColorPickerEvent::ColorChanged(color.hex()));
            }
            cx.notify();
        })
        .detach();
        cx.subscribe(
            &hex,
            |picker, _, _: &crate::text_input::TextInputEvent, cx| {
                if !picker.error {
                    cx.emit(ColorPickerEvent::Submit);
                }
            },
        )
        .detach();
        Self {
            color,
            palette,
            hex,
            dark,
            dragging: None,
            bounds: std::array::from_fn(|_| Rc::new(Cell::new(Bounds::default()))),
            focus: std::array::from_fn(|_| cx.focus_handle()),
            error: false,
            edited: false,
            eyedropper_enabled: true,
        }
    }

    /// Apply a sampled canonical color without emitting another document mutation.
    pub fn set_color(
        &mut self,
        value: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> anyhow::Result<()> {
        self.color = Color::parse(value)?;
        self.edited = false;
        self.sync_input(window, cx);
        Ok(())
    }

    pub fn color(&self) -> String {
        self.color.hex()
    }

    /// None preserves an untouched browser request's native floating-point color.
    pub fn edited_color(&self, cx: &App) -> anyhow::Result<Option<String>> {
        let content = self.hex.read(cx).content.as_ref();
        let color = Color::parse(content)?;
        Ok((self.edited || content != self.color.hex()).then(|| color.hex()))
    }

    pub fn control_focus_handles(&self, cx: &App) -> [FocusHandle; 4] {
        [
            self.focus[0].clone(),
            self.focus[1].clone(),
            self.focus[2].clone(),
            self.hex.focus_handle(cx),
        ]
    }

    fn sync_input(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let value = self.color.hex();
        self.hex.update(cx, |input, cx| {
            let length = input.content.encode_utf16().count();
            input.replace_text_in_range(Some(0..length), &value, window, cx);
        });
        self.error = false;
        cx.notify();
    }

    fn changed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.edited = true;
        self.sync_input(window, cx);
        cx.emit(ColorPickerEvent::ColorChanged(self.color.hex()));
    }

    fn pointer(
        &mut self,
        control: Control,
        position: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let bounds = self.bounds[control as usize].get();
        if bounds.size.width <= px(0.) || bounds.size.height <= px(0.) {
            return;
        }
        let x =
            (f32::from(position.x - bounds.left()) / f32::from(bounds.size.width)).clamp(0., 1.);
        let y =
            (f32::from(position.y - bounds.top()) / f32::from(bounds.size.height)).clamp(0., 1.);
        match control {
            Control::Plane => {
                self.color.saturation = x;
                self.color.value = 1. - y;
            }
            Control::Hue => self.color.hue = x,
            Control::Alpha => self.color.alpha = x,
        }
        self.changed(window, cx);
    }

    fn key(
        &mut self,
        control: Control,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let key = event.keystroke.key.as_str();
        let delta = match key {
            "left" | "down" => -1.,
            "right" | "up" => 1.,
            _ => return,
        } * if event.keystroke.modifiers.shift {
            10.
        } else {
            1.
        };
        match control {
            Control::Plane if matches!(key, "up" | "down") => {
                self.color.value = (self.color.value + delta / 100.).clamp(0., 1.)
            }
            Control::Plane => {
                self.color.saturation = (self.color.saturation + delta / 100.).clamp(0., 1.)
            }
            Control::Hue => self.color.hue = (self.color.hue + delta / 360.).rem_euclid(1.),
            Control::Alpha => self.color.alpha = (self.color.alpha + delta / 100.).clamp(0., 1.),
        }
        cx.stop_propagation();
        self.changed(window, cx);
    }
}

impl Focusable for ColorPicker {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.hex.focus_handle(cx)
    }
}

impl Render for ColorPicker {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let ink = if self.dark { 0xe8e8eb } else { 0x1e1e1e };
        let border = if self.dark { 0x5b5b66 } else { 0xb8b8c0 };
        let hue = Color {
            saturation: 1.,
            value: 1.,
            alpha: 1.,
            ..self.color
        }
        .rgba();
        let marker = |left: f32, top: f32| {
            div()
                .absolute()
                .left(px(left))
                .top(px(top))
                .size(px(8.))
                .rounded_full()
                .border_2()
                .border_color(rgb(0xffffff))
                .bg(rgb(0x1e1e1e))
        };
        let mut picker = div()
            .id("color-picker")
            // The enclosing modal fences the canvas; its scroller needs wheel events.
            .block_mouse_except_scroll()
            .debug_selector(|| "color-picker".into())
            .w(px(276.))
            .flex()
            .flex_col()
            .gap_2()
            .text_color(rgb(ink));
        for (control, label, height) in [
            (Control::Plane, "Saturation and brightness", 136.),
            (Control::Hue, "Hue", 18.),
            (Control::Alpha, "Opacity", 18.),
        ] {
            let index = control as usize;
            let bounds = self.bounds[index].clone();
            let colors = match control {
                Control::Plane => div()
                    .size_full()
                    .bg(rgba(hue))
                    .child(div().absolute().size_full().bg(linear_gradient(
                        90.,
                        linear_color_stop(rgba(0xffffffff), 0.),
                        linear_color_stop(rgba(0xffffff00), 1.),
                    )))
                    .child(div().absolute().size_full().bg(linear_gradient(
                        180.,
                        linear_color_stop(rgba(0x00000000), 0.),
                        linear_color_stop(rgba(0x000000ff), 1.),
                    )))
                    .child(marker(
                        self.color.saturation * 276. - 4.,
                        (1. - self.color.value) * height - 4.,
                    )),
                Control::Hue => {
                    let mut row = div().size_full().flex();
                    for segment in 0..6 {
                        let stop = |hue| {
                            rgba(
                                Color {
                                    hue,
                                    saturation: 1.,
                                    value: 1.,
                                    alpha: 1.,
                                }
                                .rgba(),
                            )
                        };
                        row = row.child(div().h_full().flex_1().bg(linear_gradient(
                            90.,
                            linear_color_stop(stop(segment as f32 / 6.), 0.),
                            linear_color_stop(stop((segment + 1) as f32 / 6.), 1.),
                        )));
                    }
                    row.child(marker(self.color.hue * 276. - 4., 5.))
                }
                Control::Alpha => div()
                    .size_full()
                    .bg(rgb(if self.dark { 0x666666 } else { 0xdddddd }))
                    .child(div().absolute().size_full().bg(linear_gradient(
                        90.,
                        linear_color_stop(rgba(self.color.rgba() & 0xffffff00), 0.),
                        linear_color_stop(rgba(self.color.rgba() | 255), 1.),
                    )))
                    .child(marker(self.color.alpha * 276. - 4., 5.)),
            };
            picker = picker.child(
                div().child(label).child(
                    div()
                        .id(format!("color-control-{index}"))
                        .debug_selector(move || format!("color-control-{index}"))
                        .role(gpui::Role::Slider)
                        .aria_label(label)
                        .tab_stop(true)
                        .track_focus(&self.focus[index])
                        .relative()
                        .w_full()
                        .h(px(height))
                        .cursor_crosshair()
                        .child(colors)
                        .child(
                            canvas(move |layout, _, _| bounds.set(layout), |_, _, _, _| {})
                                .absolute()
                                .size_full(),
                        )
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |picker, event: &gpui::MouseDownEvent, window, cx| {
                                picker.focus[index].focus(window, cx);
                                picker.dragging = Some(control);
                                picker.pointer(control, event.position, window, cx);
                                cx.stop_propagation();
                            }),
                        )
                        .on_key_down(cx.listener(move |picker, event, window, cx| {
                            picker.key(control, event, window, cx)
                        })),
                ),
            );
        }
        let mut swatches = div().flex().flex_wrap().gap(px(3.));
        for (index, (name, color)) in self
            .palette
            .groups
            .iter()
            .flat_map(|group| group.colors.iter().map(move |color| (&group.name, color)))
            .enumerate()
        {
            let Ok(parsed) = Color::parse(color) else {
                continue;
            };
            let selected = parsed.hex() == self.color.hex();
            let color = color.clone();
            let key_color = color.clone();
            swatches = swatches.child(
                div()
                    .id(format!("color-swatch-{index}"))
                    .debug_selector(move || format!("color-swatch-{index}"))
                    .role(gpui::Role::Button)
                    .aria_label(format!("{name} {color}"))
                    .focusable()
                    .tab_stop(true)
                    .size(px(20.))
                    .border_2()
                    .border_color(rgb(if selected { ink } else { border }))
                    .bg(rgba(parsed.rgba()))
                    .cursor_pointer()
                    .on_click(cx.listener(move |picker, _, window, cx| {
                        picker.color = Color::parse(&color).unwrap();
                        picker.changed(window, cx);
                    }))
                    .on_key_down(
                        cx.listener(move |picker, event: &KeyDownEvent, window, cx| {
                            if matches!(event.keystroke.key.as_str(), "enter" | "space") {
                                picker.color = Color::parse(&key_color).unwrap();
                                picker.changed(window, cx);
                                cx.stop_propagation();
                            }
                        }),
                    ),
            );
        }
        picker
            .child(swatches)
            .child(
                div().child("Hex color").child(
                    div()
                        .border_1()
                        .border_color(rgb(if self.error { 0xe03131 } else { border }))
                        .p_1()
                        .child(self.hex.clone()),
                ),
            )
            .when(self.error, |d| {
                d.child(div().text_color(rgb(0xe03131)).child("Enter a hex color"))
            })
            .when(self.eyedropper_enabled, |picker| {
                picker.child(
                    div()
                        .id("color-eyedropper")
                        .debug_selector(|| "color-eyedropper".into())
                        .role(gpui::Role::Button)
                        .aria_label("Pick color from canvas")
                        .focusable()
                        .tab_stop(true)
                        .cursor_pointer()
                        .py_1()
                        .child("Pick from canvas")
                        .on_click(
                            cx.listener(|_, _, _, cx| {
                                cx.emit(ColorPickerEvent::EyedropperRequested)
                            }),
                        )
                        .on_key_down(cx.listener(|_, event: &KeyDownEvent, _, cx| {
                            if matches!(event.keystroke.key.as_str(), "enter" | "space") {
                                cx.emit(ColorPickerEvent::EyedropperRequested);
                                cx.stop_propagation();
                            }
                        })),
                )
            })
            .on_mouse_move(
                cx.listener(|picker, event: &gpui::MouseMoveEvent, window, cx| {
                    if let Some(control) = picker.dragging {
                        if event.pressed_button == Some(MouseButton::Left) {
                            picker.pointer(control, event.position, window, cx);
                        } else {
                            picker.dragging = None;
                        }
                    }
                }),
            )
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|picker, _, _, _| picker.dragging = None),
            )
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|picker, _, _, _| picker.dragging = None),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{AppContext, Modifiers, TestAppContext, TestDispatcher, point, size};
    use std::cell::RefCell;

    #[test]
    fn hex_and_hsv_roundtrip_preserve_rgba_and_reject_incomplete_input() {
        for color in [
            "#000000",
            "#ffffff",
            "#ff0000",
            "#00ff00",
            "#0000ff",
            "#a2b8fc81",
            "#000001",
            "#01000000",
        ] {
            assert_eq!(Color::parse(color).unwrap().hex(), color);
        }
        assert_eq!(Color::parse("#f038").unwrap().hex(), "#ff003388");
        assert_eq!(Color::parse("transparent").unwrap().hex(), "#00000000");
        for invalid in ["", "#12", "#12345", "#1234567", "#xyz", "#ééé"] {
            assert!(Color::parse(invalid).is_err());
        }
    }

    #[test]
    fn native_picker_pointer_keyboard_hex_and_eyedropper_emit_valid_events() {
        let platform = gpui_platform::current_platform(true);
        let mut app = TestAppContext::build_with_text_system(
            TestDispatcher::new(5),
            Some("color_picker"),
            platform.text_system(),
        );
        app.update(crate::text_input::bind_keys);
        let (picker, cx) = app.add_window_view(|_, cx| {
            ColorPicker::new(
                Color::parse("#ff0000").unwrap(),
                ColorPalette {
                    groups: vec![ColorGroup {
                        name: "test".into(),
                        colors: vec!["#00ff0080".into()],
                    }],
                },
                false,
                cx,
            )
        });
        let events = Rc::new(RefCell::new(Vec::new()));
        let collected = events.clone();
        cx.update(|_, cx| {
            cx.subscribe(&picker, move |_, event: &ColorPickerEvent, _| {
                collected.borrow_mut().push(event.clone())
            })
            .detach();
        });
        cx.simulate_resize(size(px(320.), px(700.)));
        let draw = |cx: &mut gpui::VisualTestContext| {
            cx.update(|window, cx| {
                window.refresh();
                window.draw(cx).clear(cx);
            })
        };
        draw(cx);
        assert_eq!(
            cx.read_entity(&picker, |picker, cx| picker.edited_color(cx).unwrap()),
            None
        );
        let swatch = cx.debug_bounds("color-swatch-0").unwrap();
        cx.simulate_click(swatch.center(), Modifiers::none());
        cx.run_until_parked();
        assert_eq!(
            events.borrow().last(),
            Some(&ColorPickerEvent::ColorChanged("#00ff0080".into()))
        );
        draw(cx);
        let alpha = cx.debug_bounds("color-control-2").unwrap();
        cx.simulate_click(point(alpha.left(), alpha.center().y), Modifiers::none());
        cx.simulate_keystrokes("right");
        cx.run_until_parked();
        assert_eq!(
            cx.read_entity(&picker, |picker, _| picker.color()),
            "#00ff0003"
        );
        cx.update(|window, cx| picker.focus_handle(cx).focus(window, cx));
        cx.simulate_keystrokes("ctrl-a");
        cx.simulate_input("#12345678");
        cx.run_until_parked();
        assert_eq!(
            cx.read_entity(&picker, |picker, _| picker.color()),
            "#12345678"
        );
        cx.simulate_keystrokes("enter");
        cx.run_until_parked();
        assert_eq!(events.borrow().last(), Some(&ColorPickerEvent::Submit));
        draw(cx);
        let dropper = cx.debug_bounds("color-eyedropper").unwrap();
        cx.simulate_click(dropper.center(), Modifiers::none());
        cx.run_until_parked();
        assert_eq!(
            events.borrow().last(),
            Some(&ColorPickerEvent::EyedropperRequested)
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
        cx.update(|window, cx| picker.focus_handle(cx).focus(window, cx));
        cx.simulate_keystrokes("ctrl-a");
        cx.simulate_input("#12");
        cx.run_until_parked();
        assert!(cx.read_entity(&picker, |picker, cx| picker.edited_color(cx).is_err()));
        cx.simulate_keystrokes("ctrl-a");
        cx.simulate_input("#12345678");
        cx.run_until_parked();
        assert_eq!(
            cx.read_entity(&picker, |picker, cx| picker.edited_color(cx).unwrap()),
            Some("#12345678".into())
        );
        app.quit();
    }
}
