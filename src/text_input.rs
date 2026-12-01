// Adapted from GPUI input.rs, Copyright Zed Industries, Apache-2.0.
use std::{
    borrow::Cow,
    cell::{Cell, RefCell},
    ops::Range,
    rc::Rc,
    sync::{Arc, OnceLock},
};

use anyhow::Context as _;

use gpui::{
    App, AvailableSpace, Bounds, ClipboardItem, Context, CursorStyle, ElementId,
    ElementInputHandler, Entity, EntityInputHandler, FocusHandle, Focusable, GlobalElementId,
    KeyBinding, LayoutId, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PaintQuad,
    PathBuilder, Pixels, Point, SharedString, Size, Style, TextInputAction, TextInputConfiguration,
    TextRun, UTF16Selection, UnderlineStyle, Window, WrappedLine, actions, div, fill, point,
    prelude::*, px, relative, rgba, size,
};
use unicode_segmentation::UnicodeSegmentation;

#[derive(serde::Deserialize)]
struct NativeFontCatalog {
    fonts: Vec<NativeFont>,
}

#[derive(serde::Deserialize)]
struct NativeFont {
    id: u64,
    family: String,
    #[serde(rename = "upstreamFamily")]
    upstream_family: String,
    path: String,
}

fn font_catalog() -> &'static NativeFontCatalog {
    static CATALOG: OnceLock<NativeFontCatalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../assets/fonts/catalog.json"))
            .expect("Generated native font catalog must be valid")
    })
}

