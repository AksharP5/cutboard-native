use super::*;
use std::{collections::HashMap, sync::Arc};

#[derive(Default)]
pub struct ChartPanel {
    dialog_id: String,
    theme: String,
    color_seed: f64,
    choices: Vec<(String, String)>,
    previews: HashMap<String, Arc<gpui::Image>>,
}

impl ChartPanel {
    pub fn sync(&mut self, dialog: &Value, theme: &str, client: &ipc::Client) {
        let Some(id) = dialog["id"].as_str() else {
            *self = Self::default();
            return;
        };
        if self.dialog_id == id && self.theme == theme {
            return;
        }
        if self.dialog_id != id {
            self.color_seed = dialog["colorSeed"].as_f64().unwrap_or(0.);
        }
        self.dialog_id = id.to_owned();
        self.theme = theme.to_owned();
        self.choices = dialog["chartTypes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|choice| {
                Some((
                    choice["type"].as_str()?.to_owned(),
                    choice["label"].as_str()?.to_owned(),
                ))
            })
            .collect();
        self.choices.push(("plaintext".into(), "Plain text".into()));
        self.request_previews(client);
    }

    fn request_previews(&mut self, client: &ipc::Client) {
        self.previews.clear();
        for (kind, _) in &self.choices {
            client.send(
                "chart_preview",
                json!({"dialogId":self.dialog_id,"type":kind,"colorSeed":self.color_seed}),
            );
        }
    }

    pub fn reshuffle(&mut self, client: &ipc::Client) {
        self.color_seed += 1.;
        self.request_previews(client);
    }

    pub fn result(&mut self, value: &Value) {
        if value["dialogId"] != self.dialog_id
            || value["colorSeed"].as_f64() != Some(self.color_seed)
            || value["theme"] != self.theme
        {
            return;
        }
        if let (Some(kind), Some(svg)) = (value["type"].as_str(), value["svg"].as_str()) {
            self.previews.insert(
                kind.to_owned(),
                Arc::new(gpui::Image::from_bytes(
                    gpui::ImageFormat::Svg,
                    svg.as_bytes().to_vec(),
                )),
            );
        }
    }
}

pub fn render(editor: &Editor, cx: &mut Context<Editor>) -> gpui::Div {
    let p = editor.palette();
    let id = editor.charts.dialog_id.clone();
    let close_id = id.clone();
    let color_seed = editor.charts.color_seed;
    let width = (f32::from(editor.bounds.get().size.width) - 32.).max(1.);
    let height = (f32::from(editor.bounds.get().size.height) - 32.).max(1.);
    div()
        .absolute()
        .inset_0()
        .occlude()
        .flex()
        .items_center()
        .justify_center()
        .bg(gpui::rgba(0x00000055))
        .child(
            div()
                .id("chart-dialog")
                .debug_selector(|| "chart-dialog".into())
                .occlude()
                .w(px(760.))
                .max_w(px(width))
                .max_h(px(height))
                .overflow_y_scroll()
                .p_4()
                .flex()
                .flex_col()
                .gap_3()
                .bg(rgb(p.panel))
                .text_color(rgb(p.ink))
                .border_1()
                .border_color(rgb(p.border))
                .rounded_lg()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(editor.locale.text("labels.pasteCharts", "Paste charts"))
                        .child(
                            div()
                                .flex()
                                .gap_2()
                                .child(
                                    editor
                                        .button("chart-shuffle", "Reshuffle colors", false)
                                        .block_mouse_except_scroll()
                                        .debug_selector(|| "chart-shuffle".into())
                                        .on_click(cx.listener(|e, _, _, cx| {
                                            e.charts.reshuffle(&e.client);
                                            cx.notify();
                                        })),
                                )
                                .child(
                                    editor
                                        .button("chart-close", "Close", false)
                                        .block_mouse_except_scroll()
                                        .debug_selector(|| "chart-close".into())
                                        .on_click(cx.listener(move |e, _, _, _| {
                                            e.client
                                                .send("chart_close", json!({"dialogId":close_id}))
                                        })),
                                ),
                        ),
                )
                .child(div().flex().flex_wrap().gap_3().children(
                    editor.charts.choices.iter().map(|(kind, label)| {
                        let id = id.clone();
                        let kind = kind.clone();
                        let label = editor
                            .locale
                            .text(&format!("labels.chartType_{kind}"), label);
                        let preview = editor.charts.previews.get(&kind).cloned();
                        let available = preview.is_some();
                        editor
                            .button(format!("chart-{kind}"), "", false)
                            .block_mouse_except_scroll()
                            .debug_selector({
                                let kind = kind.clone();
                                move || format!("chart-{kind}")
                            })
                            .aria_label(label.clone())
                            .when(!available, |d| d.opacity(0.5))
                            .w(px(340.))
                            .max_w(px((width - 34.).max(1.)))
                            .h(px(270.))
                            .p_2()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .child(
                                div()
                                    .relative()
                                    .w_full()
                                    .h(px(220.))
                                    .flex_shrink_0()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .overflow_hidden()
                                    .when_some(preview, |d, image| {
                                        d.child(
                                            gpui::img(image)
                                                .debug_selector({
                                                    let kind = kind.clone();
                                                    move || format!("chart-preview-{kind}")
                                                })
                                                .w_full()
                                                .h(px(220.))
                                                // GPUI's intrinsic SVG aspect ratio can enlarge a
                                                // fixed height unless the layout also caps it.
                                                .max_h(px(220.))
                                                .min_h_0()
                                                .object_fit(gpui::ObjectFit::Contain),
                                        )
                                    }),
                            )
                            .child(label)
                            .on_click(cx.listener(move |e, _, window, cx| {
                                if available {
                                    e.client.send(
                                        "chart_insert",
                                        json!({"dialogId":id,"type":kind,"colorSeed":color_seed}),
                                    );
                                    e.focus.focus(window, cx);
                                }
                            }))
                    }),
                )),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_correlation_retains_fractional_seed_through_json() {
        let color_seed = 1.8650087719051294;
        let mut panel = ChartPanel {
            dialog_id: "chart".into(),
            theme: "light".into(),
            color_seed,
            ..Default::default()
        };
        let encoded = serde_json::to_string(&json!({
            "dialogId": "chart", "theme": "light", "colorSeed": color_seed,
            "type": "bar", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"/>"
        }))
        .unwrap();
        let response: Value = serde_json::from_str(&encoded).unwrap();
        panel.result(&response);
        assert!(panel.previews.contains_key("bar"));
    }
}
