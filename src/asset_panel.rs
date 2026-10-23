use super::*;
use std::sync::Arc;

pub fn preview(image: impl Into<gpui::ImageSource>, height: f32) -> gpui::Div {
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
    placing: Option<(&'static str, u64)>,
    placement_request: u64,
    placement_message: String,
    selected: Option<usize>,
    result_focus: Option<FocusHandle>,
    panel_scroll: gpui::ScrollHandle,
    scroll: gpui::UniformListScrollHandle,
    previews: std::collections::HashMap<String, Arc<gpui::RenderImage>>,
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
            placing: None,
            placement_request: 0,
            placement_message: String::new(),
            selected: None,
            result_focus: None,
            panel_scroll: gpui::ScrollHandle::new(),
            scroll: gpui::UniformListScrollHandle::new(),
            previews: Default::default(),
        }
    }
}

impl AssetPanel {
    pub fn connection_error(&mut self, error: &str) {
        self.catalog_requested = None;
        if self.job_id.take().is_some() {
            self.message = format!("Search interrupted: {error}");
        }
        self.busy = false;
        if self.placing.take().is_some() {
            self.placement_message =
                "Connection lost. Check the canvas before inserting again.".into();
        }
    }

    pub fn command_error(&mut self, method: &str, error: &str, context: Option<u64>) -> bool {
        let placement = self
            .placing
            .is_some_and(|(pending, request)| pending == method && context == Some(request));
        if placement {
            self.placing = None;
            self.placement_message = format!("Could not insert asset: {error}");
        }
        if method == "asset_list" {
            self.catalog_requested = None;
            self.message = format!("Could not load saved assets: {error}");
        }
        self.open && (placement || method == "asset_list")
    }

    pub fn needs_catalog(&mut self, revision: &str) -> bool {
        if self.catalog_revision == revision || self.catalog_requested.as_deref() == Some(revision)
        {
            return false;
        }
        self.catalog_requested = Some(revision.to_owned());
        true
    }
    pub fn result(&mut self, method: &str, value: &Value, context: Option<u64>) {
        if self
            .placing
            .is_some_and(|(pending, request)| pending == method && context == Some(request))
        {
            self.placing = None;
            self.placement_message = "Added to canvas".into();
        }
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
            self.selected = None;
            self.scroll.scroll_to_item(0, gpui::ScrollStrategy::Top);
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
            let selected_saved = self
                .selected
                .filter(|index| *index >= self.candidates.len());
            let selected_id = selected_saved
                .and_then(|index| self.saved.get(index - self.candidates.len()))
                .and_then(|asset| asset["id"].as_str())
                .map(str::to_owned);
            self.saved = value["assets"].as_array().cloned().unwrap_or_default();
            if selected_saved.is_some() {
                self.selected = selected_id
                    .and_then(|id| {
                        self.saved
                            .iter()
                            .position(|asset| asset["id"].as_str() == Some(id.as_str()))
                    })
                    .map(|index| index + self.candidates.len());
                if let Some(index) = self.selected {
                    self.scroll
                        .scroll_to_item(index, gpui::ScrollStrategy::Nearest);
                }
            }
            if let Some(revision) = value["catalogRevision"].as_str() {
                self.catalog_revision = revision.to_owned();
            }
            self.catalog_requested = None;
        }
    }

    fn preview(
        &mut self,
        data: &str,
        window: &mut Window,
        cx: &mut App,
    ) -> Option<Arc<gpui::RenderImage>> {
        if let Some(image) = self.previews.get(data) {
            return Some(image.clone());
        }
        use base64::Engine;
        let data_bytes = data.strip_prefix("data:image/png;base64,")?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data_bytes)
            .ok()?;
        let image = gpui::Image::from_bytes(gpui::ImageFormat::Png, bytes)
            .to_image_data(cx.svg_renderer())
            .ok()?;
        // Only visible rows decode previews; bound retention during long catalog scrolls.
        if self.previews.len() >= 32 {
            let retired = self
                .previews
                .drain()
                .map(|(_, image)| image)
                .collect::<Vec<_>>();
            // Current paint operations may still reference an evicted image.
            window.on_next_frame(move |window, _| {
                for image in retired {
                    let _ = window.drop_image(image);
                }
            });
        }
        self.previews.insert(data.to_owned(), image.clone());
        Some(image)
    }
}