/// Register complete native font families before opening the editor.
pub fn register_fonts(text_system: &gpui::TextSystem) -> anyhow::Result<()> {
    let root = crate::runtime::locate()?.root().join("assets/fonts");
    let fonts = font_catalog()
        .fonts
        .iter()
        .map(|font| {
            let path = root.join(&font.path);
            std::fs::read(&path)
                .with_context(|| {
                    format!(
                        "Cannot read native font {}. Run bun scripts/native-fonts.ts.",
                        path.display()
                    )
                })
                .map(Cow::Owned)
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    text_system.add_fonts(fonts)?;
    let installed = text_system.all_font_names();
    for font in &font_catalog().fonts {
        anyhow::ensure!(
            installed.contains(&font.family),
            "Native text system did not load font {}",
            font.family
        );
    }
    Ok(())
}

/// Keep persisted upstream numeric IDs separate from native font aliases.
pub fn native_font_family(id: u64) -> SharedString {
    let fonts = &font_catalog().fonts;
    fonts
        .iter()
        .find(|font| font.id == id)
        .or_else(|| fonts.iter().find(|font| font.id == 5))
        .expect("Generated font catalog must include Excalifont")
        .family
        .clone()
        .into()
}

pub fn drawing_font_family(value: &serde_json::Value) -> SharedString {
    // Provider fonts use the bundled sans face in the engine's canvas too.
    native_font_family(if value.is_string() {
        9
    } else {
        value.as_u64().unwrap_or(5)
    })
}

pub fn native_font_choices() -> impl Iterator<Item = (&'static str, u64)> {
    font_catalog()
        .fonts
        .iter()
        .map(|font| (font.upstream_family.as_str(), font.id))
}

actions!(
    text_input,
    [
        Backspace,
        Delete,
        Left,
        Right,
        Up,
        Down,
        SelectLeft,
        SelectRight,
        SelectUp,
        SelectDown,
        WordLeft,
        WordRight,
        SelectWordLeft,
        SelectWordRight,
        SelectAll,
        Home,
        End,
        SelectHome,
        SelectEnd,
        DocumentHome,
        DocumentEnd,
        SelectDocumentHome,
        SelectDocumentEnd,
        Newline,
        Paste,
        Cut,
        Copy,
    ]
);

pub struct TextInput {
    focus_handle: FocusHandle,
    pub content: SharedString,
    pub font_size: f32,
    pub font_family: SharedString,
    pub text_align: gpui::TextAlign,
    pub line_height: f32,
    pub soft_wrap: bool,
    pub single_line: bool,
    /// Browser responses permit at most 64 KiB of UTF-8 and no NUL.
    pub browser_prompt: bool,
    pub browser_prompt_error: bool,
    pub accessibility_label: SharedString,
    pub canvas_text: Option<CanvasText>,
    pub initial_selection: Option<InitialSelection>,
    selected_range: Range<usize>,
    selection_reversed: bool,
    affinity: Affinity,
    marked_range: Option<Range<usize>>,
    last_layout: Option<Arc<TextLayout>>,
    last_bounds: Option<Bounds<Pixels>>,
    last_ime_bounds: Option<Bounds<Pixels>>,
    canvas_selection: Vec<PaintQuad>,
    preferred_x: Option<Pixels>,
    is_selecting: bool,
    accessible_run: Rc<Cell<Option<gpui::accesskit::NodeId>>>,
}

/// Rotated canvas text keeps upstream glyph rendering and native editing geometry.
#[derive(Clone, Copy, PartialEq)]
pub struct CanvasText {
    pub bounds: Bounds<Pixels>,
    pub input_width: Pixels,
    pub angle: f32,
}
pub enum InitialSelection {
    All,
    Point(Point<Pixels>),
    Range(Range<usize>),
}
impl CanvasText {
    fn rotate(self, position: Point<Pixels>, angle: f32) -> Point<Pixels> {
        let center = self.bounds.center();
        let delta = position - center;
        let (sin, cos) = angle.sin_cos();
        center + point(delta.x * cos - delta.y * sin, delta.x * sin + delta.y * cos)
    }
    fn local(self, position: Point<Pixels>) -> Point<Pixels> {
        self.rotate(position, -self.angle)
    }
    fn corners(self, bounds: Bounds<Pixels>) -> [Point<Pixels>; 4] {
        [
            bounds.origin,
            point(bounds.right(), bounds.top()),
            point(bounds.right(), bounds.bottom()),
            point(bounds.left(), bounds.bottom()),
        ]
        .map(|p| self.rotate(p, self.angle))
    }
    fn rotated_bounds(self, bounds: Bounds<Pixels>) -> Bounds<Pixels> {
        let corners = self.corners(bounds);
        let mut left = corners[0].x;
        let mut right = left;
        let mut top = corners[0].y;
        let mut bottom = top;
        for corner in corners {
            left = left.min(corner.x);
            right = right.max(corner.x);
            top = top.min(corner.y);
            bottom = bottom.max(corner.y);
        }
        Bounds::new(point(left, top), size(right - left, bottom - top))
    }
    pub fn hit_bounds(self) -> Bounds<Pixels> {
        self.rotated_bounds(Bounds::new(
            self.bounds.origin,
            size(self.input_width, self.bounds.size.height),
        ))
    }
    fn paint(self, quad: PaintQuad, window: &mut Window) {
        let corners = self.corners(quad.bounds);
        let mut path = PathBuilder::fill();
        path.move_to(corners[0]);
        for corner in &corners[1..] {
            path.line_to(*corner);
        }
        path.close();
        window.paint_path(
            path.build()
                .expect("Text editing quad must form a valid path"),
            quad.background,
        );
    }
}

pub enum TextInputEvent {
    Submit,
}

impl gpui::EventEmitter<TextInputEvent> for TextInput {}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Affinity {
    Upstream,
    #[default]
    Downstream,
}

struct TextLayout {
    content: SharedString,
    lines: Vec<WrappedLine>,
    rows: Vec<TextRow>,
    size: Size<Pixels>,
    options: LayoutOptions,
}

#[derive(Clone)]
struct LayoutOptions {
    run: TextRun,
    font_size: Pixels,
    line_height: Pixels,
    wrap: Option<Pixels>,
    align: gpui::TextAlign,
    align_width: Option<Pixels>,
}

struct TextRow {
    line: usize,
    start: usize,
    end: usize,
    line_start: usize,
    x_origin: Pixels,
    x_offset: Pixels,
}

impl TextLayout {
    fn row_at(&self, index: usize, affinity: Affinity) -> usize {
        let row = self
            .rows
            .partition_point(|row| row.start <= index)
            .saturating_sub(1);
        if affinity == Affinity::Upstream && row > 0 && self.rows[row - 1].end == index {
            row - 1
        } else {
            row
        }
    }

    fn position(&self, index: usize, affinity: Affinity) -> Point<Pixels> {
        let row_index = self.row_at(index, affinity);
        let row = &self.rows[row_index];
        point(self.x(row, index), self.options.line_height * row_index)
    }

    fn x(&self, row: &TextRow, index: usize) -> Pixels {
        let local = index.clamp(row.start, row.end) - row.line_start;
        self.lines[row.line].unwrapped_layout.x_for_index(local) - row.x_origin + row.x_offset
    }

    fn hit(&self, position: Point<Pixels>) -> (usize, Affinity) {
        let row_index = ((f32::from(position.y) / f32::from(self.options.line_height))
            .floor()
            .max(0.) as usize)
            .min(self.rows.len() - 1);
        let row = &self.rows[row_index];
        let local = self.lines[row.line]
            .unwrapped_layout
            .closest_index_for_x(position.x - row.x_offset + row.x_origin);
        let index = nearest_grapheme(
            &self.content,
            (row.line_start + local).clamp(row.start, row.end),
        );
        let affinity = if index == row.end
            && self
                .rows
                .get(row_index + 1)
                .is_some_and(|next| next.start == index)
        {
            Affinity::Upstream
        } else {
            Affinity::Downstream
        };
        (index, affinity)
    }
}

impl TextInput {
    pub fn new(content: &str, cx: &mut Context<Self>) -> Self {
        let content: SharedString = normalize_newlines(content).into();
        Self {
            focus_handle: cx.focus_handle(),
            selected_range: content.len()..content.len(),
            content,
            font_size: 16.,
            font_family: "".into(),
            text_align: gpui::TextAlign::Left,
            line_height: 1.25,
            soft_wrap: true,
            single_line: false,
            browser_prompt: false,
            browser_prompt_error: false,
            accessibility_label: "Text".into(),
            canvas_text: None,
            initial_selection: None,
            selection_reversed: false,
            affinity: Affinity::Downstream,
            marked_range: None,
            last_layout: None,
            last_bounds: None,
            last_ime_bounds: None,
            canvas_selection: Vec::new(),
            preferred_x: None,
            is_selecting: false,
            accessible_run: Rc::default(),
        }
    }

    pub fn set_content(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        let text = normalize_newlines(text);
        let text = if self.single_line {
            text.replace('\n', " ")
        } else {
            text
        };
        if self.browser_prompt
            && (text.len() > crate::browser_dialogs::MAX_TEXT_BYTES || text.contains('\0'))
        {
            self.browser_prompt_error = true;
            cx.notify();
            return;
        }
        self.browser_prompt_error = false;
        if self.content.as_ref() == text {
            return;
        }
        self.content = text.into();
        self.selected_range = self.content.len()..self.content.len();
        self.selection_reversed = false;
        self.affinity = Affinity::Downstream;
        self.marked_range = None;
        self.last_layout = None;
        self.last_bounds = None;
        self.preferred_x = None;
        self.is_selecting = false;
        window.invalidate_character_coordinates();
        cx.notify();
    }
    pub fn paint_canvas_selection(&self, window: &mut Window) {
        if let Some(geometry) = self.canvas_text {
            for quad in &self.canvas_selection {
                geometry.paint(quad.clone(), window);
            }
        }
    }

    fn cursor_offset(&self) -> usize {
        if self.selection_reversed {
            self.selected_range.start
        } else {
            self.selected_range.end
        }
    }

    fn move_to(&mut self, offset: usize, cx: &mut Context<Self>) {
        let offset = nearest_grapheme(&self.content, offset);
        self.selected_range = offset..offset;
        self.selection_reversed = false;
        self.affinity = Affinity::Downstream;
        self.preferred_x = None;
        cx.notify();
    }

    fn select_to(&mut self, offset: usize, cx: &mut Context<Self>) {
        let anchor = if self.selection_reversed {
            self.selected_range.end
        } else {
            self.selected_range.start
        };
        let offset = nearest_grapheme(&self.content, offset);
        self.selected_range = anchor.min(offset)..anchor.max(offset);
        self.selection_reversed = offset < anchor;
        self.affinity = Affinity::Downstream;
        self.preferred_x = None;
        cx.notify();
    }

    fn navigate_to(&mut self, offset: usize, select: bool, cx: &mut Context<Self>) {
        if select {
            self.select_to(offset, cx);
        } else {
            self.move_to(offset, cx);
        }
    }

    fn left(&mut self, _: &Left, _: &mut Window, cx: &mut Context<Self>) {
        let offset = if self.selected_range.is_empty() {
            previous_grapheme(&self.content, self.cursor_offset())
        } else {
            self.selected_range.start
        };
        self.move_to(offset, cx);
    }
    fn right(&mut self, _: &Right, _: &mut Window, cx: &mut Context<Self>) {
        let offset = if self.selected_range.is_empty() {
            next_grapheme(&self.content, self.cursor_offset())
        } else {
            self.selected_range.end
        };
        self.move_to(offset, cx);
    }
    fn select_left(&mut self, _: &SelectLeft, _: &mut Window, cx: &mut Context<Self>) {
        self.select_to(previous_grapheme(&self.content, self.cursor_offset()), cx);
    }
    fn select_right(&mut self, _: &SelectRight, _: &mut Window, cx: &mut Context<Self>) {
        self.select_to(next_grapheme(&self.content, self.cursor_offset()), cx);
    }
    fn word_left(&mut self, _: &WordLeft, _: &mut Window, cx: &mut Context<Self>) {
        self.move_to(previous_word(&self.content, self.cursor_offset()), cx);
    }
    fn word_right(&mut self, _: &WordRight, _: &mut Window, cx: &mut Context<Self>) {
        self.move_to(next_word(&self.content, self.cursor_offset()), cx);
    }
    fn select_word_left(&mut self, _: &SelectWordLeft, _: &mut Window, cx: &mut Context<Self>) {
        self.select_to(previous_word(&self.content, self.cursor_offset()), cx);
    }
    fn select_word_right(&mut self, _: &SelectWordRight, _: &mut Window, cx: &mut Context<Self>) {
        self.select_to(next_word(&self.content, self.cursor_offset()), cx);
    }

    fn ensure_layout(&mut self, window: &mut Window) {
        if let Some(previous) = self
            .last_layout
            .as_ref()
            .filter(|layout| layout.content != self.content)
        {
            self.last_layout = Some(shape_layout(
                self.content.clone(),
                self.marked_range.clone(),
                previous.options.clone(),
                window.text_system(),
            ));
        }
    }

    fn vertical(&mut self, down: bool, select: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.single_line {
            cx.propagate();
            return;
        }
        self.ensure_layout(window);
        let Some(layout) = self
            .last_layout
            .as_ref()
            .filter(|layout| layout.content == self.content)
        else {
            return;
        };
        let cursor = self.cursor_offset();
        let position = layout.position(cursor, self.affinity);
        let x = self.preferred_x.unwrap_or(position.x);
        let row = layout.row_at(cursor, self.affinity);
        let (offset, affinity) = if !down && row == 0 {
            (0, Affinity::Downstream)
        } else if down && row + 1 == layout.rows.len() {
            (self.content.len(), Affinity::Downstream)
        } else {
            layout.hit(point(
                x,
                position.y
                    + if down {
                        layout.options.line_height
                    } else {
                        -layout.options.line_height
                    },
            ))
        };
        self.navigate_to(offset, select, cx);
        self.affinity = affinity;
        self.preferred_x = Some(x);
    }
    fn up(&mut self, _: &Up, window: &mut Window, cx: &mut Context<Self>) {
        self.vertical(false, false, window, cx);
    }
    fn down(&mut self, _: &Down, window: &mut Window, cx: &mut Context<Self>) {
        self.vertical(true, false, window, cx);
    }
    fn select_up(&mut self, _: &SelectUp, window: &mut Window, cx: &mut Context<Self>) {
        self.vertical(false, true, window, cx);
    }
    fn select_down(&mut self, _: &SelectDown, window: &mut Window, cx: &mut Context<Self>) {
        self.vertical(true, true, window, cx);
    }

    fn line_edge(&mut self, end: bool, select: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.ensure_layout(window);
        let cursor = self.cursor_offset();
        let offset = if let Some(layout) = self
            .last_layout
            .as_ref()
            .filter(|layout| layout.content == self.content)
        {
            let row = &layout.rows[layout.row_at(cursor, self.affinity)];
            if end { row.end } else { row.start }
        } else if end {
            self.content[cursor..]
                .find('\n')
                .map(|index| cursor + index)
                .unwrap_or(self.content.len())
        } else {
            self.content[..cursor]
                .rfind('\n')
                .map(|index| index + 1)
                .unwrap_or(0)
        };
        self.navigate_to(offset, select, cx);
        self.affinity = if end {
            Affinity::Upstream
        } else {
            Affinity::Downstream
        };
    }
    fn home(&mut self, _: &Home, window: &mut Window, cx: &mut Context<Self>) {
        self.line_edge(false, false, window, cx);
    }
    fn end(&mut self, _: &End, window: &mut Window, cx: &mut Context<Self>) {
        self.line_edge(true, false, window, cx);
    }
    fn select_home(&mut self, _: &SelectHome, window: &mut Window, cx: &mut Context<Self>) {
        self.line_edge(false, true, window, cx);
    }
    fn select_end(&mut self, _: &SelectEnd, window: &mut Window, cx: &mut Context<Self>) {
        self.line_edge(true, true, window, cx);
    }
    fn document_home(&mut self, _: &DocumentHome, _: &mut Window, cx: &mut Context<Self>) {
        self.move_to(0, cx);
    }
    fn document_end(&mut self, _: &DocumentEnd, _: &mut Window, cx: &mut Context<Self>) {
        self.move_to(self.content.len(), cx);
    }
    fn select_document_home(
        &mut self,
        _: &SelectDocumentHome,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.select_to(0, cx);
    }
    fn select_document_end(
        &mut self,
        _: &SelectDocumentEnd,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.select_to(self.content.len(), cx);
    }
    fn select_all(&mut self, _: &SelectAll, _: &mut Window, cx: &mut Context<Self>) {
        self.move_to(0, cx);
        self.select_to(self.content.len(), cx);
    }

    fn backspace(&mut self, _: &Backspace, window: &mut Window, cx: &mut Context<Self>) {
        if self.selected_range.is_empty() {
            self.select_to(previous_grapheme(&self.content, self.cursor_offset()), cx);
        }
        self.replace_text_in_range(None, "", window, cx);
    }
    fn delete(&mut self, _: &Delete, window: &mut Window, cx: &mut Context<Self>) {
        if self.selected_range.is_empty() {
            self.select_to(next_grapheme(&self.content, self.cursor_offset()), cx);
        }
        self.replace_text_in_range(None, "", window, cx);
    }
    fn newline(&mut self, _: &Newline, window: &mut Window, cx: &mut Context<Self>) {
        if self.marked_range.is_some() {
            return;
        }
        if self.single_line {
            cx.emit(TextInputEvent::Submit);
            return;
        }
        self.replace_text_in_range(None, "\n", window, cx);
    }
    fn paste(&mut self, _: &Paste, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
            self.replace_text_in_range(None, &text, window, cx);
        }
    }
    fn copy(&mut self, _: &Copy, _: &mut Window, cx: &mut Context<Self>) {
        if !self.selected_range.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(
                self.content[self.selected_range.clone()].to_owned(),
            ));
        }
    }
    fn cut(&mut self, _: &Cut, window: &mut Window, cx: &mut Context<Self>) {
        if !self.selected_range.is_empty() {
            self.copy(&Copy, window, cx);
            self.replace_text_in_range(None, "", window, cx);
        }
    }

    fn index_for_mouse(&self, position: Point<Pixels>) -> (usize, Affinity) {
        let position = self
            .canvas_text
            .map_or(position, |geometry| geometry.local(position));
        let (Some(bounds), Some(layout)) = (self.last_bounds, self.last_layout.as_ref()) else {
            return (0, Affinity::Downstream);
        };
        if position.y < bounds.top() {
            return (0, Affinity::Downstream);
        }
        if position.y >= bounds.bottom() {
            return (self.content.len(), Affinity::Downstream);
        }
        layout.hit(position - bounds.origin)
    }
    fn on_mouse_down(
        &mut self,
        event: &MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.canvas_text.is_some_and(|geometry| {
            !Bounds::new(
                geometry.bounds.origin,
                size(geometry.input_width, geometry.bounds.size.height),
            )
            .contains(&geometry.local(event.position))
        }) {
            // The canvas pointer handler commits this session as the click passes through.
            return;
        }
        self.focus_handle.focus(window, cx);
        cx.stop_propagation();
        self.ensure_layout(window);
        self.is_selecting = true;
        let (index, affinity) = self.index_for_mouse(event.position);
        if event.click_count >= 3 {
            let start = self.content[..index]
                .rfind('\n')
                .map(|offset| offset + 1)
                .unwrap_or(0);
            let end = self.content[index..]
                .find('\n')
                .map(|offset| index + offset + 1)
                .unwrap_or(self.content.len());
            self.move_to(start, cx);
            self.select_to(end, cx);
        } else if event.click_count == 2 {
            if let Some((start, segment)) = self
                .content
                .split_word_bound_indices()
                .find(|(start, segment)| index >= *start && index < *start + segment.len())
            {
                let end = start + segment.len();
                self.move_to(start, cx);
                self.select_to(end, cx);
            }
        } else {
            self.navigate_to(index, event.modifiers.shift, cx);
            self.affinity = affinity;
        }
    }
    fn on_mouse_up(&mut self, _: &MouseUpEvent, _: &mut Window, _: &mut Context<Self>) {
        self.is_selecting = false;
    }
    fn on_mouse_move(
        &mut self,
        event: &MouseMoveEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.is_selecting {
            self.ensure_layout(window);
            let (index, affinity) = self.index_for_mouse(event.position);
            self.select_to(index, cx);
            self.affinity = affinity;
            cx.stop_propagation();
        }
    }

    fn range_from_utf16(&self, range: Range<usize>) -> Range<usize> {
        range_from_utf16(&self.content, range)
    }
    fn range_to_utf16(&self, range: Range<usize>) -> Range<usize> {
        self.content[..range.start].encode_utf16().count()
            ..self.content[..range.end].encode_utf16().count()
    }
    fn text_range_bounds(&self, range: Range<usize>) -> Option<Bounds<Pixels>> {
        let bounds = self.last_bounds?;
        let layout = self
            .last_layout
            .as_ref()
            .filter(|layout| layout.content == self.content)?;
        let start = layout.position(
            range.start,
            if range.is_empty() {
                self.affinity
            } else {
                Affinity::Downstream
            },
        );
        let end = layout.position(range.end, Affinity::Upstream);
        let right = if start.y == end.y {
            end.x.max(start.x + px(1.))
        } else {
            layout.size.width.max(start.x + px(1.))
        };
        let range_bounds = Bounds::new(
            bounds.origin + start,
            size(right - start.x, layout.options.line_height),
        );
        Some(self.canvas_text.map_or(range_bounds, |geometry| {
            geometry.rotated_bounds(range_bounds)
        }))
    }

    fn replace(
        &mut self,
        range: Range<usize>,
        text: &str,
        selection: Option<Range<usize>>,
        composing: bool,
    ) {
        let edit = replacement(&self.content, range, text, selection);
        if self.browser_prompt
            && (edit.content.len() > crate::browser_dialogs::MAX_TEXT_BYTES
                || edit.content.contains('\0'))
        {
            self.browser_prompt_error = true;
            return;
        }
        self.browser_prompt_error = false;
        self.content = edit.content;
        self.selected_range = edit.selection;
        self.marked_range = (composing && !edit.inserted.is_empty()).then_some(edit.inserted);
        self.selection_reversed = false;
        self.affinity = Affinity::Downstream;
        self.preferred_x = None;
    }
}

