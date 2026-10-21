use super::*;
use std::path::Path;

#[derive(serde::Deserialize)]
pub(super) struct Page {
    name: String,
    path: PathBuf,
}

#[derive(serde::Deserialize)]
pub(super) struct Project {
    path: PathBuf,
    pages: Vec<Page>,
}

#[derive(Default)]
pub(super) struct State {
    pub open: bool,
    pub busy: bool,
    project: Option<Project>,
    request: u64,
}

impl Editor {
    fn project_directory(&self) -> PathBuf {
        self.projects
            .project
            .as_ref()
            .map(|project| project.path.clone())
            .or_else(|| {
                self.snapshot
                    .as_ref()?
                    .file_path
                    .as_ref()
                    .and_then(|path| PathBuf::from(path).parent().map(Path::to_owned))
            })
            .unwrap_or_else(|| {
                std::env::var_os("HOME")
                    .map(PathBuf::from)
                    .unwrap_or_default()
            })
    }

    fn project_command(&mut self, method: &str, path: &Path, cx: &mut Context<Self>) {
        self.projects.request = self.projects.request.wrapping_add(1);
        self.projects.busy = true;
        self.client
            .send_with_context(method, json!({"path":path}), self.projects.request);
        cx.notify();
    }

    pub(super) fn toggle_pages(&mut self, cx: &mut Context<Self>) {
        self.projects.open = !self.projects.open;
        self.menu = false;
        if self.projects.open && !self.projects.busy {
            self.project_command("project_list", &self.project_directory(), cx);
        }
        cx.notify();
    }