impl Editor {
    pub fn toggle_assets(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.assets.open = !self.assets.open;
        if self.assets.open {
            self.assets.panel_scroll.set_offset(point(px(0.), px(0.)));
            self.library = false;
            self.assets.catalog_requested = Some(self.assets.catalog_revision.clone());
            self.client.send("asset_list", json!({}));
            if let Some(input) = &self.assets.input {
                input.focus_handle(cx).focus(window, cx);
            }
        } else {
            self.focus.focus(window, cx);
        }
        cx.notify();
    }

    fn use_asset(&mut self, index: usize, cx: &mut Context<Self>) {
        let saved = index >= self.assets.candidates.len();
        let asset = if saved {
            self.assets.saved.get(index - self.assets.candidates.len())
        } else {
            self.assets.candidates.get(index)
        };
        let Some(asset) = asset else { return };
        self.insert_asset(saved, asset.clone(), cx);
    }

    fn insert_asset(&mut self, saved: bool, asset: Value, cx: &mut Context<Self>) {
        if self.assets.placing.is_some() {
            return;
        }
        let (x, y) = self.scene_center();
        let (method, params) = if saved {
            (
                "asset_place",
                json!({"id":asset["id"],"x":x,"y":y,"width":256}),
            )
        } else {
            let mut params = asset;
            params.as_object_mut().unwrap().remove("previewDataURL");
            params["kind"] = json!(self.assets.kind);
            params["x"] = json!(x);
            params["y"] = json!(y);
            params["width"] = json!(256);
            ("asset_import", params)
        };
        self.assets.placement_request = self.assets.placement_request.wrapping_add(1);
        self.assets.placing = Some((method, self.assets.placement_request));
        self.assets.placement_message = "Adding to canvas...".into();
        self.client
            .send_with_context(method, params, self.assets.placement_request);
        cx.notify();
    }