impl EntityInputHandler for TextInput {
    fn set_selected_text_range(
        &mut self,
        range_utf16: Range<usize>,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.selected_range = self.range_from_utf16(range_utf16);
        self.selection_reversed = false;
        self.affinity = Affinity::Downstream;
        self.preferred_x = None;
        cx.notify();
    }
    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.content.encode_utf16().count())
    }
    fn text_input_editable_range(
        &mut self,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Range<usize>> {
        Some(0..self.content.encode_utf16().count())
    }
    fn text_input_configuration(
        &mut self,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> TextInputConfiguration {
        TextInputConfiguration {
            input_action: TextInputAction::Enter,
            ..Default::default()
        }
    }
    fn paste(&mut self, item: ClipboardItem, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(text) = item.text() {
            self.replace_text_in_range(None, &text, window, cx);
        }
    }
    fn text_for_range(
        &mut self,
        range_utf16: Range<usize>,
        actual_range: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let range = self.range_from_utf16(range_utf16);
        actual_range.replace(self.range_to_utf16(range.clone()));
        Some(self.content[range].to_owned())
    }
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.range_to_utf16(self.selected_range.clone()),
            reversed: self.selection_reversed,
        })
    }
    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked_range
            .clone()
            .map(|range| self.range_to_utf16(range))
    }
    fn unmark_text(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        self.marked_range = None;
        cx.notify();
    }
    fn replace_text_in_range(
        &mut self,
        range_utf16: Option<Range<usize>>,
        new_text: &str,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range_utf16
            .map(|range| self.range_from_utf16(range))
            .or(self.marked_range.clone())
            .unwrap_or(self.selected_range.clone());
        let text = normalize_newlines(new_text);
        let text = if self.single_line {
            text.replace('\n', " ")
        } else {
            text
        };
        self.replace(range, &text, None, false);
        cx.notify();
    }
    fn replace_and_mark_text_in_range(
        &mut self,
        range_utf16: Option<Range<usize>>,
        new_text: &str,
        new_selected_range_utf16: Option<Range<usize>>,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range_utf16
            .map(|range| self.range_from_utf16(range))
            .or(self.marked_range.clone())
            .unwrap_or(self.selected_range.clone());
        self.replace(range, new_text, new_selected_range_utf16, true);
        cx.notify();
    }
    fn bounds_for_range(
        &mut self,
        range_utf16: Range<usize>,
        _: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        self.text_range_bounds(self.range_from_utf16(range_utf16))
    }
    fn character_index_for_point(
        &mut self,
        position: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        let position = self
            .canvas_text
            .map_or(position, |geometry| geometry.local(position));
        let bounds = self.last_bounds?;
        if !bounds.contains(&position) {
            return None;
        }
        let index = self
            .last_layout
            .as_ref()
            .filter(|layout| layout.content == self.content)?
            .hit(position - bounds.origin)
            .0;
        Some(self.content[..index].encode_utf16().count())
    }
}

