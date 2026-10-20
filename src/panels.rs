use super::*;

impl Editor {
    pub fn element_link_panel(&mut self, window: &mut Window, cx: &mut Context<Self>) -> gpui::Div {
        let link = self
            .snapshot
            .as_ref()
            .map(|s| s.ui["elementLink"].clone())
            .unwrap_or_default();
        let value = link["link"].as_str().unwrap_or("");
        let input = self
            .element_link_input
            .get_or_insert_with(|| {
                let input = cx.new(|cx| {
                    let mut input = TextInput::new(value, cx);
                    input.single_line = true;
                    input.accessibility_label = "Link to object".into();
                    input
                });
                cx.observe(&input, |e, input, cx| {
                    let text = input.read(cx).content.to_string();
                    if let Some(link) = e
                        .snapshot
                        .as_ref()
                        .map(|s| &s.ui["elementLink"])
                        .filter(|link| link.is_object())
                        && link["link"].as_str().unwrap_or("") != text
                    {
                        e.client.send("set_link_url", json!({"link":text}));
                    }
                })
                .detach();
                cx.subscribe(&input, |e, _, _: &text_input::TextInputEvent, _| {
                    e.client.send("confirm_element_link", json!({}))
                })
                .detach();
                input
            })
            .clone();
        if !input.focus_handle(cx).is_focused(window) && input.read(cx).content != value {
            input.update(cx, |input, cx| input.set_content(value, window, cx));
        }
        let p = self.palette();
        div()
            .absolute()
            .occlude()
            .bottom(px(80.))
            .left(px(
                (f32::from(self.bounds.get().size.width) / 2. - 250.).max(8.)
            ))
            .w(px(500.))
            .p_3()
            .flex()
            .flex_col()
            .gap_2()
            .bg(rgb(p.panel))
            .border_1()
            .border_color(rgb(p.border))
            .rounded_lg()
            .child(
                link["title"]
                    .as_str()
                    .unwrap_or("Link to object")
                    .to_owned(),
            )
            .child(
                link["description"]
                    .as_str()
                    .unwrap_or("Select an object on the canvas")
                    .to_owned(),
            )
            .child(div().border_1().border_color(rgb(p.border)).child(input))
            .child(
                div()
                    .flex()
                    .justify_end()
                    .gap_2()
                    .child(
                        self.button("element-link-clear", "Remove link", false)
                            .on_click(cx.listener(|e, _, _, _| {
                                e.client.send("set_link_url", json!({"link":null}))
                            })),
                    )
                    .child(
                        self.button("element-link-cancel", "Cancel", false)
                            .on_click(cx.listener(|e, _, _, _| {
                                e.client.send("cancel_element_link", json!({}))
                            })),
                    )
                    .child(
                        self.button("element-link-confirm", "Confirm", true)
                            .on_click(cx.listener(|e, _, _, _| {
                                e.client.send("confirm_element_link", json!({}))
                            })),
                    ),
            )
    }
    pub fn filtered_actions(&self, cx: &App) -> Vec<&Value> {
        let query = self
            .command_input
            .as_ref()
            .map(|i| i.read(cx).content.to_lowercase())
            .unwrap_or_default();
        self.actions
            .iter()
            .filter(|a| {
                a["available"] != false
                    && a["enabled"] != false
                    && self.can_invoke_action(a["name"].as_str().unwrap_or_default())
                    && a.to_string().to_lowercase().contains(&query)
            })
            .collect()
    }
    pub fn interface(&self, key: &str) -> bool {
        self.snapshot.as_ref().is_some_and(|s| s.ui[key] == true)
    }

    pub fn set_interface(&self, key: &str, value: bool) {
        self.client.send("set_interface", json!({key:value}));
    }

    pub(super) fn panel(
        &self,
        title: &str,
        key: &'static str,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let p = self.palette();
        div()
            .absolute()
            .occlude()
            .right_4()
            .top(px(66.))
            .bottom(px(65.))
            .w(px(320.))
            .bg(rgb(p.panel))
            .border_1()
            .border_color(rgb(p.border))
            .rounded_lg()
            .p_3()
            .flex()
            .flex_col()
            .gap_3()
            .child(
                div()
                    .flex()
                    .justify_between()
                    .items_center()
                    .child(self.locale.label(title))
                    .child(
                        self.button(format!("close-{key}"), "Close", false)
                            .on_click(cx.listener(move |e, _, w, cx| {
                                match key {
                                    "exportOpen" => e.export_open = false,
                                    "libraryOpen" => e.library = false,
                                    _ => e.set_interface(key, false),
                                };
                                e.focus.focus(w, cx);
                            })),
                    ),
            )
    }

