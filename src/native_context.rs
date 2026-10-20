use super::*;

pub struct ContextMenu {
    pub position: Point<Pixels>,
    pub items: Vec<Value>,
}

impl Editor {
    pub fn context_panel(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let menu = self.context_menu.as_ref().expect("Context menu is open");
        let p = self.palette();
        let bounds = self.bounds.get();
        let height = px((menu.items.len() as f32 * 32.)
            .min(f32::from(bounds.size.height) - 16.)
            .max(32.));
        div()
            .id("context-menu")
            .occlude()
            .absolute()
            .left(
                menu.position
                    .x
                    .min((bounds.size.width - px(292.)).max(px(8.))),
            )
            .top(
                menu.position
                    .y
                    .min((bounds.size.height - height).max(px(8.))),
            )
            .w(px(284.))
            .max_h(height)
            .overflow_y_scroll()
            .p_1()
            .bg(rgb(p.panel))
            .border_1()
            .border_color(rgb(p.border))
            .rounded_lg()
            .flex()
            .flex_col()
            .children(menu.items.iter().enumerate().map(|(index, item)| {
                if item == "separator" {
                    return div().h(px(1.)).my_1().bg(rgb(p.border)).into_any_element();
                }
                let name = item["name"].as_str().unwrap_or("").to_owned();
                let label = item["label"].as_str().unwrap_or(&name).to_owned();
                let shortcut = item["shortcut"].as_str().unwrap_or("").to_owned();
                self.button(format!("context-{index}"), &label, item["checked"] == true)
                    .block_mouse_except_scroll()
                    .debug_selector(move || format!("context-{name}"))
                    .w_full()
                    .flex()
                    .justify_between()
                    .child(
                        div()
                            .text_size(px(11.))
                            .text_color(rgb(p.muted))
                            .child(shortcut),
                    )
                    .on_click({
                        let name = item["name"].as_str().unwrap_or("").to_owned();
                        cx.listener(move |editor, _, window, cx| {
                            editor.context_menu = None;
                            editor.context_request = editor.context_request.wrapping_add(1);
                            editor.focus.focus(window, cx);
                            editor.invoke_action(&name, window, cx);
                            cx.notify();
                        })
                    })
                    .into_any_element()
            }))
    }
}