struct TextElement {
    input: Entity<TextInput>,
}
struct PrepaintState {
    layout: Arc<TextLayout>,
    selection: Vec<PaintQuad>,
    caret: Option<PaintQuad>,
}
type LayoutState = Rc<RefCell<Option<Arc<TextLayout>>>>;

fn shape_layout(
    content: SharedString,
    marked: Option<Range<usize>>,
    options: LayoutOptions,
    text_system: &gpui::WindowTextSystem,
) -> Arc<TextLayout> {
    let run = options.run.clone();
    let font_size = options.font_size;
    let line_height = options.line_height;
    let wrap = options.wrap;
    let align = options.align;
    let align_width = options.align_width;
    let mut lines = Vec::new();
    let mut rows = Vec::new();
    let mut start = 0;
    let mut width = px(1.);
    for text in content.split('\n') {
        let mut runs = Vec::new();
        let marked = marked.as_ref().map(|range| {
            range.start.saturating_sub(start).min(text.len())
                ..range.end.saturating_sub(start).min(text.len())
        });
        if let Some(marked) = marked.filter(|range| !range.is_empty()) {
            if marked.start > 0 {
                runs.push(TextRun {
                    len: marked.start,
                    ..run.clone()
                });
            }
            runs.push(TextRun {
                len: marked.len(),
                underline: Some(UnderlineStyle {
                    color: Some(run.color),
                    thickness: px(1.),
                    wavy: false,
                }),
                ..run.clone()
            });
            if marked.end < text.len() {
                runs.push(TextRun {
                    len: text.len() - marked.end,
                    ..run.clone()
                });
            }
        } else {
            runs.push(TextRun {
                len: text.len(),
                ..run.clone()
            });
        }
        let line = text_system
            .shape_text(text.to_owned().into(), font_size, &runs, wrap, None)
            .expect("Could not shape native text")
            .into_iter()
            .next()
            .expect("Text layout must include an empty line");
        let boundaries = std::iter::once((0, px(0.)))
            .chain(line.wrap_boundaries.iter().map(|boundary| {
                let glyph = &line.unwrapped_layout.runs[boundary.run_ix].glyphs[boundary.glyph_ix];
                (glyph.index, glyph.position.x)
            }))
            .chain(std::iter::once((text.len(), line.unwrapped_layout.width)))
            .collect::<Vec<_>>();
        for indices in boundaries.windows(2) {
            rows.push(TextRow {
                line: lines.len(),
                start: start + indices[0].0,
                end: start + indices[1].0,
                line_start: start,
                x_origin: indices[0].1,
                x_offset: alignment_offset(
                    align,
                    align_width.unwrap_or(line.width()),
                    indices[1].1 - indices[0].1,
                ),
            });
        }
        width = width.max(line.width());
        lines.push(line);
        start += text.len() + 1;
    }
    let height = line_height * rows.len().max(1);
    Arc::new(TextLayout {
        content,
        lines,
        rows,
        size: size(align_width.unwrap_or(width), height),
        options,
    })
}

