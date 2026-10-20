use super::*;
use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;
use std::collections::HashMap;

type Rgba = [f64; 4];

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Record {
    pub id: String,
    pub popup_id: Option<String>,
    pub rgba: Rgba,
}
impl Record {
    fn validate(&self) -> Result<()> {
        ensure!(
            browser_popups::valid_id(&self.id)
                && self
                    .popup_id
                    .as_deref()
                    .is_none_or(browser_popups::valid_id),
            "Invalid browser color request ID"
        );
        ensure!(
            self.rgba
                .iter()
                .all(|value| value.is_finite() && (0.0..=1.0).contains(value)),
            "Invalid browser color channels"
        );
        Ok(())
    }
}

pub(super) fn parse_records(value: Value) -> Result<Vec<Record>> {
    let records: Vec<Record> = serde_json::from_value(value)?;
    ensure!(records.len() <= 9, "Too many browser color requests");
    for (index, record) in records.iter().enumerate() {
        record.validate()?;
        ensure!(
            !records[..index]
                .iter()
                .any(|previous| previous.id == record.id || previous.popup_id == record.popup_id),
            "Duplicate browser color request owner"
        );
    }
    Ok(records)
}

fn hex(rgba: Rgba) -> String {
    let bytes = rgba.map(|value| (value * 255.).round() as u8);
    format!(
        "#{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3]
    )
}

fn rgba(hex: &str) -> Result<Rgba> {
    ensure!(
        matches!(hex.len(), 7 | 9)
            && hex.starts_with('#')
            && hex[1..].bytes().all(|byte| byte.is_ascii_hexdigit()),
        "Invalid color picker value"
    );
    let mut rgba = [1.; 4];
    for (index, pair) in hex.as_bytes()[1..].as_chunks::<2>().0.iter().enumerate() {
        rgba[index] = u8::from_str_radix(std::str::from_utf8(pair)?, 16)? as f64 / 255.;
    }
    Ok(rgba)
}

pub(super) struct Open {
    epoch: u64,
    record: Record,
    picker: gpui::Entity<color_picker::ColorPicker>,
    latest_preview: Option<Rgba>,
    buttons: [gpui::FocusHandle; 2],
}

pub(super) enum Request {
    List,
    Preview { id: String },
    Terminal { id: String, finish: bool },
}

enum Decision {
    Finish(Option<Rgba>),
    Cancel,
}

#[derive(Default)]
pub(super) struct State {
    records: Vec<Record>,
    requests: HashMap<u64, Request>,
}
impl State {
    pub fn replace(&mut self, records: Vec<Record>) {
        self.records = records;
    }
    pub fn clear(&mut self) {
        self.records.clear();
        self.requests.clear();
    }
    pub fn track_list(&mut self, id: u64) {
        self.requests.insert(id, Request::List);
    }
    pub fn complete(&mut self, id: u64) -> Option<Request> {
        self.requests.remove(&id)
    }
    fn contains(&self, id: &str) -> bool {
        self.records.iter().any(|record| record.id == id)
    }
    fn terminal_pending(&self, id: &str) -> bool {
        self.requests.values().any(
            |request| matches!(request, Request::Terminal { id: current, .. } if current == id),
        )
    }
    fn preview_pending(&self, id: &str) -> bool {
        self.requests
            .values()
            .any(|request| matches!(request, Request::Preview { id: current } if current == id))
    }
}

