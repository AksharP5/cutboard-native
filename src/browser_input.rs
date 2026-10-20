use super::Editor;
use anyhow::{Context as _, Result, ensure};
use gpui::{Bounds, Context, EntityInputHandler, Pixels, Point, UTF16Selection, Window};
use serde::Deserialize;
use serde_json::{Value, json};
use std::ops::Range;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    generation: u64,
    serial: u64,
    after_request: Option<u64>,
    focused: bool,
    purpose: String,
    surrounding: Surrounding,
    preedit: Option<Preedit>,
}

#[derive(Debug, Deserialize)]
struct Surrounding {
    text: String,
    cursor: usize,
    selection: usize,
}

#[derive(Debug, Deserialize)]
struct Preedit {
    text: String,
    cursor: usize,
}

#[derive(Default)]
pub struct State {
    identity: Option<(u64, String, u64)>,
    serial: u64,
    after_request: u64,
    confirmed_request: u64,
    focused: bool,
    private: bool,
    text: String,
    selection: Range<usize>,
    marked: Option<Range<usize>>,
}

fn byte_at_utf16(text: &str, position: usize) -> Option<usize> {
    let mut offset = 0;
    for (byte, character) in text.char_indices() {
        if offset == position {
            return Some(byte);
        }
        offset += character.len_utf16();
    }
    (offset == position).then_some(text.len())
}

impl State {
    pub fn sync(&mut self, identity: Option<(u64, String, u64)>) {
        if self.identity == identity {
            return;
        }
        *self = Self {
            after_request: identity.as_ref().map_or(0, |identity| identity.2),
            identity,
            ..Default::default()
        };
    }

    pub fn receive(&mut self, metadata: Metadata) -> Result<()> {
        if self.identity.as_ref().map(|identity| identity.0) != Some(metadata.generation)
            || metadata.serial <= self.serial
            || metadata.after_request.unwrap_or(0) < self.after_request
        {
            return Ok(());
        }
        let Surrounding {
            mut text,
            cursor,
            selection,
        } = metadata.surrounding;
        ensure!(
            text.is_char_boundary(cursor) && text.is_char_boundary(selection),
            "Invalid browser surrounding text offsets"
        );
        let cursor_utf16 = text[..cursor].encode_utf16().count();
        let selection_utf16 = text[..selection].encode_utf16().count();
        let mut selected = cursor_utf16.min(selection_utf16)..cursor_utf16.max(selection_utf16);
        let mut marked = None;
        if let Some(preedit) = metadata.preedit {
            ensure!(
                byte_at_utf16(&preedit.text, preedit.cursor).is_some(),
                "Invalid browser preedit cursor"
            );
            let start = cursor.min(selection);
            let length = preedit.text.encode_utf16().count();
            text.replace_range(start..cursor.max(selection), &preedit.text);
            marked = Some(selected.start..selected.start + length);
            // WebKit exposes a one-unit marked selection, collapsed at the end.
            let caret = selected.start + preedit.cursor;
            selected = caret..(caret + 1).min(selected.start + length);
        }
        self.serial = metadata.serial;
        self.confirmed_request = metadata.after_request.unwrap_or(0);
        self.focused = metadata.focused;
        self.private = matches!(metadata.purpose.as_str(), "password" | "pin");
        self.text = text;
        self.selection = selected;
        self.marked = marked;
        Ok(())
    }

    pub fn enabled(&self) -> bool {
        self.identity.is_some() && self.focused
    }

    #[cfg(test)]
    pub fn selected_range(&self) -> Option<Range<usize>> {
        self.enabled().then(|| self.selection.clone())
    }

    pub fn composing(&self) -> bool {
        self.marked.is_some()
    }

    #[cfg(test)]
    pub fn settled(&self) -> bool {
        self.confirmed_request >= self.after_request
    }

    fn edit(
        &self,
        range: Option<Range<usize>>,
        text: &str,
        composing: bool,
        selection: Option<Range<usize>>,
    ) -> Result<(Value, Range<usize>, Range<usize>)> {
        ensure!(self.enabled(), "No editable browser field is focused");
        let target = self
            .marked
            .clone()
            .unwrap_or_else(|| self.selection.clone());
        ensure!(
            range.as_ref().is_none_or(|range| *range == target),
            "WebKit does not support replacing an arbitrary text range"
        );
        let length = text.encode_utf16().count();
        let selected = selection.unwrap_or(length..length);
        ensure!(
            selected == (length..length),
            "WebKit does not support arbitrary marked selections"
        );
        let start =
            byte_at_utf16(&self.text, target.start).context("Invalid browser replacement start")?;
        let end =
            byte_at_utf16(&self.text, target.end).context("Invalid browser replacement end")?;
        let input = if composing {
            json!({"action":"preedit","text":text,"cursor":length})
        } else {
            json!({"action":"commit","text":text})
        };
        Ok((input, start..end, target.start..target.start + length))
    }

    fn apply(
        &mut self,
        request: u64,
        bytes: Range<usize>,
        inserted: Range<usize>,
        text: &str,
        composing: bool,
    ) {
        self.after_request = request;
        self.text.replace_range(bytes, text);
        self.selection = inserted.end..inserted.end;
        self.marked = (composing && !text.is_empty()).then_some(inserted);
    }
}