impl IntoElement for TextElement {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}
impl Element for TextElement {
    type RequestLayoutState = LayoutState;
    type PrepaintState = PrepaintState;
    fn id(&self) -> Option<ElementId> {
        None
    }
    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }
    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&gpui::InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        let input = self.input.read(cx);
        let content = input.content.clone();
        let marked = input.marked_range.clone();
        let font_size = px(input.font_size.max(1.));
        let line_height = px(input.font_size.max(1.) * input.line_height.max(1.));
        let soft_wrap = input.soft_wrap;
        let align = input.text_align;
        let canvas_text = input.canvas_text;
        let run = window.text_style().to_run(content.len());
        let state: LayoutState = Rc::default();
        let measured = state.clone();
        let mut style = Style::default();
        style.size.width = relative(1.).into();
        if canvas_text.is_some() {
            style.size.height = relative(1.).into();
        }
        let id = window.request_measured_layout(style, move |known, available, window, _| {
            let align_width = canvas_text
                .map(|geometry| geometry.input_width)
                .or(known.width.or(match available.width {
                    AvailableSpace::Definite(width) => Some(width),
                    _ => None,
                }))
                .map(|width| width.max(px(1.)));
            let wrap = if soft_wrap { align_width } else { None };
            let layout = shape_layout(
                content.clone(),
                marked.clone(),
                LayoutOptions {
                    run: run.clone(),
                    font_size,
                    line_height,
                    wrap,
                    align,
                    align_width,
                },
                window.text_system(),
            );
            let measured_size = size(
                known.width.unwrap_or(layout.size.width),
                known.height.unwrap_or(layout.size.height),
            );
            *measured.borrow_mut() = Some(layout);
            measured_size
        });
        (id, state)
    }
    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        state: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        let input = self.input.read(cx);
        let bounds = input.canvas_text.map_or(bounds, |geometry| geometry.bounds);
        let layout = state.borrow().as_ref().cloned().unwrap_or_else(|| {
            shape_layout(
                input.content.clone(),
                input.marked_range.clone(),
                LayoutOptions {
                    run: window.text_style().to_run(input.content.len()),
                    font_size: px(input.font_size.max(1.)),
                    line_height: px(input.font_size.max(1.) * input.line_height.max(1.)),
                    wrap: input.soft_wrap.then_some(bounds.size.width.max(px(1.))),
                    align: input.text_align,
                    align_width: Some(bounds.size.width),
                },
                window.text_system(),
            )
        });
        self.input.update(cx, |input, cx| {
            input.last_bounds = Some(bounds);
            input.last_layout = Some(layout.clone());
            if let Some(selection) = input.initial_selection.take() {
                input.selection_reversed = false;
                input.preferred_x = None;
                match selection {
                    InitialSelection::All => {
                        input.selected_range = 0..input.content.len();
                        input.affinity = Affinity::Downstream;
                    }
                    InitialSelection::Point(point) => {
                        let (index, affinity) = input.index_for_mouse(point);
                        input.selected_range = index..index;
                        input.affinity = affinity;
                    }
                    InitialSelection::Range(range) => {
                        input.selected_range = input.range_from_utf16(range);
                        input.affinity = Affinity::Downstream;
                    }
                }
                cx.notify();
            }
        });
        let input = self.input.read(cx);
        let mut selection = Vec::new();
        for (index, row) in layout.rows.iter().enumerate() {
            let selected =
                input.selected_range.start.max(row.start)..input.selected_range.end.min(row.end);
            let newline_selected = input.selected_range.start <= row.end
                && input.selected_range.end > row.end
                && layout.content.as_bytes().get(row.end) == Some(&b'\n');
            if selected.start < selected.end || newline_selected {
                let x0 = layout.x(row, selected.start);
                let x1 = layout.x(row, selected.end.max(selected.start));
                selection.push(fill(
                    Bounds::new(
                        bounds.origin + point(x0.min(x1), layout.options.line_height * index),
                        size(
                            (x1 - x0)
                                .abs()
                                .max(if newline_selected { px(4.) } else { px(1.) }),
                            layout.options.line_height,
                        ),
                    ),
                    rgba(0x6965db44),
                ));
            }
        }
        let caret = input.selected_range.is_empty().then(|| {
            fill(
                Bounds::new(
                    bounds.origin + layout.position(input.cursor_offset(), input.affinity),
                    size(px(1.5), layout.options.line_height),
                ),
                window.text_style().color,
            )
        });
        self.input.update(cx, |input, _| {
            input.canvas_selection = if input.canvas_text.is_some() {
                selection.clone()
            } else {
                Vec::new()
            }
        });
        PrepaintState {
            layout,
            selection,
            caret,
        }
    }
    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut Self::RequestLayoutState,
        state: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let focus = self.input.read(cx).focus_handle.clone();
        let canvas_text = self.input.read(cx).canvas_text;
        window.handle_input(
            &focus,
            ElementInputHandler::new(bounds, self.input.clone()),
            cx,
        );
        for selection in state.selection.drain(..) {
            if canvas_text.is_none() {
                window.paint_quad(selection);
            }
        }
        let content_bounds = canvas_text.map_or(bounds, |geometry| geometry.bounds);
        let mut y = content_bounds.top();
        for line in state.layout.lines.iter().filter(|_| canvas_text.is_none()) {
            line.paint(
                point(content_bounds.left(), y),
                state.layout.options.line_height,
                state.layout.options.align,
                Some(content_bounds),
                window,
                cx,
            )
            .expect("Could not paint native text");
            y += line.size(state.layout.options.line_height).height;
        }
        if let Some(geometry) = canvas_text
            && let Some(marked) = &self.input.read(cx).marked_range
        {
            for (index, row) in state.layout.rows.iter().enumerate() {
                let range = marked.start.max(row.start)..marked.end.min(row.end);
                if range.is_empty() {
                    continue;
                }
                let left = state.layout.x(row, range.start);
                let right = state.layout.x(row, range.end);
                geometry.paint(
                    fill(
                        Bounds::new(
                            content_bounds.origin
                                + point(
                                    left.min(right),
                                    state.layout.options.line_height * (index + 1) - px(1.),
                                ),
                            size((right - left).abs().max(px(1.)), px(1.)),
                        ),
                        window.text_style().color,
                    ),
                    window,
                );
            }
        }
        if focus.is_focused(window)
            && let Some(caret) = state.caret.take()
        {
            if let Some(geometry) = canvas_text {
                geometry.paint(caret, window);
            } else {
                window.paint_quad(caret);
            }
        }
        let ime_changed = self.input.update(cx, |input, _| {
            input.last_layout = Some(state.layout.clone());
            input.last_bounds = Some(content_bounds);
            let cursor = input.cursor_offset();
            let bounds =
                input.text_range_bounds(input.marked_range.clone().unwrap_or(cursor..cursor));
            if input.last_ime_bounds == bounds {
                return false;
            }
            input.last_ime_bounds = bounds;
            true
        });
        if ime_changed && focus.is_focused(window) {
            window.invalidate_character_coordinates();
        }
    }
}

