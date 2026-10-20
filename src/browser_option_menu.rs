use super::*;
use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;
use std::{collections::HashMap, sync::Arc, time::Instant};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Item {
    pub index: usize,
    pub label: String,
    pub tooltip: Option<String>,
    pub enabled: bool,
    pub selected: bool,
    pub group_label: bool,
    pub group_child: bool,
}
impl Item {
    fn selectable(&self) -> bool {
        self.enabled && !self.group_label
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Record {
    pub id: String,
    pub popup_id: Option<String>,
    pub items: Vec<Item>,
}

pub(super) fn parse_records(value: Value) -> Result<Vec<Record>> {
    let records: Vec<Record> = serde_json::from_value(value)?;
    ensure!(records.len() <= 9, "Too many browser option menus");
    for (index, record) in records.iter().enumerate() {
        ensure!(
            browser_popups::valid_id(&record.id)
                && record
                    .popup_id
                    .as_deref()
                    .is_none_or(browser_popups::valid_id),
            "Invalid browser option menu ID"
        );
        ensure!(
            !records[..index]
                .iter()
                .any(|previous| previous.id == record.id || previous.popup_id == record.popup_id),
            "Duplicate browser option menu owner"
        );
        ensure!(record.items.len() <= 4096, "Too many browser options");
        ensure!(
            record
                .items
                .iter()
                .enumerate()
                .all(|(index, item)| item.index == index),
            "Browser option indices must retain their native order"
        );
        ensure!(
            record
                .items
                .iter()
                .map(|item| item.label.len() + item.tooltip.as_ref().map_or(0, String::len))
                .sum::<usize>()
                <= 256 * 1024,
            "Browser option text is too large"
        );
    }
    Ok(records)
}

pub(super) struct Open {
    epoch: u64,
    record: Arc<Record>,
    focus: FocusHandle,
    buttons: [FocusHandle; 2],
    highlight: Option<usize>,
    scroll: gpui::UniformListScrollHandle,
    search: String,
    typed_at: Option<Instant>,
}

pub(super) enum Request {
    List,
    Decision { id: String, index: Option<usize> },
}

#[derive(Default)]
pub(super) struct State {
    records: Vec<Arc<Record>>,
    requests: HashMap<u64, Request>,
}
impl State {
    pub fn replace(&mut self, records: Vec<Record>) {
        self.records = records.into_iter().map(Arc::new).collect();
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
    fn pending(&self, id: &str) -> bool {
        self.requests.values().any(
            |request| matches!(request, Request::Decision { id: current, .. } if current == id),
        )
    }
}

fn next_option(items: &[Item], current: Option<usize>, key: &str) -> Option<usize> {
    let first = || items.iter().position(Item::selectable);
    let last = || items.iter().rposition(Item::selectable);
    match key {
        "home" => first(),
        "end" => last(),
        "up" => current
            .and_then(|current| items[..current].iter().rposition(Item::selectable))
            .or(current)
            .or_else(last),
        "down" => current
            .and_then(|current| {
                items
                    .iter()
                    .skip(current + 1)
                    .find(|item| item.selectable())
                    .map(|item| item.index)
            })
            .or(current)
            .or_else(first),
        _ => current,
    }
}

fn matching_option(
    items: &[Item],
    current: Option<usize>,
    prefix: &str,
    cycle: bool,
) -> Option<usize> {
    let start = current.map_or(0, |index| index + usize::from(cycle));
    (start..items.len())
        .chain(0..start.min(items.len()))
        .find(|&index| {
            items[index].selectable() && items[index].label.to_lowercase().starts_with(prefix)
        })
}

impl Editor {
    pub(super) fn sync_browser_option_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(&self.dialog, Some(Dialog::BrowserOptions(open)) if open.epoch != self.browser_epoch || !self.browser_option_menu.contains(&open.record.id))
        {
            self.dialog = None;
            self.focus.focus(window, cx);
        }
        if !self.browser_modal_idle() {
            return;
        }
        let Some(record) = self.browser_option_menu.records.first().cloned() else {
            return;
        };
        let highlight = record
            .items
            .iter()
            .position(|item| item.selected && item.selectable())
            .or_else(|| next_option(&record.items, None, "home"));
        let scroll = gpui::UniformListScrollHandle::new();
        if let Some(index) = highlight {
            scroll.scroll_to_item(index, gpui::ScrollStrategy::Nearest);
        }
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        self.menu = false;
        self.more_tools = false;
        self.context_menu = None;
        self.dialog = Some(Dialog::BrowserOptions(Open {
            epoch: self.browser_epoch,
            record,
            focus,
            buttons: std::array::from_fn(|_| cx.focus_handle()),
            highlight,
            scroll,
            search: String::new(),
            typed_at: None,
        }));
    }

    fn decide_browser_option(
        &mut self,
        epoch: u64,
        id: &str,
        index: Option<usize>,
        cx: &mut Context<Self>,
    ) {
        if epoch != self.browser_epoch || self.browser_option_menu.pending(id) {
            return;
        }
        let Some(record) = self
            .browser_option_menu
            .records
            .iter()
            .find(|record| record.id == id)
        else {
            return;
        };
        if index.is_some_and(|index| !record.items.get(index).is_some_and(Item::selectable)) {
            return;
        }
        let (method, params) = match index {
            Some(index) => ("option_menu_select", json!({"menuId":id,"index":index})),
            None => ("option_menu_cancel", json!({"menuId":id})),
        };
        match self
            .browser
            .as_ref()
            .filter(|browser| browser.ready)
            .context("The embedded browser is unavailable")
            .and_then(|browser| browser.client.send(method, params))
        {
            Ok(request) => {
                self.browser_option_menu.requests.insert(
                    request,
                    Request::Decision {
                        id: id.to_owned(),
                        index,
                    },
                );
            }
            Err(error) => {
                self.error = Some(format!("Could not answer browser option menu: {error:#}"))
            }
        }
        cx.notify();
    }

    pub(super) fn browser_option_menu_result(
        &mut self,
        request: Request,
        result: std::result::Result<Value, Value>,
    ) -> Result<()> {
        match request {
            Request::List => self.browser_option_menu.replace(parse_records(
                result.map_err(|error| anyhow::anyhow!("{error}"))?["menus"].clone(),
            )?),
            Request::Decision { id, index } => match result {
                Ok(value) => {
                    ensure!(
                        value[if index.is_some() {
                            "submitted"
                        } else {
                            "cancelled"
                        }] == true
                            && value["menuId"] == id
                            && index.is_none_or(|index| value["index"] == index),
                        "Invalid browser option menu acknowledgement"
                    );
                    self.browser_option_menu
                        .records
                        .retain(|record| record.id != id);
                }
                Err(error) if error["code"] == "NOT_FOUND" => self
                    .browser_option_menu
                    .records
                    .retain(|record| record.id != id),
                Err(error) => return Err(anyhow::anyhow!("{error}")),
            },
        }
        Ok(())
    }

    fn browser_option_key(
        &mut self,
        epoch: u64,
        id: &str,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(Dialog::BrowserOptions(open)) = &mut self.dialog else {
            return;
        };
        if open.epoch != epoch || open.record.id != id || epoch != self.browser_epoch {
            return;
        }
        let key = event.keystroke.key.as_str();
        if key == "tab" {
            browser_dialogs::cycle_focus(
                &[
                    open.focus.clone(),
                    open.buttons[0].clone(),
                    open.buttons[1].clone(),
                ],
                event.keystroke.modifiers.shift,
                window,
                cx,
            );
        } else if key == "escape" {
            self.decide_browser_option(epoch, id, None, cx);
        } else if !self.browser_option_menu.pending(id) {
            if matches!(key, "enter" | "space") {
                if let Some(index) = open.highlight {
                    self.decide_browser_option(epoch, id, Some(index), cx);
                }
            } else {
                let previous = open.highlight;
                if matches!(key, "up" | "down" | "home" | "end") {
                    open.highlight = next_option(&open.record.items, previous, key);
                    open.search.clear();
                } else if !event.keystroke.modifiers.control
                    && !event.keystroke.modifiers.alt
                    && !event.keystroke.modifiers.platform
                    && let Some(text) = &event.keystroke.key_char
                    && !text.is_empty()
                    && !text.chars().any(char::is_control)
                {
                    let now = Instant::now();
                    if open
                        .typed_at
                        .is_none_or(|time| now.duration_since(time).as_secs_f32() > 1.)
                        || open.search.len() + text.len() > 256
                    {
                        open.search.clear();
                    }
                    open.typed_at = Some(now);
                    open.search.push_str(&text.to_lowercase());
                    let repeated = open
                        .search
                        .chars()
                        .all(|character| open.search.starts_with(character));
                    let prefix = if repeated {
                        text.to_lowercase()
                    } else {
                        open.search.clone()
                    };
                    open.highlight =
                        matching_option(&open.record.items, previous, &prefix, repeated)
                            .or(previous);
                } else {
                    return;
                }
                if let Some(index) = open.highlight {
                    open.scroll
                        .scroll_to_item(index, gpui::ScrollStrategy::Nearest);
                }
                open.focus.focus(window, cx);
                cx.notify();
            }
        }
        cx.stop_propagation();
    }

    pub(super) fn browser_option_menu_panel(
        &self,
        open: &Open,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let p = self.palette();
        let epoch = open.epoch;
        let id = open.record.id.clone();
        let record = open.record.clone();
        let highlight = open.highlight;
        let pending = self.browser_option_menu.pending(&id);
        let owner = record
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
                if record.popup_id.is_some() {
                    "Related page"
                } else {
                    "Canvas content"
                }
                .into()
            });
        let list = gpui::uniform_list(
            "browser-option-rows",
            record.items.len(),
            cx.processor(move |_editor, range: std::ops::Range<usize>, _, cx| {
                range
                    .map(|index| {
                        let item = &record.items[index];
                        let id = record.id.clone();
                        let selectable = item.selectable() && !pending;
                        let mut row = div()
                            .id(("browser-option", index))
                            .debug_selector(move || format!("browser-option-{index}"))
                            .role(if item.group_label {
                                gpui::Role::Label
                            } else {
                                gpui::Role::ListBoxOption
                            })
                            .aria_label(item.label.clone())
                            .aria_selected(highlight == Some(index))
                            .h(px(32.))
                            .w_full()
                            .min_w_0()
                            .px_2()
                            .flex()
                            .items_center()
                            .when(item.group_child, |row| row.pl(px(20.)))
                            .when(item.group_label, |row| {
                                row.font_weight(gpui::FontWeight::SEMIBOLD)
                            })
                            .when(!item.enabled, |row| row.opacity(0.45))
                            .when(highlight == Some(index), |row| {
                                row.bg(rgb(p.selected)).aria_active_descendant()
                            })
                            .child(div().min_w_0().text_ellipsis().child(item.label.clone()));
                        if let Some(tooltip) = &item.tooltip {
                            row = row.aria_description(tooltip.clone());
                        }
                        if selectable {
                            row = row
                                .cursor_pointer()
                                .hover(move |row| row.bg(rgb(p.selected)))
                                .on_click(cx.listener(move |editor, _, _, cx| {
                                    editor.decide_browser_option(epoch, &id, Some(index), cx)
                                }));
                        }
                        row
                    })
                    .collect::<Vec<_>>()
            }),
        )
        .track_scroll(&open.scroll)
        .h((window.viewport_size().height - px(208.)).clamp(px(32.), px(288.)))
        .min_h_0();
        let cancel = id.clone();
        let cancel_key = id.clone();
        let choose = id.clone();
        let choose_key = id.clone();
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
                    .id("browser-option-menu")
                    .debug_selector(|| "browser-option-menu".into())
                    .w(px(500.))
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
                    .child("Page options")
                    .child(div().min_w_0().text_ellipsis().child(owner))
                    .child(
                        div()
                            .id("browser-option-list")
                            .role(gpui::Role::ListBox)
                            .aria_label("Page options")
                            .track_focus(&open.focus)
                            .tab_stop(true)
                            .min_h_0()
                            .child(list),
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
                                self.button("browser-option-cancel", "Cancel", false)
                                    .track_focus(&open.buttons[0])
                                    .debug_selector(|| "browser-option-cancel".into())
                                    .when(pending, |button| button.opacity(0.4))
                                    .on_click(cx.listener(move |editor, _, _, cx| {
                                        editor.decide_browser_option(epoch, &cancel, None, cx)
                                    }))
                                    .on_key_down(cx.listener(
                                        move |editor, event: &KeyDownEvent, _, cx| {
                                            if matches!(
                                                event.keystroke.key.as_str(),
                                                "enter" | "space"
                                            ) {
                                                editor.decide_browser_option(
                                                    epoch,
                                                    &cancel_key,
                                                    None,
                                                    cx,
                                                );
                                                cx.stop_propagation();
                                            }
                                        },
                                    )),
                            )
                            .child(
                                self.button("browser-option-choose", "Choose", true)
                                    .track_focus(&open.buttons[1])
                                    .debug_selector(|| "browser-option-choose".into())
                                    .when(pending || highlight.is_none(), |button| {
                                        button.opacity(0.4)
                                    })
                                    .on_click(cx.listener(move |editor, _, _, cx| {
                                        if let Some(index) = highlight {
                                            editor.decide_browser_option(
                                                epoch,
                                                &choose,
                                                Some(index),
                                                cx,
                                            );
                                        }
                                    }))
                                    .on_key_down(cx.listener(
                                        move |editor, event: &KeyDownEvent, _, cx| {
                                            if matches!(
                                                event.keystroke.key.as_str(),
                                                "enter" | "space"
                                            ) {
                                                if let Some(index) = highlight {
                                                    editor.decide_browser_option(
                                                        epoch,
                                                        &choose_key,
                                                        Some(index),
                                                        cx,
                                                    );
                                                }
                                                cx.stop_propagation();
                                            }
                                        },
                                    )),
                            ),
                    )
                    .on_key_down(cx.listener(move |editor, event, window, cx| {
                        editor.browser_option_key(epoch, &id, event, window, cx)
                    })),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIRST: &str = "12345678-1234-1234-1234-123456789abc";
    const SECOND: &str = "12345678-1234-1234-1234-123456789abd";