impl Editor {
    pub(super) fn sync_browser_color_chooser(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if matches!(&self.dialog, Some(Dialog::BrowserColor(open)) if open.epoch != self.browser_epoch || !self.browser_color_chooser.contains(&open.record.id))
        {
            self.dialog = None;
            self.focus.focus(window, cx);
        }
        if let Some(Dialog::BrowserColor(open)) = &mut self.dialog {
            if let Some(record) = self
                .browser_color_chooser
                .records
                .iter()
                .find(|record| record.id == open.record.id)
                && record.rgba != open.record.rgba
            {
                if matches!(open.picker.read(cx).edited_color(cx), Ok(None)) {
                    let color = hex(record.rgba);
                    if let Err(error) = open
                        .picker
                        .update(cx, |picker, cx| picker.set_color(&color, window, cx))
                    {
                        self.error = Some(error.to_string());
                    }
                }
                open.record = record.clone();
            }
        } else if self.browser_modal_idle()
            && let Some(record) = self.browser_color_chooser.records.first().cloned()
        {
            let dark = self
                .snapshot
                .as_ref()
                .is_some_and(|state| state.ui["theme"] == "dark");
            match color_picker::ColorPicker::create_browser(&hex(record.rgba), dark, cx) {
                Ok(picker) => {
                    let epoch = self.browser_epoch;
                    let id = record.id.clone();
                    cx.subscribe(
                        &picker,
                        move |editor, _, event: &color_picker::ColorPickerEvent, cx| {
                            match event {
                                color_picker::ColorPickerEvent::ColorChanged(color) => {
                                    editor.preview_browser_color(epoch, &id, color, cx)
                                }
                                color_picker::ColorPickerEvent::Submit => {
                                    editor.pending_submit = Some(Submit::BrowserColor {
                                        epoch,
                                        id: id.clone(),
                                    })
                                }
                                color_picker::ColorPickerEvent::EyedropperRequested => {}
                            }
                            cx.notify();
                        },
                    )
                    .detach();
                    picker.focus_handle(cx).focus(window, cx);
                    self.menu = false;
                    self.more_tools = false;
                    self.context_menu = None;
                    self.dialog = Some(Dialog::BrowserColor(Open {
                        epoch,
                        record,
                        picker,
                        latest_preview: None,
                        buttons: std::array::from_fn(|_| cx.focus_handle()),
                    }));
                }
                Err(error) => self.error = Some(error.to_string()),
            }
        }
        self.flush_browser_color_preview(cx);
    }

    fn preview_browser_color(&mut self, epoch: u64, id: &str, color: &str, cx: &mut Context<Self>) {
        if epoch != self.browser_epoch
            || !self.browser_color_chooser.contains(id)
            || self.browser_color_chooser.terminal_pending(id)
        {
            return;
        }
        if let Some(Dialog::BrowserColor(open)) = &mut self.dialog
            && open.epoch == epoch
            && open.record.id == id
        {
            match rgba(color) {
                Ok(rgba) => open.latest_preview = Some(rgba),
                Err(error) => self.error = Some(error.to_string()),
            }
            cx.notify();
        }
    }

    fn flush_browser_color_preview(&mut self, cx: &mut Context<Self>) {
        let Some(Dialog::BrowserColor(open)) = &mut self.dialog else {
            return;
        };
        let id = &open.record.id;
        if open.epoch != self.browser_epoch
            || !self.browser_color_chooser.contains(id)
            || self.browser_color_chooser.preview_pending(id)
            || self.browser_color_chooser.terminal_pending(id)
        {
            return;
        }
        let Some(rgba) = open.latest_preview.take() else {
            return;
        };
        match self
            .browser
            .as_ref()
            .filter(|browser| browser.ready)
            .context("The embedded browser is unavailable")
            .and_then(|browser| {
                browser
                    .client
                    .send("color_chooser_set", json!({"chooserId":id,"rgba":rgba}))
            }) {
            Ok(request) => {
                self.browser_color_chooser
                    .requests
                    .insert(request, Request::Preview { id: id.clone() });
            }
            Err(error) => self.error = Some(format!("Could not preview browser color: {error:#}")),
        }
        cx.notify();
    }

    pub(super) fn finish_browser_color(&mut self, epoch: u64, id: &str, cx: &mut Context<Self>) {
        let Some(Dialog::BrowserColor(open)) = &self.dialog else {
            return;
        };
        if open.epoch != epoch || open.record.id != id {
            return;
        }
        let color = open
            .picker
            .read(cx)
            .edited_color(cx)
            .and_then(|color| color.map(|color| rgba(&color)).transpose());
        match color {
            Ok(color) => self.decide_browser_color(epoch, id, Decision::Finish(color), cx),
            Err(error) => {
                self.error = Some(error.to_string());
                cx.notify();
            }
        }
    }

