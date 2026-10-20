use super::*;
use std::{
    collections::{BTreeSet, HashMap},
    sync::Arc,
};

#[derive(Default)]
pub struct LibraryState {
    items: Vec<Value>,
    previews: HashMap<String, Arc<gpui::Image>>,
    selected: BTreeSet<String>,
    pub input: Option<gpui::Entity<TextInput>>,
    revision: String,
    requested: Option<String>,
}

impl LibraryState {
    pub fn needs_refresh(&mut self, revision: &str) -> bool {
        if self.revision == revision || self.requested.as_deref() == Some(revision) {
            return false;
        }
        self.requested = Some(revision.to_owned());
        true
    }
    pub fn result(&mut self, value: &Value) {
        self.items = value["items"].as_array().cloned().unwrap_or_default();
        self.selected
            .retain(|id| self.items.iter().any(|item| item["id"] == *id));
        if let Some(revision) = value["libraryRevision"].as_str() {
            self.revision = revision.to_owned();
            if self.requested.as_deref() == Some(revision) {
                self.requested = None;
            }
        }
        self.previews = self
            .items
            .iter()
            .filter_map(|item| {
                Some((
                    item["id"].as_str()?.to_owned(),
                    Arc::new(gpui::Image::from_bytes(
                        gpui::ImageFormat::Svg,
                        item["preview"]["svg"].as_str()?.as_bytes().to_vec(),
                    )),
                ))
            })
            .collect();
    }
}

#[derive(Clone)]
pub struct LibraryDrag {
    pub ids: Vec<String>,
    preview: Option<Arc<gpui::Image>>,
}
impl Render for LibraryDrag {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .w(px(150.))
            .bg(rgb(0xffffff))
            .border_1()
            .border_color(rgb(0x6965db))
            .when_some(self.preview.clone(), |d, image| {
                d.child(asset_panel::preview(image, 100.))
            })
            .child(format!("{} library items", self.ids.len()))
    }
}

impl Editor {
    pub fn library_panel(&mut self, _: &mut Window, cx: &mut Context<Self>) -> gpui::Div {
        let p = self.palette();
        let input = self
            .library_state
            .input
            .get_or_insert_with(|| {
                let input = cx.new(|cx| {
                    let mut input = TextInput::new("", cx);
                    input.single_line = true;
                    input.accessibility_label = "Search library".into();
                    input
                });
                let mut previous = String::new();
                cx.observe(&input, move |_, input, cx| {
                    let query = input.read(cx).content.to_string();
                    if query != previous {
                        previous = query;
                        cx.notify();
                    }
                })
                .detach();
                input
            })
            .clone();
        let query = input.read(cx).content.to_lowercase();
        let mut panel = self
            .panel("Library", "libraryOpen", cx)
            .child(
                div()
                    .debug_selector(|| "library-search".into())
                    .border_1()
                    .border_color(rgb(p.border))
                    .child(input),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_1()
                    .child(self.button("library-add", "Add selection", false).on_click(
                        cx.listener(|e, _, _, _| e.client.send("library_add", json!({}))),
                    ))
                    .child(
                        self.button("library-import", "Import library...", false)
                            .on_click(cx.listener(|e, _, _, cx| e.open("library_import", cx))),
                    )
                    .child(
                        self.button("library-export", "Export library...", false)
                            .on_click(cx.listener(|e, _, _, cx| e.export_library(cx))),
                    ),
            );
        if !self.library_state.selected.is_empty() {
            panel = panel.child(
                self.button("library-insert-selected", "Insert selected", true)
                    .debug_selector(|| "library-insert-selected".into())
                    .on_click(cx.listener(|e, _, w, cx| {
                        let ids = e.library_state.selected.iter().cloned().collect();
                        e.insert_library(ids, e.scene_center());
                        e.focus.focus(w, cx);
                    })),
            );
            panel = panel.child(
                self.button("library-remove-selected", "Remove selected", false)
                    .debug_selector(|| "library-remove-selected".into())
                    .on_click(cx.listener(|e, _, _, cx| {
                        e.dialog = Some(Dialog::DeleteLibrary(
                            e.library_state.selected.iter().cloned().collect(),
                        ));
                        cx.notify();
                    })),
            );
        }
        let mut items = div()
            .id("library-items")
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_2();
        for item in self.library_state.items.iter().filter(|item| {
            item["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .contains(&query)
                || item["elements"].as_array().is_some_and(|elements| {
                    elements.iter().any(|e| {
                        e["originalText"]
                            .as_str()
                            .unwrap_or("")
                            .to_lowercase()
                            .contains(&query)
                    })
                })
        }) {
            let Some(id) = item["id"].as_str() else {
                continue;
            };
            let selected = self.library_state.selected.contains(id);
            let preview = self.library_state.previews.get(id).cloned();
            let drag = LibraryDrag {
                ids: if selected {
                    self.library_state.selected.iter().cloned().collect()
                } else {
                    vec![id.to_owned()]
                },
                preview: preview.clone(),
            };
            let select_id = id.to_owned();
            let insert_id = id.to_owned();
            let remove_id = id.to_owned();
            items = items.child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .border_2()
                    .border_color(rgb(if selected { p.accent } else { p.border }))
                    .rounded_md()
                    .child(
                        div()
                            .id(format!("library-preview-{id}"))
                            .debug_selector({
                                let id = id.to_owned();
                                move || format!("library-preview-{id}")
                            })
                            .when_some(preview, |d, image| {
                                d.child(asset_panel::preview(image, 100.))
                            })
                            .on_click(cx.listener(move |e, _, _, cx| {
                                if !e.library_state.selected.remove(&select_id) {
                                    e.library_state.selected.insert(select_id.clone());
                                }
                                cx.notify();
                            }))
                            .on_drag(drag, |drag, _, _, cx| cx.new(|_| drag.clone())),
                    )
                    .child(item["name"].as_str().unwrap_or("Untitled").to_owned())
                    .child(
                        div()
                            .flex()
                            .gap_1()
                            .child(
                                self.button(format!("library-insert-{id}"), "Insert", false)
                                    .block_mouse_except_scroll()
                                    .on_click(cx.listener(move |e, _, w, cx| {
                                        e.insert_library(vec![insert_id.clone()], e.scene_center());
                                        e.focus.focus(w, cx);
                                    })),
                            )
                            .child(
                                self.button(format!("library-remove-{id}"), "Remove", false)
                                    .block_mouse_except_scroll()
                                    .on_click(cx.listener(move |e, _, _, cx| {
                                        e.dialog =
                                            Some(Dialog::DeleteLibrary(vec![remove_id.clone()]));
                                        cx.notify();
                                    })),
                            ),
                    ),
            );
        }
        self.viewport
            .observe(viewport::UiName::Sidebar, panel.child(items))
    }
    pub fn insert_library(&self, ids: Vec<String>, position: (f64, f64)) {
        self.client.send(
            "library_insert",
            json!({"ids":ids,"x":position.0,"y":position.1}),
        );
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
}