    fn record() -> Record {
        parse_records(json!([{"id":FIRST,"popupId":null,"items":[
            {"index":0,"label":"Apple","tooltip":null,"enabled":true,"selected":true,"groupLabel":false,"groupChild":false},
            {"index":1,"label":"Group Ω","tooltip":"","enabled":true,"selected":false,"groupLabel":true,"groupChild":false},
            {"index":2,"label":"Apricot","tooltip":null,"enabled":false,"selected":false,"groupLabel":false,"groupChild":true},
            {"index":3,"label":"Apple","tooltip":"Different native value","enabled":true,"selected":false,"groupLabel":false,"groupChild":true},
            {"index":4,"label":"日本語","tooltip":null,"enabled":true,"selected":false,"groupLabel":false,"groupChild":false}
        ]}])).unwrap().remove(0)
    }

    #[test]
    fn option_navigation_preserves_native_indices_and_skips_groups_and_disabled_items() {
        let record = record();
        assert_eq!(next_option(&record.items, Some(0), "down"), Some(3));
        assert_eq!(next_option(&record.items, Some(3), "up"), Some(0));
        assert_eq!(next_option(&record.items, Some(4), "down"), Some(4));
        assert_eq!(next_option(&record.items, None, "end"), Some(4));
        assert_eq!(matching_option(&record.items, Some(0), "a", true), Some(3));
        assert_eq!(
            matching_option(&record.items, Some(3), "app", false),
            Some(3)
        );
        assert_eq!(matching_option(&record.items, Some(3), "a", true), Some(0));
        assert_eq!(matching_option(&record.items, None, "日", false), Some(4));
        assert_eq!(matching_option(&record.items, None, "apricot", false), None);
    }