    pub fn auxiliary_panels(&mut self, window: &mut Window, cx: &mut Context<Self>) -> gpui::Div {
        let mut panels = div();
        let p = self.palette();
        if self
            .snapshot
            .as_ref()
            .is_some_and(|s| s.ui["fullscreen"].is_boolean())
            && self.interface("fullscreen") != window.is_fullscreen()
        {
            window.toggle_fullscreen();
        }
        if self.interface("searchOpen") {
            let input = self
                .search_input
                .get_or_insert_with(|| {
                    let input = cx.new(|cx| {
                        let mut input = TextInput::new("", cx);
                        input.accessibility_label = "Search drawing".into();
                        input.single_line = true;
                        input
                    });
                    let mut previous = String::new();
                    cx.observe(&input, move |e, input, cx| {
                        let query = input.read(cx).content.to_string();
                        if previous != query {
                            previous = query.clone();
                            e.client.send("search", json!({"query":query}));
                        }
                    })
                    .detach();
                    cx.subscribe(&input, |e, _, _: &text_input::TextInputEvent, cx| {
                        e.pending_submit = Some(Submit::Search);
                        cx.notify();
                    })
                    .detach();
                    input.focus_handle(cx).focus(window, cx);
                    input
                })
                .clone();
            let mut panel = self
                .panel("Search", "searchOpen", cx)
                .child(div().border_1().border_color(rgb(p.border)).child(input));
            let matches = self.search_results["matches"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            panel = panel.child(
                div()
                    .text_color(rgb(p.muted))
                    .child(format!("{} matches", matches.len())),
            );
            let mut list = div()
                .id("search-matches")
                .overflow_y_scroll()
                .flex()
                .flex_col();
            for (index, found) in matches.iter().enumerate() {
                let id = found["id"].as_str().unwrap_or_default().to_owned();
                let label = found["text"].as_str().unwrap_or_default().to_owned();
                list = list.child(
                    self.button(format!("search-{index}"), label, false)
                        .on_click(cx.listener(move |e, _, _, cx| {
                            e.client.send("select", json!({"ids":[id]}));
                            e.client
                                .send("run_action", json!({"name":"zoomToFitSelectionInViewport"}));
                            cx.notify();
                        })),
                );
            }
            panels = panels.child(
                self.viewport
                    .observe(viewport::UiName::Sidebar, panel.child(list)),
            );
        } else {
            self.search_input = None;
        }
        if self.interface("statsOpen") {
            let mut panel = self.panel("Statistics", "statsOpen", cx);
            for key in [
                "elements",
                "selected",
                "groups",
                "frames",
                "images",
                "width",
                "height",
                "sceneBytes",
            ] {
                if !self.stats[key].is_null() {
                    panel = panel.child(
                        div()
                            .flex()
                            .justify_between()
                            .child(key.to_owned())
                            .child(self.stats[key].to_string()),
                    );
                }
            }
            if let Some(types) = self.stats["byType"].as_object() {
                for (kind, count) in types {
                    panel = panel.child(
                        div()
                            .flex()
                            .justify_between()
                            .child(kind.clone())
                            .child(count.to_string()),
                    );
                }
            }
            panels = panels.child(self.viewport.observe(viewport::UiName::Stats, panel));
        }
        if self.interface("shapeSwitchOpen") {
            let mut panel = self.panel("Change shape", "shapeSwitchOpen", cx);
            for (kind, label) in [
                ("rectangle", "Rectangle"),
                ("diamond", "Diamond"),
                ("ellipse", "Ellipse"),
                ("line", "Line"),
                ("sharpArrow", "Arrow"),
                ("curvedArrow", "Curved arrow"),
                ("elbowArrow", "Elbow arrow"),
            ] {
                panel = panel.child(
                    self.button(format!("convert-{kind}"), label, false)
                        .on_click(cx.listener(move |e, _, _, _| {
                            e.client.send(
                                "run_action",
                                json!({"name":"changeElementType","data":{"type":kind}}),
                            );
                            e.set_interface("shapeSwitchOpen", false);
                        })),
                );
            }
            panels = panels.child(self.viewport.observe(viewport::UiName::Sidebar, panel));
        }
        if self.interface("hyperlinkOpen") {
            let mut panel = self.panel("Link", "hyperlinkOpen", cx);
            panel = panel.child(
                self.button("edit-link", "Edit link", false)
                    .on_click(cx.listener(|e, _, w, cx| e.edit_property("link", w, cx))),
            );
            let selected = self.ids();
            for element in self
                .elements()
                .filter(|e| selected.iter().any(|id| e["id"] == *id))
            {
                if let Some(link) = element["link"].as_str() {
                    let link = link.to_owned();
                    panel = panel.child(
                        self.button(format!("open-link-{}", element["id"]), link.clone(), false)
                            .on_click(cx.listener(move |_, _, _, cx| cx.open_url(&link))),
                    );
                }
            }
            panels = panels.child(self.viewport.observe(viewport::UiName::Sidebar, panel));
        }
        if self.interface("commandPaletteOpen") {
            if !self.palette_was_open {
                self.client.send("get_actions", json!({}));
            }
            let input = self
                .command_input
                .get_or_insert_with(|| {
                    let input = cx.new(|cx| {
                        let mut i = TextInput::new("", cx);
                        i.accessibility_label = "Find an action".into();
                        i.single_line = true;
                        i
                    });
                    cx.observe(&input, |e, _, cx| {
                        e.command_index = 0;
                        cx.notify();
                    })
                    .detach();
                    cx.subscribe(&input, |e, _, _: &text_input::TextInputEvent, cx| {
                        e.pending_submit = Some(Submit::Command);
                        cx.notify();
                    })
                    .detach();
                    input.focus_handle(cx).focus(window, cx);
                    input
                })
                .clone();
            self.command_index = self
                .command_index
                .min(self.filtered_actions(cx).len().saturating_sub(1));
            let mut panel = self
                .panel("Find an action", "commandPaletteOpen", cx)
                .w(px(480.))
                .right(px(160.))
                .child(input);
            let mut list = div()
                .id("action-results")
                .overflow_y_scroll()
                .flex()
                .flex_col();
            for (index, action) in self.filtered_actions(cx).into_iter().enumerate() {
                let Some(name) = action["name"].as_str() else {
                    continue;
                };
                let name = name.to_owned();
                let label = action["label"].as_str().unwrap_or(&name).to_owned();
                list = list.child(
                    self.button(format!("action-{name}"), label, self.command_index == index)
                        .on_click(cx.listener(move |e, _, w, cx| {
                            e.invoke_action(&name, w, cx);
                            e.set_interface("commandPaletteOpen", false);
                            if e.dialog.is_none() {
                                e.focus.focus(w, cx);
                            }
                        })),
                );
            }
            panel = panel.child(list);
            panels = panels.child(panel);
        } else {
            self.command_input = None;
        }
        if self.export_open {
            let mut panel = self.panel("Export image", "exportOpen", cx);
            let state = self
                .snapshot
                .as_ref()
                .map(|s| s.document["appState"].clone())
                .unwrap_or(Value::Null);
            for (key, action, label, default) in [
                (
                    "exportBackground",
                    "changeExportBackground",
                    "Background",
                    true,
                ),
                (
                    "exportEmbedScene",
                    "changeExportEmbedScene",
                    "Editable scene",
                    false,
                ),
                (
                    "exportWithDarkMode",
                    "exportWithDarkMode",
                    "Dark mode",
                    false,
                ),
            ] {
                let active = state[key].as_bool().unwrap_or(default);
                panel = panel.child(
                    self.button(
                        format!("export-{key}"),
                        format!("{} {label}", if active { "[x]" } else { "[ ]" }),
                        active,
                    )
                    .on_click(cx.listener(move |e, _, _, _| {
                        e.client
                            .send("run_action", json!({"name":action,"data":!active}))
                    })),
                );
            }
            panel = panel.child(
                self.button("export-selected", "Selection only", self.export_selected)
                    .on_click(cx.listener(|e, _, _, cx| {
                        e.export_selected = !e.export_selected;
                        cx.notify();
                    })),
            );
            let mut scales = div().flex().gap_1();
            for scale in [1, 2, 3] {
                scales = scales.child(
                    self.button(
                        format!("scale-{scale}"),
                        format!("{scale}x"),
                        state["exportScale"] == scale,
                    )
                    .on_click(cx.listener(move |e, _, _, _| {
                        e.client.send(
                            "run_action",
                            json!({"name":"changeExportScale","data":scale}),
                        )
                    })),
                );
            }
            panel = panel.child(scales);
            for format in ["svg", "png"] {
                panel = panel.child(
                    self.button(
                        format!("download-{format}"),
                        format!("Save {}...", format.to_uppercase()),
                        false,
                    )
                    .on_click(cx.listener(move |e, _, _, cx| e.save_as(format, cx))),
                );
            }
            for (name, label) in [("copyAsPng", "Copy PNG"), ("copyAsSvg", "Copy SVG")] {
                panel =
                    panel
                        .child(self.button(name, label, false).on_click(
                            cx.listener(move |e, _, w, cx| e.invoke_action(name, w, cx)),
                        ));
            }
            panels = panels.child(self.viewport.observe(viewport::UiName::Sidebar, panel));
        }
        self.palette_was_open = self.interface("commandPaletteOpen");
        panels
    }

    pub fn paste_clipboard(&mut self, plain: bool, cx: &mut Context<Self>) {
        if self.interface("viewMode") {
            return;
        }
        let Some(item) = cx.read_from_clipboard() else {
            return;
        };
        for entry in item.entries() {
            if let gpui::ClipboardEntry::ExternalPaths(paths) = entry {
                self.drop_files(paths.paths(), self.pointer, cx);
                return;
            }
            if let gpui::ClipboardEntry::Image(image) = entry {
                use base64::Engine;
                self.client.send("paste_image",json!({"data":base64::engine::general_purpose::STANDARD.encode(image.bytes()),"mimeType":image.format().mime_type(),"x":self.pointer.0,"y":self.pointer.1,"positioning":"cursor"}));
                return;
            }
        }
        if let Some(text) = item.text() {
            self.client.send(
                "paste",
                json!({"text":text,"x":self.pointer.0,"y":self.pointer.1,"plain":plain}),
            );
        }
    }

    pub(super) fn can_invoke_action(&self, name: &str) -> bool {
        !self.interface("viewMode")
            || self
                .actions
                .iter()
                .any(|action| action["name"] == name && action["viewMode"] == true)
            || matches!(
                name,
                "copy"
                    | "copyAsSvg"
                    | "copyAsPng"
                    | "copyText"
                    | "saveToActiveFile"
                    | "saveFileToDisk"
                    | "loadScene"
                    | "changeExportScale"
                    | "changeExportBackground"
                    | "changeExportEmbedScene"
                    | "exportWithDarkMode"
                    | "toggleFullScreen"
                    | "commandPalette"
                    | "elementStats"
            )
    }

    pub fn invoke_action(&mut self, name: &str, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_invoke_action(name) {
            return;
        }
        self.commit_text(cx);
        if let Some(action) = self.actions.iter().find(|a| a["name"] == name)
            && action["requiresData"] == true
        {
            let schema = action["dataSchema"].clone();
            let dark = self
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["theme"] == "dark");
            let form = cx.new(|cx| action_form::ActionForm::new(&schema, dark, cx));
            cx.subscribe(&form, |e, _, _: &action_form::Submit, cx| {
                e.pending_submit = Some(Submit::Dialog);
                cx.notify();
            })
            .detach();
            if let Some(focus) = form.read(cx).focus_handle(cx) {
                focus.focus(window, cx);
            }
            self.dialog = Some(Dialog::Action {
                form,
                name: name.to_owned(),
                ids: self.ids(),
            });
            cx.notify();
            return;
        }
        match name {
            "loadScene" => self.open("import_file", cx),
            "saveFileToDisk" => self.save_as("excalidraw", cx),
            "saveToActiveFile" => self.save_current(cx),
            "paste" => self.paste_clipboard(false, cx),
            "hyperlink" => {
                self.set_interface("hyperlinkOpen", true);
                self.edit_property("link", window, cx);
            }
            _ => self.client.send("run_action", json!({"name":name})),
        }
    }
}
