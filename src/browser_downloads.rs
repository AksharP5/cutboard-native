use super::*;
use anyhow::{Context as _, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Requested,
    InProgress,
    Finished,
    Failed,
    Cancelled,
}

impl Status {
    fn terminal(self) -> bool {
        matches!(self, Self::Finished | Self::Failed | Self::Cancelled)
    }
    fn label(self) -> &'static str {
        match self {
            Self::Requested => "Choose where to save",
            Self::InProgress => "Downloading",
            Self::Finished => "Saved",
            Self::Failed => "Failed",
            Self::Cancelled => "Cancelled",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Download {
    pub id: String,
    pub uri: String,
    pub suggested_name: String,
    pub status: Status,
    pub destination: Option<String>,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    pub error: Option<String>,
}

impl Download {
    pub fn parse(value: Value) -> Result<Self> {
        let download: Self = serde_json::from_value(value)?;
        if download.id.len() != 36
            || !download.id.bytes().enumerate().all(|(index, byte)| {
                if matches!(index, 8 | 13 | 18 | 23) {
                    byte == b'-'
                } else {
                    byte.is_ascii_hexdigit()
                }
            })
            || download.uri.chars().count() > 4096
            || download.suggested_name.chars().count() > 255
            || download.suggested_name.contains('\0')
            || download
                .error
                .as_ref()
                .is_some_and(|error| error.chars().count() > 2048)
            || download.destination.as_ref().is_some_and(|path| {
                path.chars().count() > 4096
                    || path.contains('\0')
                    || !std::path::Path::new(path).is_absolute()
            })
        {
            bail!("Invalid browser download record");
        }
        Ok(download)
    }
}

pub(super) enum Request {
    List,
    Save,
    Cancel,
}

#[derive(Default)]
pub(super) struct State {
    entries: VecDeque<Download>,
    picker: Option<(u64, String)>,
    requests: HashMap<u64, Request>,
    pub open: bool,
}

impl State {
    pub fn clear(&mut self) {
        self.entries.clear();
        self.requests.clear();
        self.open = false;
        // An OS picker cannot be dismissed programmatically. Keep its slot until
        // it returns, even if its helper was replaced in the meantime.
    }
    pub fn receive(&mut self, download: Download) -> Result<bool> {
        if let Some(entry) = self
            .entries
            .iter_mut()
            .find(|entry| entry.id == download.id)
        {
            let terminal = download.status.terminal() && download.status != entry.status;
            *entry = download;
            return Ok(terminal);
        }
        if self.entries.len() == 80 {
            let index = self
                .entries
                .iter()
                .position(|entry| entry.status.terminal())
                .context("Browser sent more than 80 active download records")?;
            self.entries.remove(index);
        }
        if download.status == Status::Requested {
            self.open = true;
        }
        let terminal = download.status.terminal();
        self.entries.push_back(download);
        Ok(terminal)
    }
    pub fn rows(&self) -> impl DoubleEndedIterator<Item = &Download> {
        self.entries.iter()
    }
    pub fn requested(&self, id: &str) -> bool {
        self.entries
            .iter()
            .any(|entry| entry.id == id && entry.status == Status::Requested)
    }
    pub fn begin_picker(&mut self, epoch: u64, id: &str) -> Option<Download> {
        if self.picker.is_some() {
            return None;
        }
        let entry = self
            .entries
            .iter()
            .find(|entry| entry.id == id && entry.status == Status::Requested)?;
        self.picker = Some((epoch, entry.id.clone()));
        Some(entry.clone())
    }
    pub fn finish_picker(&mut self, epoch: u64, id: &str) -> bool {
        if self
            .picker
            .as_ref()
            .is_some_and(|(current_epoch, current_id)| *current_epoch == epoch && current_id == id)
        {
            self.picker = None;
            return true;
        }
        false
    }
    pub fn track(&mut self, id: u64, request: Request) {
        self.requests.insert(id, request);
    }
    pub fn complete(&mut self, id: u64) -> Option<Request> {
        self.requests.remove(&id)
    }
}

impl Editor {
    pub(super) fn receive_download(&mut self, download: Download) -> Result<()> {
        if self.browser_downloads.receive(download.clone())? {
            self.status = match download.status {
                Status::Finished => "Download saved",
                Status::Failed => "Download failed",
                Status::Cancelled => "Download cancelled",
                _ => unreachable!("Only terminal downloads change the footer"),
            }
            .into();
            if let Some(error) = download.error {
                self.error = Some(format!("Download failed: {error}"));
            }
        }
        Ok(())
    }

    pub(super) fn download_result(
        &mut self,
        request: Request,
        result: std::result::Result<Value, Value>,
    ) -> Result<()> {
        match result {
            Ok(value) => {
                if matches!(request, Request::List) {
                    let downloads = value["downloads"]
                        .as_array()
                        .filter(|downloads| downloads.len() <= 80)
                        .context("Invalid browser download list")?;
                    for download in downloads {
                        self.receive_download(Download::parse(download.clone())?)?;
                    }
                } else {
                    self.receive_download(Download::parse(value["download"].clone())?)?;
                }
            }
            Err(error) => {
                if matches!(
                    error["code"].as_str(),
                    Some("DOWNLOAD_DECIDED" | "DOWNLOAD_TERMINAL" | "NOT_FOUND")
                ) {
                    return Ok(());
                }
                if error["code"] == "FILE_EXISTS" {
                    self.browser_downloads.open = true;
                    if matches!(request, Request::Save) {
                        self.status = "Choose another download filename".into();
                    }
                }
                bail!(
                    "{}",
                    error["message"]
                        .as_str()
                        .unwrap_or("Browser download failed")
                );
            }
        }
        Ok(())
    }

    fn send_download(&mut self, method: &str, params: Value, request: Request) {
        let sent = self
            .browser
            .as_ref()
            .filter(|browser| browser.ready)
            .context("The embedded browser is unavailable")
            .and_then(|browser| browser.client.send(method, params));
        match sent {
            Ok(id) => self.browser_downloads.track(id, request),
            Err(error) => self.error = Some(format!("Download failed: {error:#}")),
        }
    }

    pub(super) fn prompt_download(&mut self, id: &str, cx: &mut Context<Self>) {
        if !self.browser.as_ref().is_some_and(|browser| browser.ready) {
            self.error = Some("The embedded browser is unavailable".into());
            return;
        }
        let epoch = self.browser_epoch;
        let Some(download) = self.browser_downloads.begin_picker(epoch, id) else {
            return;
        };
        let directory = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_default();
        // Treat the server-supplied name as a filename suggestion, never a path.
        let name = std::path::Path::new(&download.suggested_name)
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or("download");
        let prompt = cx.prompt_for_new_path(&directory, Some(name));
        cx.spawn(async move |editor, cx| {
            let answer = prompt.await;
            let _ = editor.update(cx, |editor, cx| {
                if !editor.browser_downloads.finish_picker(epoch, &download.id) {
                    return;
                }
                if editor.browser_epoch == epoch && editor.browser_downloads.requested(&download.id)
                {
                    match answer {
                        Ok(Ok(Some(path))) => editor.send_download(
                            "download_save",
                            json!({"downloadId":download.id,"path":path}),
                            Request::Save,
                        ),
                        Ok(Ok(None)) => editor.send_download(
                            "download_cancel",
                            json!({"downloadId":download.id}),
                            Request::Cancel,
                        ),
                        Ok(Err(error)) => {
                            editor.error =
                                Some(format!("Could not choose a download path: {error}"))
                        }
                        Err(error) => {
                            editor.error =
                                Some(format!("Download picker closed unexpectedly: {error}"))
                        }
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn downloads_panel(&self, cx: &mut Context<Self>) -> gpui::Stateful<gpui::Div> {
        let p = self.palette();
        let mut panel = div()
            .id("browser-downloads")
            .debug_selector(|| "browser-downloads".into())
            .absolute()
            .right_4()
            .bottom(px(60.))
            .w(px(360.))
            .max_w_full()
            .max_h(px(320.))
            .occlude()
            .overflow_y_scroll()
            .p_3()
            .flex()
            .flex_col()
            .gap_3()
            .bg(rgb(p.panel))
            .border_1()
            .border_color(rgb(p.border))
            .rounded_lg();
        panel = panel.child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child("Downloads")
                .child(
                    self.button("close-downloads", "Close", false)
                        .block_mouse_except_scroll()
                        .on_click(cx.listener(|editor, _, _, cx| {
                            editor.browser_downloads.open = false;
                            cx.notify();
                        })),
                ),
        );
        for download in self.browser_downloads.rows().rev() {
            let id = download.id.clone();
            let mut row = div()
                .flex()
                .flex_col()
                .min_w_0()
                .flex_shrink_0()
                .gap_1()
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .child(download.suggested_name.clone()),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .text_color(rgb(p.muted))
                        .child(download.status.label()),
                );
            if let Some(error) = &download.error {
                row = row.child(div().min_w_0().truncate().child(error.clone()));
            }
            let mut actions = div().flex().gap_2();
            if download.status == Status::Requested {
                actions = actions.child(
                    self.button(format!("download-save-{id}"), "Save", false)
                        .block_mouse_except_scroll()
                        .when(self.browser_downloads.picker.is_some(), |button| {
                            button.opacity(0.4)
                        })
                        .debug_selector(|| "download-save".into())
                        .on_click(cx.listener(move |editor, _, _, cx| {
                            editor.prompt_download(&id, cx);
                            cx.notify();
                        })),
                );
            }
            if matches!(download.status, Status::Requested | Status::InProgress) {
                let id = download.id.clone();
                actions = actions.child(
                    self.button(format!("download-cancel-{id}"), "Cancel", false)
                        .block_mouse_except_scroll()
                        .debug_selector(|| "download-cancel".into())
                        .on_click(cx.listener(move |editor, _, _, cx| {
                            editor.send_download(
                                "download_cancel",
                                json!({"downloadId":id}),
                                Request::Cancel,
                            );
                            cx.notify();
                        })),
                );
            }
            panel = panel.child(row.child(actions));
        }
        panel
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn download(id: &str, status: Status) -> Download {
        Download::parse(json!({"id":id,"uri":"blob:local","suggestedName":"data.bin","status":status,"destination":null,"receivedBytes":0,"totalBytes":null,"error":null})).unwrap()
    }
    #[test]
    fn picker_decisions_require_current_request_and_retain_old_epoch_slot() {
        let a = "11111111-1111-4111-8111-111111111111";
        let b = "22222222-2222-4222-8222-222222222222";
        let mut state = State::default();
        state.receive(download(a, Status::Requested)).unwrap();
        state.receive(download(b, Status::Requested)).unwrap();
        assert!(state.open);
        assert_eq!(state.begin_picker(1, a).unwrap().id, a);
        state.receive(download(a, Status::InProgress)).unwrap();
        assert!(state.begin_picker(1, b).is_none());
        assert!(state.finish_picker(1, a));
        assert!(
            !state.requested(a),
            "A late picker cancel must not cancel an agent's transfer"
        );
        assert!(state.begin_picker(1, a).is_none());
        assert_eq!(state.begin_picker(1, b).unwrap().id, b);
        state.clear();
        state.receive(download(a, Status::Requested)).unwrap();
        assert!(
            state.begin_picker(2, a).is_none(),
            "Keep one OS picker even across restart"
        );
        assert!(!state.finish_picker(2, b));
        assert!(state.finish_picker(1, b));
        assert_eq!(state.begin_picker(2, a).unwrap().id, a);
        assert!(state.finish_picker(2, a));
        state.open = false;
        state.receive(download(a, Status::Requested)).unwrap();
        assert!(!state.open, "Progress does not reopen the popover");
    }
}