    #[test]
    fn option_records_reject_reindexed_or_oversized_metadata_and_clear_pending_authority() {
        let mut valid =
            serde_json::to_value(vec![json!({"id":FIRST,"popupId":null,"items":[]})]).unwrap();
        assert!(parse_records(valid.clone()).is_ok());
        valid[0]["items"] = json!([{"index":1,"label":"","tooltip":null,"enabled":true,"selected":false,"groupLabel":false,"groupChild":false}]);
        assert!(parse_records(valid.clone()).is_err());
        valid[0]["items"][0]["index"] = json!(0);
        valid[0]["items"][0]["tooltip"] = json!("Ω".repeat(131073));
        assert!(parse_records(valid).is_err());
        assert!(parse_records(json!([{"id":FIRST,"popupId":null,"items":[]},{"id":SECOND,"popupId":null,"items":[]}])).is_err());
        let mut state = State::default();
        state.replace(vec![record()]);
        state.requests.insert(
            1,
            Request::Decision {
                id: FIRST.into(),
                index: Some(3),
            },
        );
        assert!(state.pending(FIRST));
        state.clear();
        assert!(!state.contains(FIRST));
        assert!(state.complete(1).is_none());
    }

    #[test]
    #[ignore = "requires XWayland/X11 and installed GTK3, PyGObject and WebKitGTK 4.1"]
    fn native_option_menus_defer_to_forms_and_share_source_and_child_choices_without_history() {
        use crate::native_tests::{QuitOnDrop, Service, draw, wait_for};
        use gpui::{
            AppContext, Entity, Modifiers, TestAppContext, TestDispatcher, VisualTestContext,
        };

        fn agent(
            cx: &mut VisualTestContext,
            editor: &Entity<Editor>,
            service: &Service,
            method: &'static str,
            params: Value,
        ) -> Value {
            let socket = service.socket.clone();
            let request = std::thread::spawn(move || ipc::request(&socket, method, params));
            wait_for(cx, editor, "agent browser option command", |_| {
                request.is_finished()
            });
            request.join().unwrap().unwrap()
        }
        fn source_click(
            cx: &mut VisualTestContext,
            editor: &Entity<Editor>,
            service: &Service,
            y: f64,
        ) {
            for phase in ["down", "up"] {
                agent(
                    cx,
                    editor,
                    service,
                    "embed_browser",
                    json!({"id":"source","operation":"pointer","input":{"phase":phase,"x":340,"y":y}}),
                );
            }
        }
        fn open(cx: &VisualTestContext, editor: &Entity<Editor>) -> (u64, String) {
            cx.read_entity(editor, |e, _| match &e.dialog {
                Some(Dialog::BrowserOptions(open)) => (open.epoch, open.record.id.clone()),
                _ => panic!("Expected browser option menu"),
            })
        }
        fn pixel(e: &Editor, child: bool) -> Option<[u8; 4]> {
            let browser = e.browser.as_ref()?;
            let image = if child {
                browser.popup_image.as_ref()?
            } else {
                browser.image.as_ref()?
            };
            let width = image.size(0).width.0 as usize;
            let logical = if child {
                e.popup_bounds.get().size.width
            } else {
                e.bounds.get().size.width
            };
            let scale = width as f64 / f64::from(logical);
            let (x, y) = if child { (330., 300.) } else { (450., 420.) };
            let offset =
                (((y * scale).floor() as usize) * width + (x * scale).floor() as usize) * 4;
            image.as_bytes(0)?.get(offset..offset + 4)?.try_into().ok()
        }

        let service = Service::start();
        let options = format!(
            "<option value='a'>Apple</option><optgroup label='Group Ω'><option disabled>Apricot</option><option value='c'>Cherry 日本語</option><option value='d' title='Different native value'>Cherry 日本語</option></optgroup>{}<option value='z'>Zeta last</option>",
            (0..64)
                .map(|index| format!("<option value='item{index}'>Long option {index:02}</option>"))
                .collect::<String>()
        );
        let child = format!(
            "<!doctype html><meta charset='utf-8'><title>Options child</title><style>html,body{{margin:0;height:100%;background:#0088cc}}select{{position:absolute;left:20px;top:20px;width:260px;height:44px}}</style><select onchange=\"document.body.style.background='#008800'\">{options}</select>"
        );
        let child_literal = serde_json::to_string(&child)
            .unwrap()
            .replace('&', "&amp;")
            .replace('"', "&quot;");
        let html = format!(
            "<!doctype html><meta charset='utf-8'><style>html,body{{margin:0;height:100%;background:#112233}}select,button{{position:absolute;left:20px;width:120px;height:44px}}</style><select style='top:20px' onchange=\"document.body.style.background=this.value==='c'?'#00aa00':this.value==='d'?'#8844cc':'#0000cc'\">{options}</select><button style='top:90px' onclick=\"const p=window.open('','options');p.document.write({child_literal});p.document.close()\">Open child</button>"
        );
        service.call("create_elements", json!({"elements":[{"id":"source","type":"iframe","x":300,"y":160,"width":160,"height":300,"customData":{"generationData":{"status":"done","html":html}}}]}));
        service.call("select", json!({"ids":[]}));
        service.call("set_active_embed", json!({"id":"source"}));
        service.call("save", json!({}));
        let platform = gpui_platform::current_platform(true);
        let mut app = TestAppContext::build_with_renderer(
            TestDispatcher::new(156),
            Some("native_browser_options"),
            platform.text_system(),
            Box::new(gpui_platform::current_headless_renderer),
            assets::Assets,
        );
        let _shutdown = QuitOnDrop(app.clone());
        text_input::register_fonts(app.text_system()).unwrap();
        app.update(text_input::bind_keys);
        let (client, events) = service.client();
        let (editor, cx) = app.add_window_view(|w, cx| service.editor(client, events, w, cx));
        cx.simulate_resize(size(px(476.), px(524.)));
        wait_for(cx, &editor, "actual opaque source select", |e| {
            e.browser.as_ref().is_some_and(|browser| browser.loaded())
                && pixel(e, false) == Some([51, 34, 17, 255])
        });
        let before = service.call("get_state", json!({}));
        let form = cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.start_property("link", json!("native draft"), vec![], cx);
                match &e.dialog {
                    Some(Dialog::Property { input, .. }) => input.clone(),
                    _ => unreachable!(),
                }
            })
        });
        source_click(cx, &editor, &service, 200.);
        wait_for(cx, &editor, "option menu queued behind form", |e| {
            e.browser_option_menu.records.len() == 1
        });
        cx.read_entity(&editor, |e, cx| {
            assert!(matches!(&e.dialog, Some(Dialog::Property { input, .. }) if input == &form));
            assert_eq!(form.read(cx).content.as_ref(), "native draft");
        });
        cx.update(|w, cx| editor.update(cx, |e, cx| e.cancel_dialog(w, cx)));
        wait_for(cx, &editor, "native option list", |e| {
            matches!(e.dialog, Some(Dialog::BrowserOptions(_)))
        });
        draw(cx, &editor);
        for key in [
            "shift-tab",
            "tab",
            "tab",
            "tab",
            "tab",
            "shift-tab",
            "shift-tab",
        ] {
            cx.simulate_keystrokes(key);
            cx.run_until_parked();
            cx.update(|window, cx| {
                editor.read_with(cx, |editor, _| {
                    let Some(Dialog::BrowserOptions(open)) = &editor.dialog else {
                        panic!("The options modal closed during focus traversal");
                    };
                    assert!(
                        open.focus.is_focused(window)
                            || open.buttons.iter().any(|handle| handle.is_focused(window))
                    );
                });
            });
        }
        cx.update(|window, cx| {
            editor.update(cx, |editor, cx| {
                let Some(Dialog::BrowserOptions(open)) = &editor.dialog else {
                    unreachable!()
                };
                open.focus.focus(window, cx);
            })
        });
        let row = cx.debug_bounds("browser-option-3").unwrap();
        let camera = cx.read_entity(&editor, |e, _| (e.zoom, e.scroll));
        cx.simulate_event(ScrollWheelEvent {
            position: row.center(),
            delta: gpui::ScrollDelta::Pixels(point(px(0.), px(-64.))),
            ..Default::default()
        });
        draw(cx, &editor);
        assert!(cx.debug_bounds("browser-option-3").unwrap().top() < row.top());
        cx.read_entity(&editor, |e, _| assert_eq!((e.zoom, e.scroll), camera));
        cx.simulate_keystrokes("down");
        cx.read_entity(&editor, |e, _| {
            assert!(
                matches!(&e.dialog, Some(Dialog::BrowserOptions(open)) if open.highlight == Some(3))
            );
            assert_eq!(pixel(e, false), Some([51, 34, 17, 255]));
        });
        cx.simulate_keystrokes("escape");
        wait_for(cx, &editor, "cancel without preview commit", |e| {
            e.dialog.is_none()
                && e.browser_option_menu.records.is_empty()
                && pixel(e, false) == Some([51, 34, 17, 255])
        });

        source_click(cx, &editor, &service, 200.);
        wait_for(cx, &editor, "source options reopened", |e| {
            matches!(e.dialog, Some(Dialog::BrowserOptions(_)))
        });
        cx.simulate_keystrokes("down enter");
        wait_for(cx, &editor, "keyboard choice reaches source", |e| {
            e.dialog.is_none() && pixel(e, false) == Some([0, 170, 0, 255])
        });
        source_click(cx, &editor, &service, 200.);
        wait_for(cx, &editor, "long option list", |e| {
            matches!(e.dialog, Some(Dialog::BrowserOptions(_)))
        });
        cx.simulate_keystrokes("c h");
        cx.read_entity(&editor, |e, _| {
            assert!(
                matches!(&e.dialog, Some(Dialog::BrowserOptions(open)) if open.highlight == Some(4)),
                "Extending a typed prefix must retain the current duplicate-label match"
            );
            assert_eq!(pixel(e, false), Some([0, 170, 0, 255]));
        });
        cx.simulate_keystrokes("end");
        draw(cx, &editor);
        let (epoch, id) = open(cx, &editor);
        cx.read_entity(&editor, |e, _| {
            assert!(matches!(&e.dialog, Some(Dialog::BrowserOptions(open)) if open.highlight == Some(open.record.items.len()-1)));
            assert_eq!(pixel(e, false), Some([0,170,0,255]));
        });
        let last = cx
            .debug_bounds("browser-option-69")
            .expect("Last native option must be scrolled into view");
        cx.simulate_click(last.center(), Modifiers::none());
        wait_for(
            cx,
            &editor,
            "virtualized final row submits exact native index",
            |e| e.dialog.is_none() && pixel(e, false) == Some([204, 0, 0, 255]),
        );
        source_click(cx, &editor, &service, 200.);
        wait_for(cx, &editor, "agent-visible native menu", |e| {
            matches!(e.dialog, Some(Dialog::BrowserOptions(_)))
        });
        let (_, current) = open(cx, &editor);
        assert_ne!(id, current);
        cx.update(|_, cx| {
            editor.update(cx, |e, cx| e.decide_browser_option(epoch, &id, Some(3), cx))
        });
        assert_eq!(
            agent(
                cx,
                &editor,
                &service,
                "browser_option_menu",
                json!({"action":"select","menuId":current,"index":4})
            )["submitted"],
            true
        );
        wait_for(cx, &editor, "agent decision dismisses native list", |e| {
            e.dialog.is_none() && pixel(e, false) == Some([204, 68, 136, 255])
        });

        source_click(cx, &editor, &service, 280.);
        wait_for(cx, &editor, "related option page", |e| {
            e.popup_input_ready()
                && e.browser.as_ref().is_some_and(|browser| {
                    browser
                        .popups
                        .selected()
                        .is_some_and(|page| page.title == "Options child")
                })
                && pixel(e, true) == Some([204, 136, 0, 255])
        });
        let body = cx.debug_bounds("popup-body").unwrap();
        cx.simulate_click(body.origin + point(px(60.), px(40.)), Modifiers::none());
        wait_for(
            cx,
            &editor,
            "related option request",
            |e| matches!(&e.dialog, Some(Dialog::BrowserOptions(open)) if open.record.popup_id.is_some()),
        );
        if let Some(directory) = std::env::var_os("CUTBOARD_CAPTURE_DIR") {
            let directory = PathBuf::from(directory);
            std::fs::create_dir_all(&directory).unwrap();
            draw(cx, &editor);
            cx.update(|w, _| w.render_to_image().unwrap())
                .save(directory.join("related-option-menu-476x524.png"))
                .unwrap();
        }
        let row = cx.debug_bounds("browser-option-3").unwrap();
        cx.simulate_click(row.center(), Modifiers::none());
        wait_for(cx, &editor, "native related choice", |e| {
            e.dialog.is_none() && pixel(e, true) == Some([0, 136, 0, 255])
        });
        let body = cx.debug_bounds("popup-body").unwrap();
        cx.simulate_click(body.origin + point(px(60.), px(40.)), Modifiers::none());
        wait_for(cx, &editor, "request before helper restart", |e| {
            matches!(e.dialog, Some(Dialog::BrowserOptions(_)))
        });
        let (epoch, stale) = open(cx, &editor);
        cx.update(|w, cx| editor.update(cx, |e, cx| e.restart_browser(None, w, cx)));
        wait_for(cx, &editor, "restart expires native menu", |e| {
            e.browser_epoch != epoch
                && e.dialog.is_none()
                && e.browser_option_menu.records.is_empty()
                && e.browser.as_ref().is_some_and(|browser| browser.loaded())
        });
        cx.update(|_, cx| {
            editor.update(cx, |e, cx| {
                e.decide_browser_option(epoch, &stale, Some(3), cx)
            })
        });
        let after = service.call("get_state", json!({}));
        for field in ["document", "dirty", "canUndo", "canRedo", "revision"] {
            assert_eq!(after[field], before[field], "Option menu changed {field}");
        }
        assert_eq!(after["ui"]["activeEmbedId"], before["ui"]["activeEmbedId"]);
        assert_eq!(after["ui"]["selectedIds"], before["ui"]["selectedIds"]);
        assert!(
            cx.read_entity(&editor, |e, _| e.error.is_none()),
            "Unexpected native error: {:?}",
            cx.read_entity(&editor, |e, _| e.error.clone())
        );
    }
}
