use super::*;

const TOOL_SIZE: f32 = 36.;
const GAP: f32 = 4.;
const ROW_INSET: f32 = 5.;
const ROW_TOP: f32 = 16.;
const LEADING_SPACE: f32 = 240.;
// Upstream Toolbar.tsx composes these primary slots independently of its tool inventory.
const PRIMARY_TOOLS: &[&str] = &[
    "hand",
    "selection",
    "rectangle",
    "diamond",
    "ellipse",
    "arrow",
    "line",
    "freedraw",
    "text",
    "stickynote",
    "eraser",
];

struct StripLayout {
    left: f32,
    width: f32,
    visible: usize,
    lock: bool,
    more: bool,
}

fn layout(width: f32, trailing: f32, lock_width: f32) -> StripLayout {
    let available = (width - LEADING_SPACE - trailing).max(TOOL_SIZE + ROW_INSET * 2.);
    let lock = available >= ROW_INSET * 2. + lock_width + GAP + TOOL_SIZE + 18.;
    let reserved = ROW_INSET * 2. + TOOL_SIZE + 9. + if lock { lock_width + GAP + 9. } else { 0. };
    let visible = (((available - reserved) / (TOOL_SIZE + GAP)).floor().max(0.) as usize)
        .min(PRIMARY_TOOLS.len());
    let row_width = reserved + visible as f32 * (TOOL_SIZE + GAP);
    StripLayout {
        left: ((width - row_width) / 2.).clamp(
            LEADING_SPACE,
            (width - trailing - row_width).max(LEADING_SPACE),
        ),
        width: row_width,
        visible,
        lock,
        more: true,
    }
}

fn label_width(label: &str, window: &Window) -> f32 {
    let text: gpui::SharedString = label.to_owned().into();
    let run = gpui::TextRun {
        len: text.len(),
        font: gpui::font(text_input::native_font_family(UI_FONT_ID)),
        ..Default::default()
    };
    f32::from(
        window
            .text_system()
            .shape_line(text, px(12.), &[run], None)
            .width,
    )
    .ceil()
        + 24.
}