impl Render for TextInput {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let content = self.content.clone();
        let selection = self.selected_range.clone();
        let reversed = self.selection_reversed;
        let accessible_run = self.accessible_run.clone();
        let set_value = cx.entity().downgrade();
        let replace_selected = cx.entity().downgrade();
        let set_selection = cx.entity().downgrade();
        let focus = self.focus_handle.clone();
        div()
            .id("text-input")
            .role(if self.single_line {
                gpui::Role::TextInput
            } else {
                gpui::Role::MultilineTextInput
            })
            .accessibility_id("cutboard.text-input")
            .aria_label(self.accessibility_label.clone())
            .aria_value(self.content.clone())
            .on_a11y_action(gpui::AccessibleAction::Focus, move |_, window, cx| {
                focus.focus(window, cx)
            })
            .on_a11y_action(gpui::AccessibleAction::SetValue, move |data, window, cx| {
                let Some(gpui::accesskit::ActionData::Value(value)) = data else {
                    return;
                };
                let _ = set_value.update(cx, |input, cx| {
                    input.replace(
                        0..input.content.len(),
                        &normalize_newlines(value),
                        None,
                        false,
                    );
                    input.focus_handle.focus(window, cx);
                    cx.notify();
                });
            })
            .on_a11y_action(
                gpui::AccessibleAction::ReplaceSelectedText,
                move |data, window, cx| {
                    let Some(gpui::accesskit::ActionData::Value(value)) = data else {
                        return;
                    };
                    let _ = replace_selected.update(cx, |input, cx| {
                        input.replace(
                            input.selected_range.clone(),
                            &normalize_newlines(value),
                            None,
                            false,
                        );
                        input.focus_handle.focus(window, cx);
                        cx.notify();
                    });
                },
            )
            .on_a11y_action(
                gpui::AccessibleAction::SetTextSelection,
                move |data, window, cx| {
                    let Some(gpui::accesskit::ActionData::SetTextSelection(selection)) = data
                    else {
                        return;
                    };
                    let _ = set_selection.update(cx, |input, cx| {
                        let Some(run) = input.accessible_run.get() else {
                            return;
                        };
                        if selection.anchor.node != run || selection.focus.node != run {
                            return;
                        }
                        let anchor =
                            character_offset(&input.content, selection.anchor.character_index);
                        let focus =
                            character_offset(&input.content, selection.focus.character_index);
                        input.selected_range = anchor.min(focus)..anchor.max(focus);
                        input.selection_reversed = focus < anchor;
                        input.affinity = Affinity::Downstream;
                        input.preferred_x = None;
                        input.focus_handle.focus(window, cx);
                        cx.notify();
                    });
                },
            )
            .a11y_synthetic_children(move |builder| {
                let id = builder.synthetic_node_id("text-content");
                accessible_run.set(Some(id));
                let mut run = gpui::accesskit::Node::new(gpui::Role::TextRun);
                run.set_value(content.to_string());
                run.set_character_lengths(
                    content
                        .chars()
                        .map(|character| character.len_utf8() as u8)
                        .collect::<Vec<_>>(),
                );
                if let Some(bounds) = builder.parent_node().bounds() {
                    run.set_bounds(bounds);
                }
                builder.push_child(id, run);
                let start = gpui::accesskit::TextPosition {
                    node: id,
                    character_index: content[..selection.start].chars().count(),
                };
                let end = gpui::accesskit::TextPosition {
                    node: id,
                    character_index: content[..selection.end].chars().count(),
                };
                builder
                    .parent_node()
                    .set_text_selection(gpui::accesskit::TextSelection {
                        anchor: if reversed { end } else { start },
                        focus: if reversed { start } else { end },
                    });
            })
            .w_full()
            .when(self.canvas_text.is_some(), |element| element.h_full())
            .key_context("TextInput")
            .track_focus(&self.focus_handle)
            .cursor(CursorStyle::IBeam)
            .text_size(px(self.font_size))
            .when(!self.font_family.is_empty(), |element| {
                element.font_family(self.font_family.clone())
            })
            .line_height(px(self.font_size * self.line_height))
            .on_action(cx.listener(Self::backspace))
            .on_action(cx.listener(Self::delete))
            .on_action(cx.listener(Self::left))
            .on_action(cx.listener(Self::right))
            .on_action(cx.listener(Self::up))
            .on_action(cx.listener(Self::down))
            .on_action(cx.listener(Self::select_left))
            .on_action(cx.listener(Self::select_right))
            .on_action(cx.listener(Self::select_up))
            .on_action(cx.listener(Self::select_down))
            .on_action(cx.listener(Self::word_left))
            .on_action(cx.listener(Self::word_right))
            .on_action(cx.listener(Self::select_word_left))
            .on_action(cx.listener(Self::select_word_right))
            .on_action(cx.listener(Self::home))
            .on_action(cx.listener(Self::end))
            .on_action(cx.listener(Self::select_home))
            .on_action(cx.listener(Self::select_end))
            .on_action(cx.listener(Self::document_home))
            .on_action(cx.listener(Self::document_end))
            .on_action(cx.listener(Self::select_document_home))
            .on_action(cx.listener(Self::select_document_end))
            .on_action(cx.listener(Self::select_all))
            .on_action(cx.listener(Self::newline))
            .on_action(cx.listener(Self::paste))
            .on_action(cx.listener(Self::cut))
            .on_action(cx.listener(Self::copy))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_mouse_down))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_move(cx.listener(Self::on_mouse_move))
            .child(TextElement { input: cx.entity() })
    }
}
impl Focusable for TextInput {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus_handle.clone()
    }
}

