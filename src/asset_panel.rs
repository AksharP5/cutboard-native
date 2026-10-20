use super::*;
use std::sync::Arc;

pub fn preview(image: Arc<gpui::Image>, height: f32) -> gpui::Div {
    div()
        .relative()
        .w_full()
        .h(px(height))
        .child(
            canvas(
                |_, _, _| (),
                |bounds, _, window, _| {
                    let mut y = bounds.top();
                    let mut row = 0;
                    while y < bounds.bottom() {
                        let mut x = bounds.left();
                        let mut column = 0;
                        while x < bounds.right() {
                            let cell = Bounds::new(
                                point(x, y),
                                size(
                                    px(12.).min(bounds.right() - x),
                                    px(12.).min(bounds.bottom() - y),
                                ),
                            );
                            window.paint_quad(fill(
                                cell,
                                rgb(if (row + column) % 2 == 0 {
                                    0xffffff
                                } else {
                                    0xc8c8c8
                                }),
                            ));
                            x += px(12.);
                            column += 1;
                        }
                        y += px(12.);
                        row += 1;
                    }
                },
            )
            .size_full(),
        )
        .child(
            div()
                .absolute()
                .inset_0()
                .p_2()
                .flex()
                .items_center()
                .justify_center()
                .child(
                    gpui::img(image)
                        .w_full()
                        .h(px((height - 16.).max(1.)))
                        .max_h(px((height - 16.).max(1.)))
                        .min_h_0()
                        .object_fit(gpui::ObjectFit::Contain),
                ),
        )
}

pub struct AssetPanel {
    pub open: bool,
    pub input: Option<gpui::Entity<TextInput>>,
    pub context_input: Option<gpui::Entity<TextInput>>,
    pub kind: &'static str,
    research: bool,
    pub candidates: Vec<Value>,
    pub saved: Vec<Value>,
    pub busy: bool,
    pub message: String,
    catalog_revision: String,
    catalog_requested: Option<String>,
    job_id: Option<String>,
    previews: std::collections::HashMap<String, Arc<gpui::Image>>,
}

impl Default for AssetPanel {
    fn default() -> Self {
        Self {
            open: false,
            input: None,
            context_input: None,
            kind: "logo",
            research: false,
            candidates: vec![],
            saved: vec![],
            busy: false,
            message: String::new(),
            catalog_revision: String::new(),
            catalog_requested: None,
            job_id: None,
            previews: Default::default(),
        }
    }
}

impl AssetPanel {
    pub fn needs_catalog(&mut self, revision: &str) -> bool {
        if self.catalog_revision == revision || self.catalog_requested.as_deref() == Some(revision)
        {
            return false;
        }
        self.catalog_requested = Some(revision.to_owned());
        true
    }
    pub fn result(&mut self, method: &str, value: &Value) {
        if method == "asset_search_failed" {
            if self.job_id.as_deref() != value["jobId"].as_str() {
                return;
            }
            self.busy = false;
            self.job_id = None;
            self.message = value["error"]
                .as_str()
                .unwrap_or("Search failed")
                .to_owned();
            return;
        }
        if method == "asset_search" {
            if self.job_id.as_deref() != value["jobId"].as_str() {
                return;
            }
            self.busy = false;
            self.job_id = None;
            self.candidates = value["candidates"].as_array().cloned().unwrap_or_default();
            self.message = value["warnings"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
        }
        if method == "asset_cancel" {
            if self.job_id.as_deref() != value["jobId"].as_str() || value["cancelled"] != true {
                return;
            }
            self.busy = false;
            self.job_id = None;
            self.message = "Search cancelled".into();
        }
        if method == "asset_list" {
            self.saved = value["assets"].as_array().cloned().unwrap_or_default();
            if let Some(revision) = value["catalogRevision"].as_str() {
                self.catalog_revision = revision.to_owned();
                if self.catalog_requested.as_deref() == Some(revision) {
                    self.catalog_requested = None;
                }
            }
        }
        use base64::Engine;
        for asset in self.candidates.iter().chain(self.saved.iter()) {
            let Some(data) = asset["previewDataURL"].as_str() else {
                continue;
            };
            if self.previews.contains_key(data) {
                continue;
            }
            let Some((kind, data_bytes)) = data.split_once(",") else {
                continue;
            };
            let format = match kind {
                "data:image/png;base64" => gpui::ImageFormat::Png,
                "data:image/svg+xml;base64" => gpui::ImageFormat::Svg,
                "data:image/webp;base64" => gpui::ImageFormat::Webp,
                "data:image/jpeg;base64" => gpui::ImageFormat::Jpeg,
                _ => continue,
            };
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data_bytes) {
                self.previews.insert(
                    data.to_owned(),
                    Arc::new(gpui::Image::from_bytes(format, bytes)),
                );
            }
        }
        let live = self
            .candidates
            .iter()
            .chain(self.saved.iter())
            .filter_map(|a| a["previewDataURL"].as_str())
            .collect::<std::collections::HashSet<_>>();
        self.previews.retain(|key, _| live.contains(key.as_str()));
    }
}