    pub(super) fn prompt_project(&mut self, create: bool, cx: &mut Context<Self>) {
        self.menu = false;
        if self.projects.busy {
            return;
        }
        if create {
            let directory = self.project_directory();
            let prompt = cx.prompt_for_new_path(&directory, Some("New project"));
            cx.spawn(async move |editor, cx| match prompt.await {
                Ok(Ok(Some(path))) => {
                    let _ = editor.update(cx, |editor, cx| {
                        editor.request_pending(PendingAction::NewProject(path), cx);
                    });
                }
                Ok(Err(error)) => {
                    let _ = editor.update(cx, |editor, cx| {
                        editor.error = Some(error.to_string());
                        cx.notify();
                    });
                }
                _ => {}
            })
            .detach();
            return;
        }
        let prompt = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Open project".into()),
        });
        cx.spawn(async move |editor, cx| match prompt.await {
            Ok(Ok(Some(paths))) => {
                if let Some(path) = paths.first() {
                    let _ = editor.update(cx, |editor, cx| {
                        editor.projects.open = true;
                        editor.project_command("project_list", path, cx);
                    });
                }
            }
            Ok(Err(error)) => {
                let _ = editor.update(cx, |editor, cx| {
                    editor.error = Some(error.to_string());
                    cx.notify();
                });
            }
            _ => {}
        })
        .detach();
    }

    pub(super) fn prompt_page(&mut self, cx: &mut Context<Self>) {
        if self.projects.busy {
            return;
        }
        self.menu = false;
        let directory = self.project_directory();
        let prompt = cx.prompt_for_new_path(&directory, Some("Untitled.excalidraw"));
        cx.spawn(async move |editor, cx| match prompt.await {
            Ok(Ok(Some(mut path))) => {
                if !path
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("excalidraw"))
                {
                    let mut name = path.file_name().unwrap_or_default().to_os_string();
                    name.push(".excalidraw");
                    path.set_file_name(name);
                }
                let _ = editor.update(cx, |editor, cx| {
                    editor.request_pending(PendingAction::NewPage(path), cx);
                });
            }
            Ok(Err(error)) => {
                let _ = editor.update(cx, |editor, cx| {
                    editor.error = Some(error.to_string());
                    cx.notify();
                });
            }
            _ => {}
        })
        .detach();
    }

    pub(super) fn create_project(&mut self, path: &Path, cx: &mut Context<Self>) {
        self.project_command("project_create", path, cx);
    }

    pub(super) fn create_page(&mut self, path: &Path, cx: &mut Context<Self>) {
        self.project_command("page_create", path, cx);
    }

    pub(super) fn project_result(
        &mut self,
        method: &str,
        value: Value,
        context: Option<u64>,
        cx: &mut Context<Self>,
    ) {
        if context != Some(self.projects.request) {
            return;
        }
        self.projects.busy = false;
        match method {
            "project_list" => match serde_json::from_value::<Project>(value) {
                Ok(project) => self.projects.project = Some(project),
                Err(error) => self.error = Some(format!("Cannot read project: {error}")),
            },
            "project_create" | "page_create" => {
                let Some(path) = value["path"].as_str().map(PathBuf::from) else {
                    self.error = Some("The project command returned no path".into());
                    cx.notify();
                    return;
                };
                if method == "project_create" {
                    self.projects.project = Some(Project {
                        path: path.clone(),
                        pages: vec![],
                    });
                    self.project_command("page_create", &path.join("Untitled.excalidraw"), cx);
                } else {
                    self.projects.open = false;
                    self.request_pending(PendingAction::Open(path), cx);
                }
            }
            _ => {}
        }
        cx.notify();
    }

    pub(super) fn project_error(&mut self, context: Option<u64>) {
        if context == Some(self.projects.request) {
            self.projects.busy = false;
        }
    }

    pub(super) fn project_panel(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> gpui::Stateful<gpui::Div> {
        let palette = self.palette();
        let current = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.file_path.as_deref());
        let title = self
            .projects
            .project
            .as_ref()
            .and_then(|project| project.path.file_name())
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Pages".into());
        let mut panel = div()
            .id("project-panel")
            .debug_selector(|| "project-panel".into())
            .absolute()
            .left_4()
            .top(px(62.))
            .w(px(260.).min((window.viewport_size().width - px(32.)).max(px(1.))))
            .max_h((window.viewport_size().height - px(142.)).max(px(1.)))
            .occlude()
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_1()
            .p_2()
            .bg(rgb(palette.panel))
            .border_1()
            .border_color(rgb(palette.border))
            .rounded_lg()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(div().flex_1().min_w_0().text_ellipsis().child(title))
                    .child(
                        self.button("close-project", "Close", false)
                            .block_mouse_except_scroll()
                            .on_click(cx.listener(|editor, _, _, cx| {
                                editor.projects.open = false;
                                cx.notify();
                            })),
                    ),
            );
        if self.projects.busy {
            panel = panel.child(div().p_2().text_size(px(12.)).child("Loading"));
        }
        if let Some(project) = &self.projects.project {
            if project.pages.is_empty() && !self.projects.busy {
                panel = panel.child(div().p_2().text_size(px(12.)).child("No pages yet"));
            }
            for (index, page) in project.pages.iter().enumerate() {
                let path = page.path.clone();
                let selected = current.is_some_and(|file| Path::new(file) == path);
                let name = Path::new(&page.name)
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                panel = panel.child(
                    self.button(
                        gpui::ElementId::Name(format!("page:{}", path.display()).into()),
                        name,
                        selected,
                    )
                    .block_mouse_except_scroll()
                    .debug_selector(move || format!("project-page:{index}"))
                    .on_click(cx.listener(move |editor, _, _, cx| {
                        if editor.projects.busy {
                            return;
                        }
                        editor.projects.open = false;
                        if !selected {
                            editor.request_pending(PendingAction::Open(path.clone()), cx);
                        }
                        cx.notify();
                    })),
                );
            }
        }
        panel.child(
            div()
                .mt_2()
                .border_t_1()
                .border_color(rgb(palette.border))
                .pt_2()
                .flex()
                .flex_col()
                .child(
                    self.button("new-page", "New page", false)
                        .block_mouse_except_scroll()
                        .debug_selector(|| "new-page".into())
                        .on_click(cx.listener(|editor, _, _, cx| editor.prompt_page(cx))),
                )
                .child(
                    self.button("open-project", "Open project...", false)
                        .block_mouse_except_scroll()
                        .debug_selector(|| "open-project".into())
                        .on_click(cx.listener(|editor, _, _, cx| editor.prompt_project(false, cx))),
                )
                .child(
                    self.button("new-project", "New project...", false)
                        .block_mouse_except_scroll()
                        .debug_selector(|| "new-project".into())
                        .on_click(cx.listener(|editor, _, _, cx| editor.prompt_project(true, cx))),
                ),
        )
    }
}