pub fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("backspace", Backspace, Some("TextInput")),
        KeyBinding::new("delete", Delete, Some("TextInput")),
        KeyBinding::new("left", Left, Some("TextInput")),
        KeyBinding::new("right", Right, Some("TextInput")),
        KeyBinding::new("up", Up, Some("TextInput")),
        KeyBinding::new("down", Down, Some("TextInput")),
        KeyBinding::new("shift-left", SelectLeft, Some("TextInput")),
        KeyBinding::new("shift-right", SelectRight, Some("TextInput")),
        KeyBinding::new("shift-up", SelectUp, Some("TextInput")),
        KeyBinding::new("shift-down", SelectDown, Some("TextInput")),
        KeyBinding::new("ctrl-left", WordLeft, Some("TextInput")),
        KeyBinding::new("ctrl-right", WordRight, Some("TextInput")),
        KeyBinding::new("ctrl-shift-left", SelectWordLeft, Some("TextInput")),
        KeyBinding::new("ctrl-shift-right", SelectWordRight, Some("TextInput")),
        KeyBinding::new("home", Home, Some("TextInput")),
        KeyBinding::new("end", End, Some("TextInput")),
        KeyBinding::new("shift-home", SelectHome, Some("TextInput")),
        KeyBinding::new("shift-end", SelectEnd, Some("TextInput")),
        KeyBinding::new("ctrl-home", DocumentHome, Some("TextInput")),
        KeyBinding::new("ctrl-end", DocumentEnd, Some("TextInput")),
        KeyBinding::new("ctrl-shift-home", SelectDocumentHome, Some("TextInput")),
        KeyBinding::new("ctrl-shift-end", SelectDocumentEnd, Some("TextInput")),
        KeyBinding::new("ctrl-a", SelectAll, Some("TextInput")),
        KeyBinding::new("enter", Newline, Some("TextInput")),
        KeyBinding::new("shift-enter", Newline, Some("TextInput")),
        KeyBinding::new("ctrl-v", Paste, Some("TextInput")),
        KeyBinding::new("ctrl-c", Copy, Some("TextInput")),
        KeyBinding::new("ctrl-x", Cut, Some("TextInput")),
    ]);
}

struct TextReplacement {
    content: SharedString,
    inserted: Range<usize>,
    selection: Range<usize>,
}

fn alignment_offset(align: gpui::TextAlign, width: Pixels, row_width: Pixels) -> Pixels {
    match align {
        gpui::TextAlign::Left => px(0.),
        gpui::TextAlign::Center => (width - row_width) / 2.,
        gpui::TextAlign::Right => width - row_width,
    }
}

fn replacement(
    content: &str,
    range: Range<usize>,
    text: &str,
    selection_utf16: Option<Range<usize>>,
) -> TextReplacement {
    let selection = selection_utf16
        .map(|range| range_from_utf16(text, range))
        .unwrap_or(text.len()..text.len());
    let mut replaced = String::with_capacity(content.len() - range.len() + text.len());
    replaced.push_str(&content[..range.start]);
    replaced.push_str(text);
    replaced.push_str(&content[range.end..]);
    TextReplacement {
        content: replaced.into(),
        inserted: range.start..range.start + text.len(),
        selection: range.start + selection.start..range.start + selection.end,
    }
}

fn character_offset(text: &str, index: usize) -> usize {
    text.char_indices()
        .nth(index)
        .map(|(offset, _)| offset)
        .unwrap_or(text.len())
}

