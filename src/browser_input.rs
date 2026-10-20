use super::Editor;
use anyhow::{Context as _, Result, ensure};
use gpui::{Bounds, Context, EntityInputHandler, Pixels, Point, UTF16Selection, Window};
use serde::Deserialize;
use serde_json::{Value, json};
use std::ops::Range;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    target: crate::browser_popups::Target,
    generation: u64,
    serial: u64,
    after_request: Option<u64>,
    focused: bool,
    purpose: String,
    surrounding: Option<Surrounding>,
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
    target: Option<crate::browser_popups::Target>,
    serial: u64,
    after_request: u64,
    confirmed_request: u64,
    focused: bool,
    private: bool,
    cache: Option<TextCache>,
    composing: bool,
}

struct TextCache {
    text: String,
    selection: Range<usize>,
    marked: Option<Range<usize>>,
}

struct Replacement {
    bytes: Range<usize>,
    inserted: Range<usize>,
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
    pub fn sync(
        &mut self,
        identity: Option<(u64, String, u64)>,
        target: Option<crate::browser_popups::Target>,
    ) {
        if self.identity == identity && self.target == target {
            return;
        }
        *self = Self {
            after_request: identity.as_ref().map_or(0, |identity| identity.2),
            identity,
            target,
            ..Default::default()
        };
    }

    pub fn receive(&mut self, metadata: Metadata) -> Result<()> {
        if self.target.as_ref() != Some(&metadata.target)
            || self.identity.as_ref().map(|identity| identity.0) != Some(metadata.generation)
            || metadata.serial <= self.serial
            || metadata.after_request.unwrap_or(0) < self.after_request
        {
            return Ok(());
        }
        if let Some(preedit) = &metadata.preedit {
            ensure!(
                byte_at_utf16(&preedit.text, preedit.cursor).is_some(),
                "Invalid browser preedit cursor"
            );
        }
        let cache = metadata
            .surrounding
            .map(|surrounding| -> Result<TextCache> {
                let Surrounding {
                    mut text,
                    cursor,
                    selection,
                } = surrounding;
                ensure!(
                    text.is_char_boundary(cursor) && text.is_char_boundary(selection),
                    "Invalid browser surrounding text offsets"
                );
                let cursor_utf16 = text[..cursor].encode_utf16().count();
                let selection_utf16 = text[..selection].encode_utf16().count();
                let mut selected =
                    cursor_utf16.min(selection_utf16)..cursor_utf16.max(selection_utf16);
                let mut marked = None;
                if let Some(preedit) = &metadata.preedit {
                    let start = cursor.min(selection);
                    let length = preedit.text.encode_utf16().count();
                    text.replace_range(start..cursor.max(selection), &preedit.text);
                    marked = Some(selected.start..selected.start + length);
                    // WebKit exposes a one-unit marked selection, collapsed at the end.
                    let caret = selected.start + preedit.cursor;
                    selected = caret..(caret + 1).min(selected.start + length);
                }
                Ok(TextCache {
                    text,
                    selection: selected,
                    marked,
                })
            })
            .transpose()?;
        self.serial = metadata.serial;
        self.confirmed_request = metadata.after_request.unwrap_or(0);
        self.focused = metadata.focused;
        self.private = matches!(metadata.purpose.as_str(), "password" | "pin");
        self.composing = self.focused && metadata.preedit.is_some();
        self.cache = if self.focused { cache } else { None };
        Ok(())
    }

    pub fn enabled(&self) -> bool {
        self.identity.is_some() && self.focused
    }

    #[cfg(test)]
    pub fn surrounding_text(&self) -> Option<&str> {
        self.cache.as_ref().map(|cache| cache.text.as_str())
    }
    #[cfg(test)]
    pub fn selected_range(&self) -> Option<Range<usize>> {
        self.cache
            .as_ref()
            .filter(|_| self.enabled())
            .map(|cache| cache.selection.clone())
    }

    pub fn composing(&self) -> bool {
        self.composing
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
    ) -> Result<(Value, Option<Replacement>)> {
        ensure!(self.enabled(), "No editable browser field is focused");
        let length = text.encode_utf16().count();
        let selected = selection.unwrap_or(length..length);
        ensure!(
            selected == (length..length),
            "WebKit does not support arbitrary marked selections"
        );
        let replacement = if let Some(cache) = &self.cache {
            let target = cache.marked.as_ref().unwrap_or(&cache.selection);
            ensure!(
                range.as_ref().is_none_or(|range| range == target),
                "WebKit does not support replacing an arbitrary text range"
            );
            let start = byte_at_utf16(&cache.text, target.start)
                .context("Invalid browser replacement start")?;
            let end = byte_at_utf16(&cache.text, target.end)
                .context("Invalid browser replacement end")?;
            Some(Replacement {
                bytes: start..end,
                inserted: target.start..target.start + length,
            })
        } else {
            ensure!(
                range.is_none(),
                "Browser surrounding text is unavailable for an explicit replacement range"
            );
            None
        };
        let input = if composing {
            json!({"action":"preedit","text":text,"cursor":length})
        } else {
            json!({"action":"commit","text":text})
        };
        Ok((input, replacement))
    }