impl Editor {
    fn browser_text_edit(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        composing: bool,
        selection: Option<Range<usize>>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        if !self.browser_focused(window) {
            return;
        }
        let result = (|| -> Result<()> {
            let (input, bytes, inserted) =
                self.browser_text.edit(range, text, composing, selection)?;
            let request = self
                .browser
                .as_ref()
                .context("The browser disconnected")?
                .client
                .send("ime", input)?;
            self.browser_text
                .apply(request, bytes, inserted, text, composing);
            Ok(())
        })();
        if let Err(error) = result {
            self.error = Some(format!("Browser text input failed: {error:#}"));
        }
        cx.notify();
    }
}

impl EntityInputHandler for Editor {
    fn accepts_text_input(&self, window: &mut Window, _: &mut Context<Self>) -> bool {
        self.browser_focused(window) && self.browser_text.enabled()
    }

    fn text_for_range(
        &mut self,
        range: Range<usize>,
        actual: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        if self.browser_text.private {
            return None;
        }
        let start = byte_at_utf16(&self.browser_text.text, range.start)?;
        let end = byte_at_utf16(&self.browser_text.text, range.end)?;
        let text = self.browser_text.text.get(start..end)?.to_owned();
        *actual = Some(range);
        Some(text)
    }

    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        self.browser_text.enabled().then(|| UTF16Selection {
            range: self.browser_text.selection.clone(),
            reversed: false,
        })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.browser_text.marked.clone()
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.browser_focused(window) && self.browser_text.marked.is_some() {
            match self
                .browser
                .as_ref()
                .unwrap()
                .client
                .send("ime", json!({"action":"unmark"}))
            {
                Ok(request) => {
                    self.browser_text.after_request = request;
                    self.browser_text.marked = None;
                }
                Err(error) => self.error = Some(format!("Browser text input failed: {error:#}")),
            }
            cx.notify();
        }
    }

    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.browser_text_edit(range, text, false, None, window, cx);
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.browser_text_edit(range, text, true, selected, window, cx);
    }

    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        (self.browser_text.enabled() && !self.browser_text.private)
            .then(|| self.browser_text.text.encode_utf16().count())
    }

    fn bounds_for_range(
        &mut self,
        _: Range<usize>,
        _: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        // WebKit's cursor-area callback omits opaque iframe offsets.
        None
    }

    fn character_index_for_point(
        &mut self,
        _: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn metadata(
        serial: u64,
        after: u64,
        text: &str,
        cursor: usize,
        selection: usize,
        preedit: Option<Value>,
    ) -> Metadata {
        serde_json::from_value(json!({"generation":7,"serial":serial,"afterRequest":after,"focused":true,"purpose":"free-form",
            "surrounding":{"text":text,"cursor":cursor,"selection":selection},"preedit":preedit})).unwrap()
    }

    #[test]
    fn native_composition_replaces_selected_emoji_and_ignores_unacknowledged_metadata() {
        let mut state = State::default();
        state.sync(Some((7, "page".into(), 2)));
        state.receive(metadata(1, 2, "A😀B", 1, 5, None)).unwrap();
        assert_eq!(state.selection, 1..3);
        let (input, bytes, inserted) = state.edit(None, "日本😀", true, None).unwrap();
        assert_eq!(
            input,
            json!({"action":"preedit","text":"日本😀","cursor":4})
        );
        state.apply(4, bytes, inserted, "日本😀", true);
        assert_eq!(state.text, "A日本😀B");
        assert_eq!(state.marked, Some(1..5));
        state.receive(metadata(2, 3, "A😀B", 1, 5, None)).unwrap();
        assert_eq!(state.text, "A日本😀B");
        state
            .receive(metadata(
                3,
                4,
                "AB",
                1,
                1,
                Some(json!({"text":"日本😀","cursor":4})),
            ))
            .unwrap();
        assert_eq!(state.text, "A日本😀B");
        assert_eq!(state.selection, 5..5);
        let (_, bytes, inserted) = state.edit(Some(1..5), "日本語", false, None).unwrap();
        state.apply(5, bytes, inserted, "日本語", false);
        assert_eq!(state.text, "A日本語B");
        assert_eq!(state.marked, None);
        state
            .receive(metadata(4, 5, "A日本語B", 10, 10, None))
            .unwrap();
        assert_eq!(state.selection, 4..4);
        assert!(state.edit(Some(0..1), "bad", false, None).is_err());
        assert!(state.edit(None, "draft", true, Some(0..2)).is_err());
    }

    #[test]
    fn browser_focus_identity_and_unicode_boundaries_are_validated_before_cache_changes() {
        let mut state = State::default();
        state.sync(Some((7, "page".into(), 2)));
        state.receive(metadata(1, 2, "A😀B", 5, 5, None)).unwrap();
        assert!(state.enabled());
        assert_eq!(byte_at_utf16("A😀B", 2), None);
        assert_eq!(byte_at_utf16("A😀B", 3), Some(5));
        assert!(state.receive(metadata(2, 2, "A😀B", 2, 2, None)).is_err());
        assert_eq!(state.text, "A😀B");
        state.sync(Some((7, "other".into(), 10)));
        state.receive(metadata(3, 2, "stale", 5, 5, None)).unwrap();
        assert!(!state.enabled());
        state.receive(metadata(4, 10, "fresh", 5, 5, None)).unwrap();
        assert!(state.enabled());
        state.sync(None);
        assert!(!state.enabled());
        assert!(state.text.is_empty());
    }
}