    fn decide_browser_color(
        &mut self,
        epoch: u64,
        id: &str,
        decision: Decision,
        cx: &mut Context<Self>,
    ) {
        if epoch != self.browser_epoch
            || !self.browser_color_chooser.contains(id)
            || self.browser_color_chooser.terminal_pending(id)
        {
            return;
        }
        let mut params = json!({"chooserId":id});
        let finish = matches!(decision, Decision::Finish(_));
        if let Decision::Finish(Some(rgba)) = decision {
            params["rgba"] = json!(rgba);
        }
        let method = if finish {
            "color_chooser_finish"
        } else {
            "color_chooser_cancel"
        };
        match self
            .browser
            .as_ref()
            .filter(|browser| browser.ready)
            .context("The embedded browser is unavailable")
            .and_then(|browser| browser.client.send(method, params))
        {
            Ok(request) => {
                self.browser_color_chooser.requests.insert(
                    request,
                    Request::Terminal {
                        id: id.to_owned(),
                        finish,
                    },
                );
                if let Some(Dialog::BrowserColor(open)) = &mut self.dialog {
                    open.latest_preview = None;
                }
            }
            Err(error) => {
                self.error = Some(format!("Could not answer browser color request: {error:#}"))
            }
        }
        cx.notify();
    }

    pub(super) fn browser_color_chooser_result(
        &mut self,
        request: Request,
        result: std::result::Result<Value, Value>,
    ) -> Result<()> {
        match request {
            Request::List => self.browser_color_chooser.replace(parse_records(
                result.map_err(|error| anyhow::anyhow!("{error}"))?["choosers"].clone(),
            )?),
            Request::Preview { id } => match result {
                Ok(value) => {
                    let record: Record = serde_json::from_value(value["chooser"].clone())?;
                    record.validate()?;
                    ensure!(
                        record.id == id,
                        "Invalid browser color preview acknowledgement"
                    );
                    if let Some(current) = self
                        .browser_color_chooser
                        .records
                        .iter_mut()
                        .find(|record| record.id == id)
                    {
                        ensure!(
                            current.popup_id == record.popup_id,
                            "Browser color request changed its page"
                        );
                        *current = record;
                    }
                }
                Err(error) if error["code"] == "NOT_FOUND" => self
                    .browser_color_chooser
                    .records
                    .retain(|record| record.id != id),
                Err(error) => return Err(anyhow::anyhow!("{error}")),
            },
            Request::Terminal { id, finish } => match result {
                Ok(value) => {
                    ensure!(
                        value[if finish { "finished" } else { "cancelled" }] == true
                            && value["chooserId"] == id,
                        "Invalid browser color request acknowledgement"
                    );
                    self.browser_color_chooser
                        .records
                        .retain(|record| record.id != id);
                }
                Err(error) if error["code"] == "NOT_FOUND" => self
                    .browser_color_chooser
                    .records
                    .retain(|record| record.id != id),
                Err(error) => return Err(anyhow::anyhow!("{error}")),
            },
        }
        Ok(())
    }