    fn assets_key(
        &mut self,
        event: &gpui::KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let key = event.keystroke.key.as_str();
        let modifiers = event.keystroke.modifiers;
        if key == "tab" && !modifiers.control && !modifiers.platform && !modifiers.alt {
            let scroll = self.assets.panel_scroll.clone();
            let results = self.assets.result_focus.clone();
            window.defer(cx, move |window, cx| {
                if results.is_some_and(|focus| focus.contains_focused(window, cx)) {
                    scroll.scroll_to_bottom();
                } else {
                    scroll.set_offset(point(px(0.), px(0.)));
                }
                window.refresh();
            });
            return;
        }
        if modifiers.control || modifiers.platform || modifiers.alt || modifiers.shift {
            return;
        }
        if key == "escape" {
            self.assets.open = false;
            self.focus.focus(window, cx);
            window.prevent_default();
            cx.stop_propagation();
            cx.notify();
            return;
        }
        let results_focused = self
            .assets
            .result_focus
            .as_ref()
            .is_some_and(|focus| focus.is_focused(window));
        let query_focused = [
            self.assets.input.as_ref(),
            self.assets.context_input.as_ref(),
        ]
        .into_iter()
        .flatten()
        .any(|input| input.focus_handle(cx).is_focused(window));
        let count = self.assets.candidates.len() + self.assets.saved.len();
        if count == 0 || !(results_focused || query_focused && key == "down") {
            return;
        }
        let last = count - 1;
        let selected = self.assets.selected.unwrap_or(0).min(last);
        let next = match key {
            "down" => {
                if results_focused && self.assets.selected.is_some() {
                    (selected + 1).min(last)
                } else {
                    selected
                }
            }
            "up" => selected.saturating_sub(1),
            "home" => 0,
            "end" => last,
            "pagedown" => (selected + 3).min(last),
            "pageup" => selected.saturating_sub(3),
            "enter" | "space" => {
                if let Some(selected) = self.assets.selected {
                    self.use_asset(selected, cx);
                }
                window.prevent_default();
                cx.stop_propagation();
                return;
            }
            _ => return,
        };
        self.assets.selected = Some(next);
        self.assets.panel_scroll.scroll_to_bottom();
        self.assets.result_focus.as_ref().unwrap().focus(window, cx);
        self.assets
            .scroll
            .scroll_to_item(next, gpui::ScrollStrategy::Nearest);
        window.prevent_default();
        cx.stop_propagation();
        cx.notify();
    }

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
            self.assets.message = "Enter an image or logo to find.".into();
            cx.notify();
            return;
        }
        self.assets.busy = true;
        self.assets.candidates.clear();
        self.assets.selected = None;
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
        let focus = self
            .assets
            .result_focus
            .get_or_insert_with(|| cx.focus_handle().tab_stop(true))
            .clone();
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
            .id("asset-panel-scroll")
            .size_full()
            .occlude()
            .overflow_y_scroll()
            .track_scroll(&self.assets.panel_scroll)
            .p_3()
            .flex()
            .flex_col()
            .gap_2()
            .bg(rgb(p.panel))
            .border_1()
            .border_color(rgb(p.border))
            .rounded_lg()
            .capture_key_down(cx.listener(Self::assets_key))
            .child(
                div()
                    .flex()
                    .justify_between()
                    .items_center()
                    .child("Images and logos")
                    .child(
                        self.button("assets-close", "Close", false)
                            .block_mouse_except_scroll()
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
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(move |e, _, _, cx| {
                            if e.assets.busy {
                                return;
                            }
                            e.assets.kind = kind;
                            e.assets.research = kind == "image";
                            e.assets.candidates.clear();
                            e.assets.selected = None;
                            e.assets.message.clear();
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
                div()
                    .flex()
                    .justify_between()
                    .items_center()
                    .child(
                        self.button("assets-research", "Agent research", self.assets.research)
                            .block_mouse_except_scroll()
                            .on_click(cx.listener(|e, _, _, cx| {
                                if !e.assets.busy && e.assets.kind == "logo" {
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
                        .debug_selector(|| "assets-search".into())
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(|e, _, _, cx| e.search_assets(cx))),
                    ),
            );
        if !self.assets.message.is_empty() {
            panel = panel.child(
                div()
                    .text_size(px(11.))
                    .text_color(rgb(p.muted))
                    .child(self.assets.message.clone()),
            );
        }
        if !self.assets.placement_message.is_empty() {
            panel = panel.child(
                div()
                    .text_size(px(11.))
                    .child(self.assets.placement_message.clone()),
            );
        }
        if let Some(job_id) = self.assets.job_id.clone() {
            panel = panel.child(
                self.button("assets-cancel", "Cancel search", false)
                    .block_mouse_except_scroll()
                    .on_click(cx.listener(move |e, _, _, _| {
                        e.client.send("asset_cancel", json!({"jobId":job_id}))
                    })),
            );
        }
        let count = self.assets.candidates.len() + self.assets.saved.len();
        let list = div()
            .id("asset-results")
            .debug_selector(|| "asset-results".into())
            .track_focus(&focus)
            .tab_stop(true)
            .flex_1()
            .min_h(px(204.))
            .overflow_hidden()
            .child(
                gpui::uniform_list(
                    "asset-rows",
                    count,
                    cx.processor(|editor, range: std::ops::Range<usize>, window, cx| {
                        range.map(|row| editor.asset_row(row, window, cx)).collect()
                    }),
                )
                .track_scroll(&self.assets.scroll)
                .size_full(),
            );
        self.viewport.observe(
            viewport::UiName::Sidebar,
            div()
                .absolute()
                .right_4()
                .top(px(65.))
                .bottom(px(65.))
                .w(px(340.))
                .child(panel.child(list)),
        )
    }

    fn asset_row(&mut self, row: usize, window: &mut Window, cx: &mut Context<Self>) -> gpui::Div {
        let p = self.palette();
        let saved = row >= self.assets.candidates.len();
        let index = if saved {
            row - self.assets.candidates.len()
        } else {
            row
        };
        let asset = if saved {
            &self.assets.saved[index]
        } else {
            &self.assets.candidates[index]
        };
        let title = asset["title"].as_str().unwrap_or("Asset").to_owned();
        let source = asset["sourcePageUrl"].as_str().map(str::to_owned);
        let data = asset["previewDataURL"].as_str().map(str::to_owned);
        let mut choice = if saved {
            json!({"id":asset["id"]})
        } else {
            asset.clone()
        };
        choice.as_object_mut().unwrap().remove("previewDataURL");
        let image = data
            .as_deref()
            .and_then(|data| self.assets.preview(data, window, cx));
        let mut actions = div().flex().gap_1();
        if let Some(source) = source {
            actions = actions.child(
                self.button(format!("asset-source-{saved}-{index}"), "Source", false)
                    .block_mouse_except_scroll()
                    .on_click(cx.listener(move |_, _, _, cx| cx.open_url(&source))),
            );
        }
        let selected = self.assets.selected == Some(row);
        actions = actions.child(
            self.button(
                format!("asset-use-{saved}-{index}"),
                "Use on canvas",
                selected,
            )
            .block_mouse_except_scroll()
            .debug_selector(move || format!("asset-use-{saved}-{index}"))
            .on_click(
                cx.listener(move |editor, _, _, cx| editor.insert_asset(saved, choice.clone(), cx)),
            ),
        );
        div()
            .h(px(204.))
            .w_full()
            .flex()
            .flex_col()
            .gap_1()
            .pb_3()
            .child(div().h(px(18.)).text_size(px(11.)).child(if index == 0 {
                if saved {
                    "Saved assets"
                } else {
                    "Search results"
                }
            } else {
                ""
            }))
            .child(match image {
                Some(image) => preview(image, 110.),
                None => div()
                    .h(px(110.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child("Preview unavailable"),
            })
            .child(
                div()
                    .h(px(20.))
                    .truncate()
                    .text_color(rgb(p.ink))
                    .child(title),
            )
            .child(actions)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_tests::{QuitOnDrop, Service, click, draw, wait_for};
    use gpui::{AppContext, TestAppContext, TestDispatcher};

    #[test]
    fn cancelled_old_search_cannot_reset_a_new_search() {
        let mut panel = AssetPanel {
            busy: true,
            job_id: Some("new".into()),
            ..Default::default()
        };
        panel.result(
            "asset_cancel",
            &json!({"jobId":"old","cancelled":true}),
            None,
        );
        assert!(panel.busy);
        assert_eq!(panel.job_id.as_deref(), Some("new"));
        panel.result(
            "asset_cancel",
            &json!({"jobId":"new","cancelled":false}),
            None,
        );
        assert!(panel.busy);
        panel.result(
            "asset_cancel",
            &json!({"jobId":"new","cancelled":true}),
            None,
        );
        assert!(!panel.busy);
        assert!(panel.job_id.is_none());
    }

    #[test]
    fn insertion_errors_remain_visible_across_search_results_and_clear_only_the_matching_operation()
    {
        let mut panel = AssetPanel {
            placing: Some(("asset_import", 1)),
            busy: true,
            job_id: Some("search".into()),
            ..Default::default()
        };
        panel.command_error("asset_place", "unrelated placement", Some(1));
        assert_eq!(panel.placing, Some(("asset_import", 1)));
        panel.command_error("asset_import", "Download failed", Some(1));
        assert!(panel.placing.is_none());
        panel.result(
            "asset_search",
            &json!({"jobId":"search","candidates":[],"warnings":[]}),
            None,
        );
        assert_eq!(
            panel.placement_message,
            "Could not insert asset: Download failed"
        );
        assert!(!panel.busy);
        panel.placing = Some(("asset_place", 2));
        panel.result("asset_import", &json!({}), Some(1));
        assert_eq!(panel.placing, Some(("asset_place", 2)));
        panel.result("asset_place", &json!({}), Some(2));
        assert!(panel.placing.is_none());
        assert_eq!(panel.placement_message, "Added to canvas");
        assert!(panel.needs_catalog("revision"));
        panel.command_error("asset_list", "Catalog temporarily unavailable", None);
        assert!(panel.needs_catalog("revision"));
        panel.placing = Some(("asset_import", 3));
        panel.busy = true;
        panel.job_id = Some("interrupted".into());
        panel.connection_error("Engine connection lost");
        assert!(!panel.busy);
        assert!(panel.placing.is_none() && panel.job_id.is_none());
        assert!(panel.placement_message.contains("Check the canvas"));
        assert!(panel.needs_catalog("revision"));
        panel.placing = Some(("asset_import", 4));
        panel.result("asset_import", &json!({}), Some(3));
        panel.command_error("asset_import", "Old disconnected import", Some(3));
        assert_eq!(panel.placing, Some(("asset_import", 4)));
    }

    #[test]
    fn catalog_refresh_preserves_keyboard_result_identity() {
        let mut panel = AssetPanel {
            candidates: vec![
                json!({"assetUrl":"https://fixture.example/first.svg"}),
                json!({"assetUrl":"https://fixture.example/chosen.svg"}),
            ],
            selected: Some(1),
            ..Default::default()
        };
        panel.result("asset_list", &json!({"assets":[{"id":"saved"}]}), None);
        assert_eq!(
            panel.selected,
            Some(1),
            "Importing a search result must not change the next keyboard insertion target"
        );
        panel.selected = Some(2);
        panel.result(
            "asset_list",
            &json!({"assets":[{"id":"new"},{"id":"saved"}]}),
            None,
        );
        assert_eq!(panel.selected, Some(3));
        panel.result("asset_list", &json!({"assets":[{"id":"new"}]}), None);
        assert_eq!(
            panel.selected, None,
            "A removed selected asset must require a new selection"
        );
    }

    #[test]
    fn native_asset_keyboard_reopen_long_list_and_insertion_share_one_undo() {
        use base64::Engine;
        let scene_content = |service: &Service| {
            let mut scene = service.call("get_scene", json!({}));
            scene.as_object_mut().unwrap().remove("revision");
            // Source actions may materialize current native viewport dimensions.
            for key in ["width", "height", "offsetLeft", "offsetTop"] {
                scene["appState"].as_object_mut().unwrap().remove(key);
            }
            scene
        };
        let service = Service::start();
        service.call("create_elements", json!({"elements":[{"id":"preserved","type":"rectangle","x":30,"y":40,"width":80,"height":60,"customData":{"unknown":{"keep":true}}}]}));
        service.call("save", json!({}));
        let image_path = service.directory.join("asset.png");
        image::RgbaImage::from_pixel(24, 16, image::Rgba([255, 0, 0, 255]))
            .save(&image_path)
            .unwrap();
        let imported = service.call(
            "asset_import",
            json!({"path":image_path,"title":"Keyboard asset","kind":"image"}),
        );
        let asset = imported["asset"].clone();
        service.call("undo", json!({}));
        service.call("set_viewport", json!({"width":1000,"height":900}));
        let baseline = scene_content(&service);
        let platform = gpui_platform::current_platform(true);
        let dispatcher = TestDispatcher::new(714);
        let mut app = if std::env::var_os("CUTBOARD_CAPTURE_DIR").is_some() {
            TestAppContext::build_with_renderer(
                dispatcher,
                Some("asset_keyboard"),
                platform.text_system(),
                Box::new(gpui_platform::current_headless_renderer),
                assets::Assets,
            )
        } else {
            TestAppContext::build_with_text_system(
                dispatcher,
                Some("asset_keyboard"),
                platform.text_system(),
            )
        };
        let _shutdown = QuitOnDrop(app.clone());
        text_input::register_fonts(app.text_system()).unwrap();
        app.update(text_input::bind_keys);
        let (client, events) = service.client();
        let (editor, cx) =
            app.add_window_view(|window, cx| service.editor(client, events, window, cx));
        cx.simulate_resize(size(px(1000.), px(900.)));
        wait_for(cx, &editor, "asset fixture", |editor| {
            editor.snapshot.is_some() && editor.pending_viewport.get().is_none()
        });
        click(cx, &editor, "assets");
        wait_for(cx, &editor, "saved asset", |editor| {
            editor.assets.saved.len() == 1
        });
        cx.simulate_input("Preserved query");
        click(cx, &editor, "assets-close");
        click(cx, &editor, "assets");
        assert!(cx.update(|window, cx| {
            editor
                .read(cx)
                .assets
                .input
                .as_ref()
                .unwrap()
                .focus_handle(cx)
                .is_focused(window)
        }));
        cx.simulate_input(" and context");
        assert_eq!(
            cx.read_entity(&editor, |editor, cx| editor
                .assets
                .input
                .as_ref()
                .unwrap()
                .read(cx)
                .content
                .to_string()),
            "Preserved query and context"
        );
        // Drain the reopen catalog request before supplying a large native list fixture.
        wait_for(cx, &editor, "reopened asset catalog", |editor| {
            editor.assets.catalog_requested.is_none()
        });
        cx.run_until_parked();
        let records: Vec<Value> = (0..1000)
            .map(|index| {
                let mut record = asset.clone();
                let mut png = std::io::Cursor::new(Vec::new());
                image::RgbaImage::from_pixel(
                    1,
                    1,
                    image::Rgba([index as u8, (index >> 8) as u8, 64, 255]),
                )
                .write_to(&mut png, image::ImageFormat::Png)
                .unwrap();
                record["title"] = json!(format!("Saved asset {index}"));
                record["previewDataURL"] = json!(format!(
                    "data:image/png;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(png.into_inner())
                ));
                record
            })
            .collect();
        cx.update(|_, cx| {
            editor.update(cx, |editor, cx| {
                let revision = editor.assets.catalog_revision.clone();
                editor.assets.result(
                    "asset_list",
                    &json!({"assets":records,"catalogRevision":revision}),
                    None,
                );
                assert!(
                    editor.assets.previews.len() <= 1,
                    "Catalog updates must not decode offscreen previews"
                );
                cx.notify();
            })
        });
        draw(cx, &editor);
        assert!(cx.debug_bounds("asset-use-true-0").is_some());
        assert!(cx.debug_bounds("asset-use-true-999").is_none());
        assert!(cx.read_entity(&editor, |editor, _| editor.assets.previews.len()) <= 5);
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            std::fs::create_dir_all(&directory).unwrap();
            cx.update(|window, _| window.render_to_image().unwrap())
                .save(PathBuf::from(directory).join("native-assets-first.png"))
                .unwrap();
        }
        for _ in 0..8 {
            cx.simulate_keystrokes("tab");
            if cx.update(|window, cx| {
                editor
                    .read(cx)
                    .assets
                    .result_focus
                    .as_ref()
                    .unwrap()
                    .is_focused(window)
            }) {
                break;
            }
        }
        assert!(
            cx.update(|window, cx| {
                editor
                    .read(cx)
                    .assets
                    .result_focus
                    .as_ref()
                    .unwrap()
                    .is_focused(window)
            }),
            "Tab must reach result navigation"
        );
        cx.simulate_keystrokes("down");
        assert_eq!(
            cx.read_entity(&editor, |editor, _| editor.assets.selected),
            Some(0)
        );
        for _ in 0..15 {
            cx.simulate_keystrokes("pagedown");
            draw(cx, &editor);
            cx.update(|window, cx| {
                window.simulate_next_frame(cx);
            });
            assert!(cx.read_entity(&editor, |editor, _| editor.assets.previews.len()) <= 32);
        }
        cx.simulate_keystrokes("end");
        draw(cx, &editor);
        assert_eq!(
            cx.read_entity(&editor, |editor, _| editor.assets.selected),
            Some(999)
        );
        assert!(cx.debug_bounds("asset-use-true-0").is_none());
        let button = cx
            .debug_bounds("asset-use-true-999")
            .expect("End must render the last asset");
        let list = cx.debug_bounds("asset-results").unwrap();
        assert!(button.top() >= list.top() && button.bottom() <= list.bottom());
        assert!(cx.read_entity(&editor, |editor, _| editor.assets.previews.len()) <= 32);
        cx.simulate_keystrokes("up pageup pagedown end down");
        assert_eq!(
            cx.read_entity(&editor, |editor, _| editor.assets.selected),
            Some(999)
        );
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            draw(cx, &editor);
            cx.update(|window, _| window.render_to_image().unwrap())
                .save(PathBuf::from(directory).join("native-assets-last.png"))
                .unwrap();
        }
        assert_eq!(scene_content(&service), baseline);
        cx.update(|_, cx| {
            editor.update(cx, |editor, _| {
                editor.assets.saved[999]["id"] = json!("ffffffffffffffffffffffffffffffff")
            })
        });
        cx.simulate_keystrokes("enter");
        wait_for(cx, &editor, "asset placement failure", |editor| {
            editor.assets.placing.is_none()
                && editor
                    .assets
                    .placement_message
                    .starts_with("Could not insert asset:")
        });
        assert!(cx.read_entity(&editor, |editor, _| editor.error.is_none()));
        assert_eq!(scene_content(&service), baseline);
        cx.update(|_, cx| {
            editor.update(cx, |editor, _| {
                editor.assets.saved[999]["id"] = asset["id"].clone()
            })
        });
        cx.simulate_keystrokes("enter enter");
        wait_for(cx, &editor, "keyboard asset insertion", |editor| {
            editor.assets.placing.is_none()
                && editor.elements().any(|element| element["type"] == "image")
        });
        let inserted = service.call("get_scene", json!({}));
        let images: Vec<&Value> = inserted["elements"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|element| element["type"] == "image")
            .collect();
        assert_eq!(
            images.len(),
            1,
            "Repeated Enter while inserting must not create duplicates"
        );
        assert_eq!(images[0]["customData"]["asset"]["id"], asset["id"]);
        assert_eq!(images[0]["customData"]["asset"]["entity"], asset["entity"]);
        assert_eq!(inserted["files"].as_object().unwrap().len(), 1);
        cx.simulate_keystrokes("ctrl-z");
        cx.simulate_modifiers_change(gpui::Modifiers::none());
        wait_for(cx, &editor, "one insertion Undo", |editor| {
            editor
                .elements()
                .filter(|element| element["type"] == "image")
                .count()
                == 0
                && editor.snapshot.as_ref().unwrap().document["appState"]["isBindingEnabled"]
                    == true
        });
        assert_eq!(scene_content(&service), baseline);
        assert_eq!(service.call("get_state", json!({}))["dirty"], false);
        for (theme, width, height) in [
            ("dark", 1000., 900.),
            ("dark", 476., 400.),
            ("light", 476., 400.),
        ] {
            service.call("set_viewport", json!({"theme":theme}));
            wait_for(cx, &editor, "asset panel theme", |editor| {
                editor.snapshot.as_ref().unwrap().ui["theme"] == theme
            });
            cx.simulate_resize(size(px(width), px(height)));
            draw(cx, &editor);
            cx.simulate_keystrokes("end");
            draw(cx, &editor);
            let panel = cx.debug_bounds("viewport-sidebar").unwrap();
            let selected = cx.debug_bounds("asset-use-true-999").unwrap();
            assert!(
                selected.top() >= panel.top() && selected.bottom() <= panel.bottom(),
                "Result activation must stay visible in a short window"
            );
            if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
                cx.update(|window, _| window.render_to_image().unwrap())
                    .save(
                        PathBuf::from(&directory)
                            .join(format!("native-assets-{theme}-{width}.png")),
                    )
                    .unwrap();
            }
            cx.simulate_keystrokes("shift-tab");
            draw(cx, &editor);
            let find = cx.debug_bounds("assets-search").unwrap();
            assert!(
                find.top() >= panel.top() && find.bottom() <= panel.bottom(),
                "Tab must reveal search controls at {width}x{height}: {find:?} inside {panel:?}; scroll {:?}",
                cx.read_entity(&editor, |editor, _| editor.assets.panel_scroll.offset())
            );
            if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
                cx.update(|window, _| window.render_to_image().unwrap())
                    .save(
                        PathBuf::from(&directory)
                            .join(format!("native-assets-search-{theme}-{width}.png")),
                    )
                    .unwrap();
            }
            cx.simulate_keystrokes("tab");
        }
        cx.simulate_keystrokes("escape");
        assert!(!cx.read_entity(&editor, |editor, _| editor.assets.open));
        assert!(cx.update(|window, cx| editor.read(cx).focus.is_focused(window)));
    }
}