impl Editor {
    pub fn search_assets(&mut self, cx: &mut Context<Self>) {
        if self.assets.busy {
            return;
        }
        let query = self
            .assets
            .input
            .as_ref()
            .map(|i| i.read(cx).content.to_string())
            .unwrap_or_default();
        if query.trim().is_empty() {
            return;
        }
        self.assets.busy = true;
        self.assets.message = "Searching...".into();
        let job_id = format!(
            "native-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        self.assets.job_id = Some(job_id.clone());
        self.client.send(
            "asset_search",
            json!({"query":query,"context":self.assets.context_input.as_ref().map(|input|input.read(cx).content.to_string()).unwrap_or_default(),"kind":self.assets.kind,"research":self.assets.research||self.assets.kind=="image","jobId":job_id}),
        );
        cx.notify();
    }

    pub fn assets_panel(&mut self, window: &mut Window, cx: &mut Context<Self>) -> gpui::Div {
        let p = self.palette();
        let input = self
            .assets
            .input
            .get_or_insert_with(|| {
                let input = cx.new(|cx| {
                    let mut input = TextInput::new("", cx);
                    input.single_line = true;
                    input.accessibility_label = "Find an image or logo".into();
                    input
                });
                cx.subscribe(&input, |e, _, _: &text_input::TextInputEvent, cx| {
                    e.search_assets(cx)
                })
                .detach();
                input.focus_handle(cx).focus(window, cx);
                input
            })
            .clone();
        let context = self
            .assets
            .context_input
            .get_or_insert_with(|| {
                let input = cx.new(|cx| {
                    let mut input = TextInput::new("", cx);
                    input.single_line = true;
                    input.accessibility_label = "Image context or organization".into();
                    input
                });
                cx.subscribe(&input, |e, _, _: &text_input::TextInputEvent, cx| {
                    e.search_assets(cx)
                })
                .detach();
                input
            })
            .clone();
        let mut panel = div()
            .absolute()
            .occlude()
            .right_4()
            .top(px(65.))
            .bottom(px(65.))
            .w(px(340.))
            .p_3()
            .flex()
            .flex_col()
            .gap_3()
            .bg(rgb(p.panel))
            .border_1()
            .border_color(rgb(p.border))
            .rounded_lg()
            .child(
                div()
                    .flex()
                    .justify_between()
                    .items_center()
                    .child("Images and logos")
                    .child(
                        self.button("assets-close", "Close", false)
                            .debug_selector(|| "assets-close".to_owned())
                            .on_click(cx.listener(|e, _, w, cx| {
                                e.assets.open = false;
                                e.focus.focus(w, cx);
                                cx.notify();
                            })),
                    ),
            )
            .child(
                div()
                    .flex()
                    .gap_1()
                    .children(["logo", "image"].into_iter().map(|kind| {
                        self.button(
                            format!("asset-kind-{kind}"),
                            if kind == "logo" { "Logos" } else { "Images" },
                            self.assets.kind == kind,
                        )
                        .on_click(cx.listener(move |e, _, _, cx| {
                            if e.assets.busy {
                                return;
                            }
                            e.assets.kind = kind;
                            e.assets.research = kind == "image";
                            e.assets.candidates.clear();
                            cx.notify();
                        }))
                    })),
            )
            .child(div().border_1().border_color(rgb(p.border)).child(input))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child("Context (optional)")
                    .child(div().border_1().border_color(rgb(p.border)).child(context)),
            )
            .child(
                self.button("assets-research", "Agent research", self.assets.research)
                    .on_click(cx.listener(|e, _, _, cx| {
                        if !e.assets.busy {
                            e.assets.research = !e.assets.research;
                            cx.notify();
                        }
                    })),
            )
            .child(
                self.button(
                    "assets-search",
                    if self.assets.busy {
                        "Searching..."
                    } else {
                        "Find"
                    },
                    false,
                )
                .on_click(cx.listener(|e, _, _, cx| e.search_assets(cx))),
            );
        if !self.assets.message.is_empty() {
            panel = panel.child(
                div()
                    .text_size(px(11.))
                    .text_color(rgb(p.muted))
                    .child(self.assets.message.clone()),
            );
        }
        if let Some(job_id) = self.assets.job_id.clone() {
            panel = panel.child(
                self.button("assets-cancel", "Cancel search", false)
                    .on_click(cx.listener(move |e, _, _, _| {
                        e.client.send("asset_cancel", json!({"jobId":job_id}))
                    })),
            );
        }
        let mut list = div()
            .id("asset-results")
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_3();
        for (saved, assets) in [(false, &self.assets.candidates), (true, &self.assets.saved)] {
            if saved && !assets.is_empty() {
                list = list.child("Saved assets");
            }
            for (index, asset) in assets.iter().enumerate() {
                let title = asset["title"].as_str().unwrap_or("Asset").to_owned();
                let candidate = asset.clone();
                let mut card = div().flex().flex_col().gap_1();
                if let Some(image) = asset["previewDataURL"]
                    .as_str()
                    .and_then(|data| self.assets.previews.get(data))
                {
                    card = card.child(preview(image.clone(), 110.));
                }
                card = card.child(title);
                if let Some(source) = asset["sourcePageUrl"].as_str() {
                    let source = source.to_owned();
                    card = card.child(
                        self.button(format!("asset-source-{saved}-{index}"), "Source", false)
                            .block_mouse_except_scroll()
                            .on_click(cx.listener(move |_, _, _, cx| cx.open_url(&source))),
                    );
                }
                card = card.child(
                    self.button(format!("asset-use-{saved}-{index}"), "Use on canvas", false)
                        .block_mouse_except_scroll()
                        .debug_selector(move || format!("asset-use-{saved}-{index}"))
                        .on_click(cx.listener(move |e, _, _, _| {
                            let (x, y) = e.scene_center();
                            if saved {
                                e.client.send(
                                    "asset_place",
                                    json!({"id":candidate["id"],"x":x,"y":y,"width":256}),
                                );
                            } else {
                                let mut params = candidate.clone();
                                params["kind"] = json!(e.assets.kind);
                                params["x"] = json!(x);
                                params["y"] = json!(y);
                                params["width"] = json!(256);
                                e.client.send("asset_import", params);
                            }
                        })),
                );
                list = list.child(card);
            }
        }
        self.viewport
            .observe(viewport::UiName::Sidebar, panel.child(list))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelled_old_search_cannot_reset_a_new_search() {
        let mut panel = AssetPanel {
            busy: true,
            job_id: Some("new".into()),
            ..Default::default()
        };
        panel.result("asset_cancel", &json!({"jobId":"old","cancelled":true}));
        assert!(panel.busy);
        assert_eq!(panel.job_id.as_deref(), Some("new"));
        panel.result("asset_cancel", &json!({"jobId":"new","cancelled":false}));
        assert!(panel.busy);
        panel.result("asset_cancel", &json!({"jobId":"new","cancelled":true}));
        assert!(!panel.busy);
        assert!(panel.job_id.is_none());
    }
}