    pub(super) fn browser_color_chooser_panel(
        &self,
        open: &Open,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let p = self.palette();
        let epoch = open.epoch;
        let id = open.record.id.clone();
        let pending = self.browser_color_chooser.terminal_pending(&id);
        let valid = open.picker.read(cx).edited_color(cx).is_ok();
        let owner = open
            .record
            .popup_id
            .as_ref()
            .and_then(|id| {
                self.browser
                    .as_ref()?
                    .popups
                    .records
                    .iter()
                    .find(|page| &page.id == id)
            })
            .map(|page| {
                if page.title.is_empty() {
                    page.uri.clone()
                } else {
                    page.title.clone()
                }
            })
            .unwrap_or_else(|| {
                if open.record.popup_id.is_some() {
                    "Related page"
                } else {
                    "Canvas content"
                }
                .into()
            });
        let cancel = id.clone();
        let cancel_key = id.clone();
        let choose = id.clone();
        let choose_key = id.clone();
        let focus = open
            .picker
            .read(cx)
            .control_focus_handles(cx)
            .into_iter()
            .chain(open.buttons.iter().cloned())
            .collect::<Vec<_>>();
        div()
            .absolute()
            .inset_0()
            .occlude()
            .flex()
            .items_center()
            .justify_center()
            .bg(gpui::rgba(0x00000044))
            .child(
                div()
                    .id("browser-color-chooser")
                    .debug_selector(|| "browser-color-chooser".into())
                    .w(px(380.))
                    .max_w((window.viewport_size().width - px(32.)).max(px(1.)))
                    .max_h((window.viewport_size().height - px(32.)).max(px(1.)))
                    .p_5()
                    .bg(rgb(p.panel))
                    .border_1()
                    .border_color(rgb(p.border))
                    .rounded_lg()
                    .flex()
                    .flex_col()
                    .gap_3()
                    .child("Page color")
                    .child(div().min_w_0().text_ellipsis().child(owner))
                    .child(
                        div()
                            .id("browser-color-body")
                            .min_h_0()
                            .overflow_y_scroll()
                            .child(open.picker.clone()),
                    )
                    .when(pending, |body| body.child("Waiting for the browser"))
                    .when_some(self.error.clone(), |body, error| body.child(error))
                    .child(
                        div()
                            .flex_shrink_0()
                            .flex()
                            .justify_end()
                            .gap_2()
                            .child(
                                self.button("browser-color-cancel", "Cancel", false)
                                    .track_focus(&open.buttons[0])
                                    .debug_selector(|| "browser-color-cancel".into())
                                    .when(pending, |button| button.opacity(0.4))
                                    .on_click(cx.listener(move |editor, _, _, cx| {
                                        editor.decide_browser_color(
                                            epoch,
                                            &cancel,
                                            Decision::Cancel,
                                            cx,
                                        )
                                    }))
                                    .on_key_down(cx.listener(
                                        move |editor, event: &KeyDownEvent, _, cx| {
                                            if matches!(
                                                event.keystroke.key.as_str(),
                                                "enter" | "space"
                                            ) {
                                                editor.decide_browser_color(
                                                    epoch,
                                                    &cancel_key,
                                                    Decision::Cancel,
                                                    cx,
                                                );
                                                cx.stop_propagation();
                                            }
                                        },
                                    )),
                            )
                            .child(
                                self.button("browser-color-choose", "Choose", true)
                                    .track_focus(&open.buttons[1])
                                    .debug_selector(|| "browser-color-choose".into())
                                    .when(pending || !valid, |button| button.opacity(0.4))
                                    .on_click(cx.listener(move |editor, _, _, cx| {
                                        editor.finish_browser_color(epoch, &choose, cx)
                                    }))
                                    .on_key_down(cx.listener(
                                        move |editor, event: &KeyDownEvent, _, cx| {
                                            if matches!(
                                                event.keystroke.key.as_str(),
                                                "enter" | "space"
                                            ) {
                                                editor.finish_browser_color(epoch, &choose_key, cx);
                                                cx.stop_propagation();
                                            }
                                        },
                                    )),
                            ),
                    )
                    .on_key_down(
                        cx.listener(move |editor, event: &KeyDownEvent, window, cx| {
                            match event.keystroke.key.as_str() {
                                "escape" => {
                                    editor.decide_browser_color(epoch, &id, Decision::Cancel, cx)
                                }
                                "enter" => editor.finish_browser_color(epoch, &id, cx),
                                "tab" => {
                                    browser_dialogs::cycle_focus(
                                        &focus,
                                        event.keystroke.modifiers.shift,
                                        window,
                                        cx,
                                    );
                                }
                                _ => return,
                            }
                            cx.stop_propagation();
                        }),
                    ),
            )
    }
}

#[cfg(test)]
#[path = "browser_color_tests.rs"]
mod tests;