impl Editor {
    pub(super) fn tool_strip(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> (gpui::Div, gpui::Div) {
        let palette = self.palette();
        let locked = self.interface("toolLocked");
        let lock_label = self
            .locale
            .label(if locked { "Unlock tool" } else { "Lock tool" });
        let lock_width = TOOL_SIZE;
        let trailing = (label_width(&self.locale.label("Assets"), window)
            + label_width(&self.locale.label("Library"), window)
            + 8.
            + 16.)
            .max(150.);
        let viewport = window.viewport_size();
        let layout = layout(f32::from(viewport.width), trailing, lock_width);
        let primary = TOOLS
            .iter()
            .copied()
            .filter(|(tool, _, _)| PRIMARY_TOOLS.contains(tool))
            .collect::<Vec<_>>();
        let hidden = primary[layout.visible..]
            .iter()
            .copied()
            .chain(
                TOOLS
                    .iter()
                    .copied()
                    .filter(|(tool, _, _)| !PRIMARY_TOOLS.contains(tool)),
            )
            .collect::<Vec<_>>();
        let active_extra = hidden.iter().find(|(tool, _, _)| *tool == self.tool());
        let more_label = self.locale.text("toolBar.extraTools", "More tools");
        let more_bounds = Bounds::new(
            point(
                px(layout.left + layout.width - ROW_INSET - TOOL_SIZE),
                px(ROW_TOP + ROW_INSET),
            ),
            size(px(TOOL_SIZE), px(TOOL_SIZE)),
        );
        let mut row = div()
            .id("tool-strip")
            .debug_selector(|| "tool-strip".into())
            .absolute()
            .top(px(ROW_TOP))
            .left(px(layout.left))
            .w(px(layout.width))
            .occlude()
            .flex()
            .items_center()
            .gap(px(GAP))
            .p_1()
            .bg(rgb(palette.panel))
            .border_1()
            .border_color(rgb(palette.border))
            .rounded_lg();
        if layout.lock {
            row = row.child(
                self.button("tool-lock", "", locked)
                    .aria_label(format!("{lock_label} Q"))
                    .debug_selector(|| "tool-lock".into())
                    .w(px(lock_width))
                    .h(px(TOOL_SIZE))
                    .py_0()
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(
                        gpui::svg()
                            .path(if locked {
                                "icons/tool-locked.svg"
                            } else {
                                "icons/tool-unlocked.svg"
                            })
                            .size(px(20.))
                            .text_color(rgb(palette.ink)),
                    )
                    .on_click(cx.listener(|editor, _, _, _| {
                        editor.client.send(
                            "set_tool_lock",
                            json!({"locked":!editor.interface("toolLocked")}),
                        )
                    })),
            );
            row = row.child(
                div()
                    .w(px(1.))
                    .h(px(24.))
                    .mx(px(2.))
                    .flex_shrink_0()
                    .bg(rgb(palette.border)),
            );
        }
        for &(tool, name, shortcut) in &primary[..layout.visible] {
            row = row.child(
                self.tool_button(tool, name, shortcut)
                    .flex_shrink_0()
                    .on_click(cx.listener(move |editor, event, window, cx| {
                        let tool = if tool == "selection"
                            && editor.tool() == "selection"
                            && !matches!(event, gpui::ClickEvent::Keyboard(_))
                        {
                            "lasso"
                        } else {
                            tool
                        };
                        editor.tool_select(tool, window, cx)
                    }))
                    .on_key_down(
                        cx.listener(move |editor, event: &KeyDownEvent, window, cx| {
                            if matches!(event.keystroke.key.as_str(), "enter" | "space") {
                                editor.tool_select(tool, window, cx);
                                cx.stop_propagation();
                            }
                        }),
                    ),
            );
        }
        if layout.more {
            row = row.child(
                div()
                    .w(px(1.))
                    .h(px(24.))
                    .mx(px(2.))
                    .flex_shrink_0()
                    .bg(rgb(palette.border)),
            );
            let icon = if let Some((tool, _, _)) = active_extra {
                gpui::svg()
                    .path(format!("icons/{tool}.svg"))
                    .size(px(20.))
                    .text_color(rgb(palette.ink))
                    .into_any_element()
            } else {
                gpui::svg()
                    .path("icons/chrome-more.svg")
                    .size(px(20.))
                    .text_color(rgb(palette.ink))
                    .into_any_element()
            };
            let accessible = active_extra.map_or_else(
                || more_label.clone(),
                |(tool, name, _)| format!("{more_label}: {}", self.locale.tool(tool, name)).into(),
            );
            row = row.child(
                self.button("more-tools", "", self.more_tools || active_extra.is_some())
                    .debug_selector(|| "more-tools".into())
                    .aria_label(accessible)
                    .tooltip(tooltip::builder(more_label.clone()))
                    .aria_selected(active_extra.is_some())
                    .size(px(TOOL_SIZE))
                    .p_0()
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(icon)
                    .when(active_extra.is_some(), |button| {
                        button.child(div().text_size(px(8.)).child("▾"))
                    })
                    .on_click(cx.listener(|editor, _, window, cx| {
                        editor.more_tools = !editor.more_tools;
                        editor.focus.focus(window, cx);
                        cx.notify();
                    }))
                    .on_key_down(cx.listener(|editor, event: &KeyDownEvent, window, cx| {
                        if matches!(event.keystroke.key.as_str(), "enter" | "space") {
                            editor.more_tools = !editor.more_tools;
                            editor.focus.focus(window, cx);
                            cx.notify();
                            cx.stop_propagation();
                        }
                    })),
            );
        }
        let mut overflow = div().absolute().inset_0();
        if self.more_tools && layout.more {
            let width = 284_f32.min(f32::from(viewport.width) - 16.).max(TOOL_SIZE);
            let left = (layout.left + layout.width - width)
                .clamp(8., (f32::from(viewport.width) - width - 8.).max(8.));
            let mut menu = div()
                .id("more-tools-menu")
                .debug_selector(|| "more-tools-menu".into())
                .role(gpui::Role::Menu)
                .absolute()
                .left(px(left))
                .top(px(ROW_TOP + TOOL_SIZE + ROW_INSET * 2. + GAP))
                .w(px(width))
                .max_h(px((f32::from(viewport.height) - 70.).max(TOOL_SIZE)))
                .occlude()
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .p_1()
                .bg(rgb(palette.panel))
                .border_1()
                .border_color(rgb(palette.border))
                .rounded_lg()
                .on_mouse_down_out(cx.listener(
                    move |editor, event: &MouseDownEvent, window, cx| {
                        // Outside-press capture precedes the More button's toggle click.
                        if !more_bounds.contains(&event.position) {
                            editor.more_tools = false;
                            editor.focus.focus(window, cx);
                            cx.notify();
                        }
                    },
                ));
            if !layout.lock {
                menu = menu.child(
                    self.button("more-tool-lock", lock_label, locked)
                        .block_mouse_except_scroll()
                        .flex_shrink_0()
                        .on_click(cx.listener(|editor, _, window, cx| {
                            editor.client.send(
                                "set_tool_lock",
                                json!({"locked":!editor.interface("toolLocked")}),
                            );
                            editor.more_tools = false;
                            editor.focus.focus(window, cx);
                            cx.notify();
                        })),
                );
            }
            for &(tool, name, shortcut) in &hidden {
                menu = menu.child(
                    self.button(format!("more-tool-{tool}"), "", self.tool() == tool)
                        .block_mouse_except_scroll()
                        .debug_selector(move || format!("more-tool-{tool}"))
                        .role(gpui::Role::MenuItem)
                        .aria_label(self.locale.tool(tool, name))
                        .aria_selected(self.tool() == tool)
                        .h(px(TOOL_SIZE))
                        .w_full()
                        .py_0()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            gpui::svg()
                                .path(format!("icons/{tool}.svg"))
                                .size(px(20.))
                                .flex_shrink_0()
                                .text_color(rgb(palette.ink)),
                        )
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .text_ellipsis()
                                .child(self.locale.tool(tool, name)),
                        )
                        .child(
                            div()
                                .text_size(px(11.))
                                .text_color(rgb(palette.muted))
                                .child(shortcut),
                        )
                        .on_click(cx.listener(move |editor, _, window, cx| {
                            editor.more_tools = false;
                            editor.tool_select(tool, window, cx);
                        }))
                        .on_key_down(cx.listener(
                            move |editor, event: &KeyDownEvent, window, cx| {
                                if matches!(event.keystroke.key.as_str(), "enter" | "space") {
                                    editor.more_tools = false;
                                    editor.tool_select(tool, window, cx);
                                    cx.stop_propagation();
                                }
                            },
                        )),
                );
            }
            overflow = overflow.child(menu);
        }
        (div().absolute().inset_0().child(row), overflow)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiled_strip_preserves_fixed_targets_and_all_manifest_tools() {
        for width in [480., 640., 768., 956., 1280., 1440.] {
            let strip = layout(width, 150., 90.);
            assert!(strip.left >= LEADING_SPACE);
            assert!(strip.left + strip.width <= width - 150. + 0.01);
            assert!(strip.visible <= PRIMARY_TOOLS.len());
            assert!(strip.more);
        }
        let tiled = layout(956., 150., 90.);
        assert!(tiled.visible >= 9 && tiled.visible <= PRIMARY_TOOLS.len());
        assert!(tiled.more);
        assert_eq!(layout(1440., 150., 36.).visible, PRIMARY_TOOLS.len());
        assert!(!layout(480., 150., 90.).lock);
    }

    #[test]
    fn longer_translated_controls_reduce_visible_tools_without_overflow() {
        let strip = layout(956., 230., 160.);
        assert!(strip.left + strip.width <= 726.);
        assert!(strip.visible < layout(956., 150., 90.).visible);
        assert!(strip.more);
    }
}
