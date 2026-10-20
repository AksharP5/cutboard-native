use super::*;

impl Editor {
    pub fn interface(&self, key: &str) -> bool {
        self.snapshot.as_ref().is_some_and(|s| s.ui[key] == true)
    }

    pub fn set_interface(&self, key: &str, value: bool) {
        self.client.send("set_interface", json!({key:value}));
    }

    fn panel(&self, title: &str, key: &'static str, cx: &mut Context<Self>) -> gpui::Div {
        let p = self.palette();
        div()
            .absolute()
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
                    .child(title.to_owned())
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
                        input
                    });
                    cx.observe(&input, |e, input, cx| {
                        e.client
                            .send("search", json!({"query": input.read(cx).content.as_ref()}));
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
            panels = panels.child(panel.child(list));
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
            panels = panels.child(panel);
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
            panels = panels.child(panel);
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
                .iter()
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
            panels = panels.child(panel);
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
                        i
                    });
                    cx.observe(&input, |_, _, cx| cx.notify()).detach();
                    input.focus_handle(cx).focus(window, cx);
                    input
                })
                .clone();
            let query = input.read(cx).content.to_lowercase();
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
            for action in self.actions.iter().filter(|action| {
                action["available"] != false
                    && action["enabled"] != false
                    && action.to_string().to_lowercase().contains(&query)
            }) {
                let Some(name) = action["name"].as_str() else {
                    continue;
                };
                let name = name.to_owned();
                let label = action["label"].as_str().unwrap_or(&name).to_owned();
                list = list.child(
                    self.button(format!("action-{name}"), label, false)
                        .on_click(cx.listener(move |e, _, w, cx| {
                            e.invoke_action(&name, w, cx);
                            e.set_interface("commandPaletteOpen", false);
                            e.focus.focus(w, cx);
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
            panels = panels.child(panel);
        }
        self.palette_was_open = self.interface("commandPaletteOpen");
        panels
    }

    pub fn library_panel(&self, cx: &mut Context<Self>) -> gpui::Div {
        let mut panel = self.panel("Library", "libraryOpen", cx);
        panel = panel
            .child(
                self.button("library-add", "Add selection", false)
                    .on_click(cx.listener(|e, _, _, _| e.client.send("library_add", json!({})))),
            )
            .child(
                self.button("library-import", "Import library...", false)
                    .on_click(cx.listener(|e, _, _, cx| e.open("library_import", cx))),
            )
            .child(
                self.button("library-export", "Export library...", false)
                    .on_click(cx.listener(|e, _, _, cx| e.export_library(cx))),
            );
        let mut items = div()
            .id("library-items")
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_2();
        if let Some(library) = self
            .snapshot
            .as_ref()
            .and_then(|s| s.document["cutboardLibrary"].as_array())
        {
            for item in library {
                let Some(id) = item["id"].as_str() else {
                    continue;
                };
                let id = id.to_owned();
                let remove_id = id.clone();
                let name = item["name"].as_str().unwrap_or("Untitled");
                let count = item["elements"].as_array().map_or(0, Vec::len);
                items = items.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(format!("{name} ({count})"))
                        .child(
                            div()
                                .flex()
                                .gap_1()
                                .child(
                                    self.button(format!("insert-{id}"), "Insert", false)
                                        .on_click(cx.listener(move |e, _, _, _| {
                                            e.client.send(
                                                "library_insert",
                                                json!({"id":id,"x":e.pointer.0,"y":e.pointer.1}),
                                            )
                                        })),
                                )
                                .child(
                                    self.button(format!("remove-{remove_id}"), "Remove", false)
                                        .on_click(cx.listener(move |e, _, _, _| {
                                            e.client.send("library_remove", json!({"id":remove_id}))
                                        })),
                                ),
                        ),
                );
            }
        }
        panel.child(items)
    }

    fn export_library(&mut self, cx: &mut Context<Self>) {
        let directory = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_default();
        let prompt = cx.prompt_for_new_path(&directory, Some("library.excalidrawlib"));
        let client = self.client.clone();
        cx.spawn(async move |editor, cx| match prompt.await {
            Ok(Ok(Some(path))) => client.send("library_export", json!({"path":path})),
            Ok(Err(error)) => {
                let _ = editor.update(cx, |e, cx| {
                    e.error = Some(error.to_string());
                    cx.notify();
                });
            }
            _ => {}
        })
        .detach();
    }

    pub fn paste_clipboard(&mut self, cx: &mut Context<Self>) {
        let Some(item) = cx.read_from_clipboard() else {
            return;
        };
        for entry in item.entries() {
            if let gpui::ClipboardEntry::Image(image) = entry {
                use base64::Engine;
                self.client.send("paste_image",json!({"data":base64::engine::general_purpose::STANDARD.encode(image.bytes()),"mimeType":image.format().mime_type(),"x":self.pointer.0,"y":self.pointer.1}));
                return;
            }
        }
        if let Some(text) = item.text() {
            self.client.send(
                "paste",
                json!({"text":text,"x":self.pointer.0,"y":self.pointer.1}),
            );
        }
    }

    pub fn invoke_action(&mut self, name: &str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(action) = self.actions.iter().find(|a| a["name"] == name)
            && action["requiresData"] == true
        {
            let schema = action["dataSchema"].clone();
            let initial = schema["default"].clone();
            let input = cx.new(|cx| {
                TextInput::new(
                    &if initial.is_null() {
                        String::new()
                    } else {
                        initial.to_string()
                    },
                    cx,
                )
            });
            input.focus_handle(cx).focus(window, cx);
            self.dialog = Some(Dialog::Action {
                input,
                name: name.to_owned(),
                schema,
            });
            cx.notify();
            return;
        }
        match name {
            "loadScene" => self.open("import_file", cx),
            "saveFileToDisk" => self.save_as("excalidraw", cx),
            "saveToActiveFile" => self.client.send("save", json!({})),
            "paste" => self.paste_clipboard(cx),
            "hyperlink" => {
                self.set_interface("hyperlinkOpen", true);
                self.edit_property("link", window, cx);
            }
            _ => self.client.send("run_action", json!({"name":name})),
        }
    }
}
