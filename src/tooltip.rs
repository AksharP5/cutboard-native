use gpui::{
    AnyView, App, Context, FontWeight, Role, SharedString, Window, div, prelude::*, px, rgb,
};

struct Tooltip(SharedString);

impl Render for Tooltip {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let text = self.0.clone();
        let family = crate::text_input::native_font_family(crate::UI_FONT_ID);
        let zero: SharedString = "0".into();
        let run = gpui::TextRun {
            len: zero.len(),
            font: gpui::Font {
                weight: FontWeight::MEDIUM,
                ..gpui::font(family.clone())
            },
            ..Default::default()
        };
        let ch = window
            .text_system()
            .shape_line(zero, px(13.), &[run], None)
            .width;
        div()
            .id("native-tooltip")
            .debug_selector(|| "native-tooltip".to_owned())
            .role(Role::Tooltip)
            .aria_label(self.0.clone())
            .font_family(family)
            .font_weight(FontWeight::MEDIUM)
            .text_center()
            .text_size(px(13.))
            .line_height(px(19.5))
            .text_color(rgb(0xffffff))
            .bg(rgb(0x000000))
            .p_2()
            .rounded(px(6.))
            .min_w(ch * 10.)
            .max_w(ch * 15.)
            .child(
                div()
                    .debug_selector(move || format!("native-tooltip:{text}"))
                    .child(self.0.clone()),
            )
    }
}

pub(super) fn builder(text: impl Into<SharedString>) -> impl Fn(&mut Window, &mut App) -> AnyView {
    let text = text.into();
    move |_, cx| cx.new(|_| Tooltip(text.clone())).into()
}