fn normalize_newlines(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}
fn previous_grapheme(text: &str, offset: usize) -> usize {
    text.grapheme_indices(true)
        .rev()
        .find_map(|(index, _)| (index < offset).then_some(index))
        .unwrap_or(0)
}
fn next_grapheme(text: &str, offset: usize) -> usize {
    text.grapheme_indices(true)
        .find_map(|(index, _)| (index > offset).then_some(index))
        .unwrap_or(text.len())
}
fn nearest_grapheme(text: &str, offset: usize) -> usize {
    let offset = offset.min(text.len());
    if offset == text.len()
        || text
            .grapheme_indices(true)
            .any(|(index, _)| index == offset)
    {
        return offset;
    }
    let before = previous_grapheme(text, offset);
    let after = next_grapheme(text, offset);
    if offset - before <= after - offset {
        before
    } else {
        after
    }
}
fn previous_word(text: &str, offset: usize) -> usize {
    text.unicode_word_indices()
        .rev()
        .find_map(|(index, _)| (index < offset).then_some(index))
        .unwrap_or(0)
}
fn next_word(text: &str, offset: usize) -> usize {
    text.unicode_word_indices()
        .find_map(|(index, word)| (index + word.len() > offset).then_some(index + word.len()))
        .unwrap_or(text.len())
}
fn utf16_offset(text: &str, offset: usize, round_up: bool) -> usize {
    let mut units = 0;
    for (index, character) in text.char_indices() {
        if units == offset {
            return index;
        }
        units += character.len_utf16();
        if units > offset {
            return if round_up {
                index + character.len_utf8()
            } else {
                index
            };
        }
    }
    text.len()
}
fn range_from_utf16(text: &str, range: Range<usize>) -> Range<usize> {
    let start = utf16_offset(text, range.start, false);
    let end = if range.is_empty() {
        start
    } else {
        utf16_offset(text, range.end.max(range.start), true)
    };
    start..end
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_prompt_rejects_oversized_and_nul_edits_without_losing_selection_or_composition() {
        let mut app = gpui::TestAppContext::single();
        let input = app.new(|cx| {
            let mut input = TextInput::new("A😀B", cx);
            input.browser_prompt = true;
            input.selected_range = 1..5;
            input.marked_range = Some(1..5);
            input
        });
        input.update(&mut app, |input, _| {
            for invalid in ["é".repeat(32 * 1024), "bad\0text".into()] {
                input.replace(1..5, &invalid, Some(0..1), true);
                assert_eq!(input.content.as_ref(), "A😀B");
                assert_eq!(input.selected_range, 1..5);
                assert_eq!(input.marked_range, Some(1..5));
                assert!(input.browser_prompt_error);
            }
            input.replace(1..5, "中", Some(0..1), true);
            assert_eq!(input.content.as_ref(), "A中B");
            assert_eq!(input.marked_range, Some(1..4));
            assert!(!input.browser_prompt_error);
            input.browser_prompt = false;
            input.replace(0..input.content.len(), "other\0input", None, false);
            assert_eq!(input.content.as_ref(), "other\0input");
        });
    }

    #[test]
    fn utf16_ranges_do_not_split_surrogates_or_escape_the_document() {
        let text = "a😀é\n中";
        assert_eq!(range_from_utf16(text, 1..3), 1..5);
        assert_eq!(range_from_utf16(text, 2..2), 1..1);
        assert_eq!(range_from_utf16(text, 2..3), 1..5);
        assert_eq!(range_from_utf16(text, 4..6), 7..11);
        assert_eq!(range_from_utf16(text, 99..100), text.len()..text.len());
    }
    #[test]
    fn navigation_keeps_combining_sequences_and_zwj_families_together() {
        let text = "e\u{301}👩‍👩‍👧‍👦\nZ";
        let accent_end = "e\u{301}".len();
        let family_end = text.find('\n').unwrap();
        assert_eq!(next_grapheme(text, 0), accent_end);
        assert_eq!(next_grapheme(text, accent_end), family_end);
        assert_eq!(previous_grapheme(text, family_end), accent_end);
        assert_eq!(next_grapheme(text, family_end), family_end + 1);
        assert!(
            matches!(nearest_grapheme(text, accent_end + 5), n if n == accent_end || n == family_end)
        );
        assert_eq!(
            normalize_newlines("one\r\ntwo\rthree\n"),
            "one\ntwo\nthree\n"
        );
    }

    #[test]
    fn composition_selection_is_relative_to_the_new_text_at_the_replaced_position() {
        let text = "A😀BC";
        let first = replacement(text, range_from_utf16(text, 1..3), "e\u{301}中", Some(2..3));
        assert_eq!(&*first.content, "Ae\u{301}中BC");
        assert_eq!(first.inserted, 1..7);
        assert_eq!(&first.content[first.selection.clone()], "中");
        let next = replacement(&first.content, first.inserted.clone(), "😀x", Some(2..3));
        assert_eq!(&*next.content, "A😀xBC");
        assert_eq!(next.selection, 5..6);
        assert_eq!(next.inserted, 1..6);
        let deleted = replacement(&next.content, next.inserted, "", None);
        assert_eq!(&*deleted.content, "ABC");
        assert_eq!(deleted.selection, 1..1);
        assert!(deleted.inserted.is_empty());
        assert_eq!(character_offset("A😀x", 2), 5);
    }

    #[test]
    fn wrapped_row_end_keeps_its_caret_affinity_and_trailing_empty_line() {
        let layout = TextLayout {
            content: "abcdefgh\n".into(),
            lines: vec![],
            size: size(px(80.), px(60.)),
            options: LayoutOptions {
                run: TextRun::default(),
                font_size: px(16.),
                line_height: px(20.),
                wrap: Some(px(80.)),
                align: gpui::TextAlign::Left,
                align_width: Some(px(80.)),
            },
            rows: vec![
                TextRow {
                    line: 0,
                    start: 0,
                    end: 4,
                    line_start: 0,
                    x_origin: px(0.),
                    x_offset: px(0.),
                },
                TextRow {
                    line: 0,
                    start: 4,
                    end: 8,
                    line_start: 0,
                    x_origin: px(40.),
                    x_offset: px(0.),
                },
                TextRow {
                    line: 1,
                    start: 9,
                    end: 9,
                    line_start: 9,
                    x_origin: px(0.),
                    x_offset: px(0.),
                },
            ],
        };
        assert_eq!(layout.row_at(4, Affinity::Upstream), 0);
        assert_eq!(layout.row_at(4, Affinity::Downstream), 1);
        assert_eq!(layout.row_at(8, Affinity::Downstream), 1);
        assert_eq!(layout.row_at(9, Affinity::Upstream), 2);
    }

    #[test]
    fn native_shaping_aligns_wrapped_carets_and_hit_tests_in_the_same_coordinates() {
        let platform = gpui_platform::current_platform(true);
        let system = Arc::new(gpui::TextSystem::new(platform.text_system()));
        system
            .add_fonts(vec![std::borrow::Cow::Borrowed(include_bytes!(
                "../upstream/excalidraw/scripts/woff2/assets/LiberationSans-Regular.ttf"
            ))])
            .unwrap();
        let shaper = gpui::WindowTextSystem::new(system);
        let text: SharedString = "alpha beta gamma delta\ni\n".into();
        let run = TextRun {
            len: text.len(),
            font: gpui::font("Liberation Sans"),
            ..Default::default()
        };
        let width = px(100.);
        for align in [
            gpui::TextAlign::Left,
            gpui::TextAlign::Center,
            gpui::TextAlign::Right,
        ] {
            let layout = shape_layout(
                text.clone(),
                None,
                LayoutOptions {
                    run: run.clone(),
                    font_size: px(20.),
                    line_height: px(25.),
                    wrap: Some(width),
                    align,
                    align_width: Some(width),
                },
                &shaper,
            );
            assert!(layout.rows.len() >= 4);
            for (index, row) in layout.rows.iter().enumerate() {
                let start = layout.position(row.start, Affinity::Downstream);
                let end = layout.position(row.end, Affinity::Upstream);
                assert_eq!(start.y, px(25.) * index);
                assert_eq!(end.y, start.y);
                match align {
                    gpui::TextAlign::Left => assert_eq!(start.x, px(0.)),
                    gpui::TextAlign::Center => {
                        assert!((f32::from(start.x + end.x - width)).abs() < 0.01)
                    }
                    gpui::TextAlign::Right => assert!((f32::from(end.x - width)).abs() < 0.01),
                }
                assert_eq!(layout.hit(start + point(px(0.), px(10.))).0, row.start);
                assert_eq!(layout.hit(end + point(px(0.), px(10.))).0, row.end);
                assert_eq!(
                    layout.hit(point(start.x - px(30.), start.y + px(10.))).0,
                    row.start
                );
            }
        }
    }

    #[test]
    fn native_font_metrics_match_the_canonical_scene_renderer() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Metrics {
            font_size: f32,
            probes: Vec<Probe>,
        }
        #[derive(serde::Deserialize)]
        struct Probe {
            id: u64,
            text: String,
            width: f32,
        }
        let metrics: Metrics =
            serde_json::from_str(include_str!("../assets/fonts/metrics.json")).unwrap();
        let platform = gpui_platform::current_platform(true);
        let system = Arc::new(gpui::TextSystem::new(platform.text_system()));
        register_fonts(&system).unwrap();
        let shaper = gpui::WindowTextSystem::new(system);
        let mut mismatches = Vec::new();
        for probe in metrics.probes {
            let text: SharedString = probe.text.clone().into();
            let run = TextRun {
                len: text.len(),
                font: gpui::font(native_font_family(probe.id)),
                ..Default::default()
            };
            let layout = shaper
                .shape_text(text, px(metrics.font_size), &[run], None, None)
                .unwrap();
            let width = f32::from(layout[0].unwrapped_layout.width);
            if (width - probe.width).abs() > 0.02 {
                mismatches.push(format!(
                    "font {} {:?}: native {width}, canonical {}",
                    probe.id, probe.text, probe.width
                ));
            }
        }
        assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
    }
}