    fn apply(
        &mut self,
        request: u64,
        replacement: Option<Replacement>,
        text: &str,
        composing: bool,
    ) {
        self.after_request = request;
        self.composing = composing && !text.is_empty();
        if let Some(cache) = &mut self.cache
            && let Some(Replacement { bytes, inserted }) = replacement
        {
            cache.text.replace_range(bytes, text);
            cache.selection = inserted.end..inserted.end;
            cache.marked = self.composing.then_some(inserted);
        }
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
            let (input, replacement) = self.browser_text.edit(range, text, composing, selection)?;
            let request = self
                .browser
                .as_ref()
                .context("The browser disconnected")?
                .client
                .send("ime", self.presented_input(input)?)?;
            self.browser_text
                .apply(request, replacement, text, composing);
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
        if !self.browser_text.enabled() || self.browser_text.private {
            return None;
        }
        let cache = self.browser_text.cache.as_ref()?;
        let start = byte_at_utf16(&cache.text, range.start)?;
        let end = byte_at_utf16(&cache.text, range.end)?;
        let text = cache.text.get(start..end)?.to_owned();
        *actual = Some(range);
        Some(text)
    }

    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        self.browser_text
            .cache
            .as_ref()
            .filter(|_| self.browser_text.enabled())
            .map(|cache| UTF16Selection {
                range: cache.selection.clone(),
                reversed: false,
            })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.browser_text
            .cache
            .as_ref()
            .filter(|_| self.browser_text.enabled())
            .and_then(|cache| cache.marked.clone())
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.browser_focused(window) && self.browser_text.composing {
            match self
                .presented_input(json!({"action":"unmark"}))
                .and_then(|params| self.browser.as_ref().unwrap().client.send("ime", params))
            {
                Ok(request) => {
                    self.browser_text.after_request = request;
                    self.browser_text.composing = false;
                    if let Some(cache) = &mut self.browser_text.cache {
                        cache.marked = None;
                    }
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
        self.browser_text
            .cache
            .as_ref()
            .filter(|_| self.browser_text.enabled() && !self.browser_text.private)
            .map(|cache| cache.text.encode_utf16().count())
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
        serde_json::from_value(json!({"target":{"popupId":null,"presentationSerial":0,"navigationSerial":0,"generation":7},"generation":7,"serial":serial,"afterRequest":after,"focused":true,"purpose":"free-form",
            "surrounding":{"text":text,"cursor":cursor,"selection":selection},"preedit":preedit})).unwrap()
    }

    #[test]
    fn native_composition_replaces_selected_emoji_and_ignores_unacknowledged_metadata() {
        let mut state = State::default();
        state.sync(
            Some((7, "page".into(), 2)),
            Some(crate::browser_popups::Target {
                popup_id: None,
                presentation_serial: 0,
                navigation_serial: 0,
                generation: 7,
            }),
        );
        state.receive(metadata(1, 2, "A😀B", 1, 5, None)).unwrap();
        assert_eq!(state.cache.as_ref().unwrap().selection, 1..3);
        let (input, replacement) = state.edit(None, "日本😀", true, None).unwrap();
        assert_eq!(
            input,
            json!({"action":"preedit","text":"日本😀","cursor":4})
        );
        state.apply(4, replacement, "日本😀", true);
        assert_eq!(state.cache.as_ref().unwrap().text, "A日本😀B");
        assert_eq!(state.cache.as_ref().unwrap().marked, Some(1..5));
        state.receive(metadata(2, 3, "A😀B", 1, 5, None)).unwrap();
        assert_eq!(state.cache.as_ref().unwrap().text, "A日本😀B");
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
        assert_eq!(state.cache.as_ref().unwrap().text, "A日本😀B");
        assert_eq!(state.cache.as_ref().unwrap().selection, 5..5);
        let (_, replacement) = state.edit(Some(1..5), "日本語", false, None).unwrap();
        state.apply(5, replacement, "日本語", false);
        assert_eq!(state.cache.as_ref().unwrap().text, "A日本語B");
        assert_eq!(state.cache.as_ref().unwrap().marked, None);
        state
            .receive(metadata(4, 5, "A日本語B", 10, 10, None))
            .unwrap();
        assert_eq!(state.cache.as_ref().unwrap().selection, 4..4);
        assert!(state.edit(Some(0..1), "bad", false, None).is_err());
        assert!(state.edit(None, "draft", true, Some(0..2)).is_err());
    }

    #[test]
    fn browser_focus_identity_and_unicode_boundaries_are_validated_before_cache_changes() {
        let mut state = State::default();
        state.sync(
            Some((7, "page".into(), 2)),
            Some(crate::browser_popups::Target {
                popup_id: None,
                presentation_serial: 0,
                navigation_serial: 0,
                generation: 7,
            }),
        );
        state.receive(metadata(1, 2, "A😀B", 5, 5, None)).unwrap();
        assert!(state.enabled());
        assert_eq!(byte_at_utf16("A😀B", 2), None);
        assert_eq!(byte_at_utf16("A😀B", 3), Some(5));
        assert!(state.receive(metadata(2, 2, "A😀B", 2, 2, None)).is_err());
        assert_eq!(state.cache.as_ref().unwrap().text, "A😀B");
        state.sync(Some((7, "other".into(), 10)), state.target.clone());
        state.receive(metadata(3, 2, "stale", 5, 5, None)).unwrap();
        assert!(!state.enabled());
        state.receive(metadata(4, 10, "fresh", 5, 5, None)).unwrap();
        assert!(state.enabled());
        state.sync(None, None);
        assert!(!state.enabled());
        assert!(state.cache.is_none());
    }
    #[test]
    fn late_popup_composition_cannot_cross_an_a_to_b_to_a_presentation() {
        let mut state = State::default();
        let first = crate::browser_popups::Target {
            popup_id: Some("12345678-1234-1234-1234-123456789abc".into()),
            presentation_serial: 1,
            navigation_serial: 2,
            generation: 7,
        };
        state.sync(Some((7, "popup".into(), 1)), Some(first.clone()));
        let mut current = metadata(1, 1, "First", 5, 5, None);
        current.target = first.clone();
        state.receive(current).unwrap();
        assert_eq!(state.cache.as_ref().unwrap().text, "First");
        let mut returned = first.clone();
        returned.presentation_serial = 3;
        state.sync(Some((7, "popup".into(), 1)), Some(returned.clone()));
        let mut late = metadata(99, 99, "late", 4, 4, Some(json!({"text":"中","cursor":1})));
        late.target = first;
        state.receive(late).unwrap();
        assert!(!state.enabled());
        assert!(state.cache.is_none());
        let mut fresh = metadata(2, 1, "Returned", 8, 8, None);
        fresh.target = returned;
        state.receive(fresh).unwrap();
        assert_eq!(state.cache.as_ref().unwrap().text, "Returned");
    }

    #[test]
    fn unknown_surrounding_allows_native_composition_without_inventing_ranges() {
        let mut initial = metadata(1, 2, "", 0, 0, None);
        initial.surrounding = None;
        let mut state = State::default();
        state.sync(Some((7, "page".into(), 2)), Some(initial.target.clone()));
        state.receive(initial).unwrap();
        assert!(state.enabled());
        assert!(state.cache.is_none());
        assert_eq!(state.selected_range(), None);
        assert!(state.edit(Some(0..0), "blocked", false, None).is_err());

        let (input, replacement) = state.edit(None, "日本𝄞", true, Some(4..4)).unwrap();
        assert_eq!(input, json!({"action":"preedit","text":"日本𝄞","cursor":4}));
        assert!(replacement.is_none());
        state.apply(3, replacement, "日本𝄞", true);
        assert!(state.composing());
        assert!(state.cache.is_none());
        let (_, replacement) = state.edit(None, "日本語𝄞", false, None).unwrap();
        state.apply(4, replacement, "日本語𝄞", false);
        assert!(!state.composing());
        assert!(state.cache.is_none());
        state
            .receive(metadata(2, 4, "日本語𝄞", 13, 13, None))
            .unwrap();
        assert_eq!(state.surrounding_text(), Some("日本語𝄞"));
        assert_eq!(state.selected_range(), Some(5..5));

        let mut navigated = metadata(3, 4, "", 0, 0, None);
        navigated.target.navigation_serial += 1;
        navigated.surrounding = None;
        state.sync(Some((7, "page".into(), 4)), Some(navigated.target.clone()));
        state
            .receive(metadata(99, 99, "old page", 8, 8, None))
            .unwrap();
        state.receive(navigated).unwrap();
        assert!(state.enabled());
        assert!(state.cache.is_none());
        assert_eq!(state.selected_range(), None);
        assert!(state.edit(None, "new page", false, None).is_ok());
    }
}
