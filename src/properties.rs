use gpui::{ClipboardItem, Context, Div, ElementId, div, prelude::*, px, rgb};
use serde_json::{Value, json};
use std::collections::HashSet;

use super::Editor;
use super::properties_generated::{ACTION_ICONS, PROPERTY_ICONS, STROKE_WIDTHS};

#[cfg(test)]
#[path = "crop_reset_tests.rs"]
mod crop_reset_tests;

#[cfg(test)]
#[path = "position_tests.rs"]
mod position_tests;

#[cfg(test)]
#[path = "dimension_tests.rs"]
mod dimension_tests;

impl Editor {
    pub(super) fn property_button(
        &self,
        id: impl Into<ElementId>,
        label: impl Into<gpui::SharedString>,
        active: bool,
    ) -> gpui::Stateful<Div> {
        let dark = self
            .snapshot
            .as_ref()
            .is_some_and(|s| s.ui["theme"] == "dark");
        // Match the source shape-actions-theme-scope surface tokens.
        self.button(id, label, active).when(!active, |button| {
            button.bg(rgb(if dark { 0x2e2d39 } else { 0xf6f6f9 }))
        })
    }
}

fn heading(editor: &Editor, title: &str) -> Div {
    div()
        .text_size(px(11.))
        .text_color(rgb(editor.palette().ink))
        .child(editor.locale.label(title))
}

fn current(editor: &Editor, targets: &[&Value], key: &str) -> Option<Value> {
    if matches!(key, "x" | "y" | "width" | "height") {
        return editor
            .snapshot
            .as_ref()
            .and_then(|s| s.ui["inspectorPosition"].get(key))
            .filter(|value| value.is_number())
            .cloned();
    }
    let value = |element: &Value| match key {
        "strokeWidthKey" => STROKE_WIDTHS.iter().find_map(|(name, ordinary, freedraw)| {
            let width = if element["type"] == "freedraw" {
                *freedraw
            } else {
                *ordinary
            };
            (element["strokeWidth"].as_f64() == Some(width)).then(|| json!(name))
        }),
        "freedrawMode" => Some(
            element["strokeOptions"]["variability"]
                .as_str()
                .map_or_else(|| json!("constant"), |value| json!(value)),
        ),
        "roundness" if element["type"] == "arrow" || element.get("roundness").is_none() => None,
        "roundness" => Some(json!(if element["roundness"].is_null()
            || element["roundness"] == "sharp"
        {
            "sharp"
        } else {
            "round"
        })),
        "arrowType" if element["type"] != "arrow" => None,
        "arrowType" => Some(json!(if element["elbowed"] == true {
            "elbow"
        } else if !element["roundness"].is_null() {
            "round"
        } else {
            "sharp"
        })),
        _ => element.get(key).cloned(),
    };
    let values = targets
        .iter()
        .filter_map(|element| value(element))
        .collect::<Vec<_>>();
    if let Some(first) = values.first() {
        return values
            .iter()
            .all(|value| value == first)
            .then(|| first.clone());
    }
    let defaults = editor
        .snapshot
        .as_ref()
        .map(|snapshot| &snapshot.ui["style"]);
    if key == "freedrawMode" {
        return defaults
            .and_then(|style| style.get("strokeVariability"))
            .cloned();
    }
    if key == "arrowType" {
        return defaults.and_then(|style| style.get(key)).cloned();
    }
    defaults.and_then(value)
}

fn apply(editor: &Editor, key: &str, value: Value) {
    let action = match key {
        "fontFamily" => Some(("changeFontFamily", json!({"currentItemFontFamily":value}))),
        "strokeWidthKey" => Some(("changeStrokeWidth", value.clone())),
        "freedrawMode" => Some(("changeFreedrawMode", value.clone())),
        "fillStyle" => Some(("changeFillStyle", value.clone())),
        "strokeStyle" => Some(("changeStrokeStyle", value.clone())),
        "roughness" => Some(("changeSloppiness", value.clone())),
        "fontSize" => Some(("changeFontSize", value.clone())),
        "textAlign" => Some(("changeTextAlign", value.clone())),
        "verticalAlign" => Some(("changeVerticalAlign", value.clone())),
        "opacity" => Some(("changeOpacity", value.clone())),
        "roundness" => Some(("changeRoundness", value.clone())),
        "arrowType" => Some(("changeArrowType", value.clone())),
        "startArrowhead" => Some(("changeArrowhead", json!({"position":"start","type":value}))),
        "endArrowhead" => Some(("changeArrowhead", json!({"position":"end","type":value}))),
        _ => None,
    };
    if let Some((name, data)) = action {
        editor
            .client
            .send("run_action", json!({"name":name,"data":data}));
    } else {
        editor.style(key, value);
    }
}

fn choices(
    editor: &Editor,
    targets: &[&Value],
    cx: &mut Context<Editor>,
    key: &'static str,
    options: &[(&str, Value)],
) -> Div {
    let selected = current(editor, targets, key);
    div()
        .flex()
        .flex_wrap()
        .gap_2()
        .children(options.iter().map(|(label, value)| {
            let value = value.clone();
            let icon_value = value
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| value.to_string());
            let icon = PROPERTY_ICONS
                .iter()
                .find(|(property, option, _, _)| *property == key && *option == icon_value);
            editor
                .property_button(
                    ElementId::Name(format!("property:{key}:{value}").into()),
                    if icon.is_some() {
                        String::new()
                    } else {
                        (*label).to_owned()
                    },
                    selected.as_ref() == Some(&value),
                )
                .aria_label(editor.locale.label(label))
                .tooltip(super::tooltip::builder(editor.locale.label(label)))
                .block_mouse_except_scroll()
                .debug_selector(|| format!("property:{key}:{value}"))
                .px_2()
                .py_1()
                .h(px(32.))
                .when_some(icon, |button, (_, _, path, themed)| {
                    let theme = if editor
                        .snapshot
                        .as_ref()
                        .is_some_and(|s| s.ui["theme"] == "dark")
                    {
                        "dark"
                    } else {
                        "light"
                    };
                    let path = if *themed {
                        format!("{path}-{theme}.svg")
                    } else {
                        format!("{path}.svg")
                    };
                    button
                        .w(px(32.))
                        .p_0()
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(
                            gpui::svg()
                                .path(path)
                                .size(px(20.))
                                .text_color(rgb(editor.palette().ink)),
                        )
                })
                .on_click(cx.listener(move |editor, _, window, cx| {
                    apply(editor, key, value.clone());
                    if key == "startArrowhead" || key == "endArrowhead" {
                        editor.properties_arrowhead = None;
                        cx.notify();
                    }
                    editor.focus_active_text(window, cx);
                }))
        }))
}

fn field(
    editor: &Editor,
    targets: &[&Value],
    cx: &mut Context<Editor>,
    key: &'static str,
    label: &str,
) -> gpui::Stateful<Div> {
    let value = current(editor, targets, key)
        .map(|value| match value {
            Value::String(text) => text,
            Value::Null => "None".to_owned(),
            Value::Number(number) if number.as_f64().is_some_and(|number| number.fract() != 0.) => {
                format!("{:.3}", number.as_f64().unwrap_or_default())
                    .trim_end_matches('0')
                    .trim_end_matches('.')
                    .to_owned()
            }
            value => value.to_string(),
        })
        .unwrap_or_else(|| "Mixed".to_owned());
    editor
        .button(
            ElementId::Name(format!("edit-property:{key}").into()),
            format!("{}: {value}", editor.locale.label(label)),
            false,
        )
        .block_mouse_except_scroll()
        .debug_selector(|| format!("edit-property:{key}"))
        .px_2()
        .py_1()
        .on_click(cx.listener(move |editor, _, window, cx| editor.edit_property(key, window, cx)))
}

fn action(
    editor: &Editor,
    cx: &mut Context<Editor>,
    name: &'static str,
    label: &str,
) -> gpui::Stateful<Div> {
    let icon = ACTION_ICONS.iter().find(|(action, _)| *action == name);
    let label = editor.locale.label(label);
    let shortcut = editor
        .actions
        .iter()
        .find(|action| action["name"] == name)
        .and_then(|action| action["shortcut"].as_str())
        .filter(|shortcut| !shortcut.is_empty());
    let hint = shortcut.map_or_else(
        || label.to_string(),
        |shortcut| format!("{label} {shortcut}"),
    );
    editor
        .property_button(
            ElementId::Name(format!("property-action:{name}").into()),
            if icon.is_some() {
                String::new()
            } else {
                label.to_string()
            },
            false,
        )
        .block_mouse_except_scroll()
        .debug_selector(|| format!("property-action:{name}"))
        .px_2()
        .py_1()
        .aria_label(label)
        .tooltip(super::tooltip::builder(hint))
        .when_some(icon, |button, (_, path)| {
            let path = if matches!(name, "group" | "ungroup") {
                format!(
                    "{path}-{}.svg",
                    if editor
                        .snapshot
                        .as_ref()
                        .is_some_and(|snapshot| snapshot.ui["theme"] == "dark")
                    {
                        "dark"
                    } else {
                        "light"
                    }
                )
            } else {
                (*path).to_owned()
            };
            button
                .size(px(32.))
                .p_0()
                .flex()
                .items_center()
                .justify_center()
                .child(
                    gpui::svg()
                        .path(path)
                        .size(px(20.))
                        .text_color(rgb(editor.palette().ink)),
                )
        })
        .on_click(cx.listener(move |editor, _, window, cx| {
            editor.client.send("run_action", json!({"name":name}));
            if matches!(editor.dialog, Some(super::Dialog::Text { .. })) {
                editor.focus_active_text(window, cx);
            } else {
                editor.focus.focus(window, cx);
            }
        }))
}

fn group(editor: &Editor, title: &str, controls: Div) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_1()
        .child(heading(editor, title))
        .child(controls)
}

fn arrowheads(editor: &Editor, targets: &[&Value], cx: &mut Context<Editor>) -> Div {
    let mut row = div().flex().gap_2();
    for (key, label) in [
        ("startArrowhead", "Start arrowhead"),
        ("endArrowhead", "End arrowhead"),
    ] {
        let selected = current(editor, targets, key).unwrap_or(Value::Null);
        let value = selected
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| selected.to_string());
        let icon = PROPERTY_ICONS
            .iter()
            .find(|(property, option, _, _)| *property == key && *option == value);
        row = row.child(
            editor
                .property_button(key, "", editor.properties_arrowhead == Some(key))
                .debug_selector(move || format!("arrowhead-picker:{key}"))
                .aria_label(editor.locale.label(label))
                .tooltip(super::tooltip::builder(editor.locale.label(label)))
                .block_mouse_except_scroll()
                .w(px(64.))
                .h(px(32.))
                .p_0()
                .flex()
                .items_center()
                .justify_center()
                .when_some(icon, |button, (_, _, path, _)| {
                    button.child(
                        gpui::svg()
                            .path(format!("{path}.svg"))
                            .w(px(40.))
                            .h(px(20.))
                            .text_color(rgb(editor.palette().ink)),
                    )
                })
                .on_click(cx.listener(move |editor, _, _, cx| {
                    editor.properties_arrowhead = if editor.properties_arrowhead == Some(key) {
                        None
                    } else {
                        Some(key)
                    };
                    cx.notify();
                })),
        );
    }
    let mut controls = div().flex().flex_col().gap_2().child(row);
    if let Some(key) = editor.properties_arrowhead {
        controls = controls.child(
            div()
                .max_h(px(160.))
                .id("arrowhead-options")
                .overflow_y_scroll()
                .child(choices(
                    editor,
                    targets,
                    cx,
                    key,
                    &[
                        ("None", Value::Null),
                        ("Arrow", json!("arrow")),
                        ("Bar", json!("bar")),
                        ("Triangle", json!("triangle")),
                        ("Triangle outline", json!("triangle_outline")),
                        ("Circle", json!("circle")),
                        ("Circle outline", json!("circle_outline")),
                        ("Diamond", json!("diamond")),
                        ("Diamond outline", json!("diamond_outline")),
                        ("One", json!("cardinality_one")),
                        ("Many", json!("cardinality_many")),
                        ("One/many", json!("cardinality_one_or_many")),
                        ("Exactly one", json!("cardinality_exactly_one")),
                        ("Zero/one", json!("cardinality_zero_or_one")),
                        ("Zero/many", json!("cardinality_zero_or_many")),
                    ],
                )),
        );
    }
    group(editor, "Arrowheads", controls)
}

fn swatch(color: &str, panel: u32) -> Div {
    if color == "transparent" {
        return div()
            .absolute()
            .inset_0()
            .flex()
            .flex_wrap()
            .children((0..16).map(move |index| {
                div()
                    .w(px(6.))
                    .h(px(6.))
                    .bg(rgb(if (index / 4 + index % 4) % 2 == 0 {
                        0xffffff
                    } else {
                        0xe8e8e8
                    }))
            }));
    }
    div().absolute().inset_0().bg(rgb(
        u32::from_str_radix(color.trim_start_matches('#'), 16).unwrap_or(panel)
    ))
}

fn colors(
    editor: &Editor,
    targets: &[&Value],
    cx: &mut Context<Editor>,
    key: &'static str,
    label: &str,
    colors: &[&'static str],
) -> Div {
    let selected = current(editor, targets, key);
    let palette = editor.palette();
    let custom = selected
        .as_ref()
        .and_then(Value::as_str)
        .unwrap_or("transparent");
    let row = div()
        .flex()
        .items_center()
        .gap(px(4.))
        .children(colors.iter().enumerate().map(|(index, color)| {
            let color = *color;
            div()
                .id(ElementId::Name(format!("swatch:{key}:{index}").into()))
                .debug_selector(|| format!("swatch:{key}:{index}"))
                .role(gpui::Role::Button)
                .aria_label(format!("{} {color}", editor.locale.label(label)))
                .focusable()
                .tab_stop(true)
                .size(px(22.))
                .relative()
                .overflow_hidden()
                .rounded_sm()
                .border_1()
                .border_color(rgb(if selected == Some(json!(color)) {
                    palette.accent
                } else {
                    palette.border
                }))
                .cursor_pointer()
                .child(swatch(color, palette.panel))
                .on_click(cx.listener(move |editor, _, window, cx| {
                    editor.style(key, json!(color));
                    editor.focus_active_text(window, cx);
                }))
        }))
        .child(
            div()
                .w(px(1.))
                .h(px(20.))
                .mx(px(2.))
                .bg(rgb(palette.border)),
        )
        .child(
            editor
                .button(
                    ElementId::Name(format!("edit-property:{key}").into()),
                    "",
                    false,
                )
                .debug_selector(|| format!("edit-property:{key}"))
                .aria_label(format!("{}: {custom}", editor.locale.label("Custom")))
                .block_mouse_except_scroll()
                .size(px(26.))
                .p_0()
                .relative()
                .overflow_hidden()
                .rounded_sm()
                .child(swatch(custom, palette.panel))
                .on_click(
                    cx.listener(move |editor, _, window, cx| editor.edit_property(key, window, cx)),
                ),
        );
    group(editor, label, row)
}

fn selection_targets<'a>(
    elements: impl Iterator<Item = &'a Value>,
    ids: &[String],
) -> (Vec<&'a Value>, Vec<&'a Value>) {
    let ids = ids.iter().map(String::as_str).collect::<HashSet<_>>();
    let targets = elements
        .filter(|element| {
            element["id"].as_str().is_some_and(|id| ids.contains(id))
                || element["containerId"]
                    .as_str()
                    .is_some_and(|id| ids.contains(id))
        })
        .collect::<Vec<_>>();
    let selected_targets = targets
        .iter()
        .copied()
        .filter(|element| element["id"].as_str().is_some_and(|id| ids.contains(id)))
        .collect::<Vec<_>>();
    (targets, selected_targets)
}

/// Native controls share the engine's document commands with CLI and MCP.
/// Semantic changes use upstream actions; raw property edits use the shared field editor.
pub fn inspector(editor: &Editor, cx: &mut Context<Editor>) -> Div {
    let palette = editor.palette();
    let ids = editor.ids();
    let (targets, selected_targets) = selection_targets(editor.elements(), &ids);
    let contains = |kind: &str| targets.iter().any(|element| element["type"] == kind);
    let show = |key| editor.shape_action(key);
    let text = show("text");
    let linear = contains("arrow") || contains("line");
    let image = contains("image");
    let frame = contains("frame") || contains("magicframe");
    let selected = !ids.is_empty();
    let mut body = div()
        .id("properties-scroll")
        .debug_selector(|| "properties-scroll".to_owned())
        .w_full()
        .overflow_y_scroll()
        .flex()
        .flex_col()
        .gap_2()
        .p_3();
    if let [element] = selected_targets.as_slice()
        && let Some(id) = element["id"].as_str()
    {
        let id = id.to_owned();
        if element["type"] == "magicframe" {
            body = body
                .child(
                    editor
                        .button(
                            "generation-begin",
                            editor
                                .locale
                                .text("labels.convertToCode", "Convert to code"),
                            false,
                        )
                        .block_mouse_except_scroll()
                        .debug_selector(|| "generation-begin".to_owned())
                        .on_click(cx.listener(move |editor, _, _, _| {
                            editor
                                .client
                                .send("generation_begin", json!({"frameId":id}));
                        })),
                )
                .child(
                    div()
                        .debug_selector(|| "generation-agent-required".to_owned())
                        .text_size(px(12.))
                        .text_color(rgb(palette.muted))
                        .child("Your agent generates the code."),
                );
        } else if element["type"] == "iframe" {
            let job = editor
                .snapshot
                .as_ref()
                .and_then(|state| state.ui["generationJobs"].as_array())
                .and_then(|jobs| jobs.iter().find(|job| job["iframeId"] == id));
            if let Some(job_id) = job.and_then(|job| job["jobId"].as_str()) {
                let job_id = job_id.to_owned();
                body = body
                    .child(
                        div()
                            .debug_selector(|| "generation-waiting".to_owned())
                            .text_size(px(12.))
                            .text_color(rgb(palette.muted))
                            .child("Waiting for agent"),
                    )
                    .child(
                        editor
                            .button("generation-cancel", "Cancel", false)
                            .block_mouse_except_scroll()
                            .debug_selector(|| "generation-cancel".to_owned())
                            .on_click(cx.listener(move |editor, _, _, _| {
                                editor
                                    .client
                                    .send("generation_claim", json!({"jobId":job_id}));
                            })),
                    );
            } else if element["customData"]["generationData"]["status"] == "done"
                && element["customData"]["generationData"]["html"].is_string()
            {
                let fullscreen_id = id.clone();
                body = body
                    .child(
                        editor
                            .button(
                                "generation-copy-source",
                                editor
                                    .locale
                                    .text("labels.copySource", "Copy source to clipboard"),
                                false,
                            )
                            .block_mouse_except_scroll()
                            .debug_selector(|| "generation-copy-source".to_owned())
                            .on_click(cx.listener(move |editor, _, _, cx| {
                                let source = editor
                                    .elements()
                                    .find(|element| element["id"] == id)
                                    .filter(|element| {
                                        element["customData"]["generationData"]["status"] == "done"
                                    })
                                    .and_then(|element| {
                                        element["customData"]["generationData"]["html"].as_str()
                                    })
                                    .map(str::to_owned);
                                if let Some(source) = source {
                                    cx.write_to_clipboard(ClipboardItem::new_string(source));
                                }
                            })),
                    )
                    .child(
                        editor
                            .button("generation-fullscreen", "Enter fullscreen", false)
                            .block_mouse_except_scroll()
                            .debug_selector(|| "generation-fullscreen".to_owned())
                            .on_click(cx.listener(move |editor, _, window, cx| {
                                editor.request_browser_fullscreen(fullscreen_id.clone());
                                editor.focus.focus(window, cx);
                            })),
                    );
            }
        }
    }
    if show("strokeColor") {
        body = body.child(colors(
            editor,
            &targets,
            cx,
            "strokeColor",
            "Stroke",
            &["#1e1e1e", "#e03131", "#2f9e44", "#1971c2", "#f08c00"],
        ));
    }
    if show("backgroundColor") {
        body = body.child(colors(
            editor,
            &targets,
            cx,
            "backgroundColor",
            "Background",
            &["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99"],
        ));
    }
    if show("fill") {
        body = body.child(group(
            editor,
            "Fill",
            choices(
                editor,
                &targets,
                cx,
                "fillStyle",
                &[
                    ("Hatch", json!("hachure")),
                    ("Cross", json!("cross-hatch")),
                    ("Solid", json!("solid")),
                ],
            ),
        ));
    }
    if show("strokeWidth") {
        body = body.child(group(
            editor,
            "Stroke width",
            choices(
                editor,
                &targets,
                cx,
                "strokeWidthKey",
                &[
                    ("Thin", json!("thin")),
                    ("Medium", json!("medium")),
                    ("Thick", json!("bold")),
                ],
            ),
        ));
    }
    if show("strokeStyle") {
        body = body.child(group(
            editor,
            "Stroke style",
            choices(
                editor,
                &targets,
                cx,
                "strokeStyle",
                &[
                    ("Solid", json!("solid")),
                    ("Dashed", json!("dashed")),
                    ("Dotted", json!("dotted")),
                ],
            ),
        ));
    }
    if show("freedrawMode") {
        body = body.child(group(
            editor,
            "Pressure",
            choices(
                editor,
                &targets,
                cx,
                "freedrawMode",
                &[
                    ("Constant", json!("constant")),
                    ("Variable", json!("variable")),
                ],
            ),
        ));
    }
    if show("sloppiness") {
        body = body.child(group(
            editor,
            "Sloppiness",
            choices(
                editor,
                &targets,
                cx,
                "roughness",
                &[
                    ("Architect", json!(0)),
                    ("Artist", json!(1)),
                    ("Cartoonist", json!(2)),
                ],
            ),
        ));
    }
    if show("roundness") {
        body = body.child(group(
            editor,
            "Edges",
            choices(
                editor,
                &selected_targets,
                cx,
                "roundness",
                &[("Sharp", json!("sharp")), ("Round", json!("round"))],
            ),
        ));
    }
    if show("arrowType") {
        body = body.child(group(
            editor,
            "Arrow type",
            choices(
                editor,
                &targets,
                cx,
                "arrowType",
                &[
                    ("Straight", json!("sharp")),
                    ("Curved", json!("round")),
                    ("Elbow", json!("elbow")),
                ],
            ),
        ));
    }
    if text {
        body = body
            .child(group(
                editor,
                "Font",
                editor.font_strip(
                    current(editor, &targets, "fontFamily").and_then(|value| value.as_u64()),
                    cx,
                ),
            ))
            .child(group(
                editor,
                "Font size",
                choices(
                    editor,
                    &targets,
                    cx,
                    "fontSize",
                    &[
                        ("S", json!(16)),
                        ("M", json!(20)),
                        ("L", json!(28)),
                        ("XL", json!(36)),
                    ],
                ),
            ));
    }
    if show("textAlign") {
        body = body.child(group(
            editor,
            "Text alignment",
            choices(
                editor,
                &targets,
                cx,
                "textAlign",
                &[
                    ("Left", json!("left")),
                    ("Center", json!("center")),
                    ("Right", json!("right")),
                ],
            ),
        ));
    }
    if show("verticalAlign") {
        body = body.child(choices(
            editor,
            &targets,
            cx,
            "verticalAlign",
            &[
                ("Top", json!("top")),
                ("Middle", json!("middle")),
                ("Bottom", json!("bottom")),
            ],
        ));
    }
    if show("arrowheads") {
        body = body.child(arrowheads(editor, &targets, cx));
    }
    if show("opacity") {
        body = body.child(group(
            editor,
            "Opacity",
            super::opacity_slider::view(editor, cx),
        ));
    }
    if show("layers") {
        body = body.child(group(
            editor,
            "Layers",
            div()
                .flex()
                .gap_2()
                .child(action(editor, cx, "sendToBack", "Back"))
                .child(action(editor, cx, "sendBackward", "Backward"))
                .child(action(editor, cx, "bringForward", "Forward"))
                .child(action(editor, cx, "bringToFront", "Front")),
        ));
    }
    if show("align") {
        let mut rows = div().flex().flex_col().gap_2();
        for actions in [
            [
                ("alignLeft", "Align left"),
                ("alignHorizontallyCentered", "Center horizontally"),
                ("alignRight", "Align right"),
            ],
            [
                ("alignTop", "Align top"),
                ("alignVerticallyCentered", "Center vertically"),
                ("alignBottom", "Align bottom"),
            ],
        ] {
            let mut row = div().flex().gap_2();
            for (name, label) in actions {
                row = row.child(action(editor, cx, name, label));
            }
            if show("distribute") {
                let (name, label) = if actions[0].0 == "alignLeft" {
                    ("distributeHorizontally", "Distribute horizontally")
                } else {
                    ("distributeVertically", "Distribute vertically")
                };
                row = row.child(action(editor, cx, name, label));
            }
            rows = rows.child(row);
        }
        body = body.child(group(editor, "Align", rows));
    }
    if show("showExtraActions") {
        let mut actions = div()
            .flex()
            .flex_wrap()
            .gap_2()
            .child(action(editor, cx, "duplicateSelection", "Duplicate"))
            .child(action(editor, cx, "deleteSelectedElements", "Delete"));
        if show("group") {
            actions = actions.child(action(editor, cx, "group", "Group"));
        }
        if show("ungroup") {
            actions = actions.child(action(editor, cx, "ungroup", "Ungroup"));
        }
        if show("link") {
            actions = actions.child(action(editor, cx, "hyperlink", "Link"));
        }
        if show("cropEditor") {
            actions = actions.child(action(editor, cx, "cropEditor", "Crop image"));
        }
        if show("lineEditor") {
            actions = actions.child(action(editor, cx, "toggleLinearEditor", "Edit points"));
        }
        body = body.child(group(editor, "Actions", actions));
    }
    body = body.child(
        editor
            .button(
                "properties-advanced",
                if editor.interface("inspectorOpen") {
                    "Hide advanced"
                } else {
                    "Advanced"
                },
                editor.interface("inspectorOpen"),
            )
            .debug_selector(|| "properties-advanced".to_owned())
            .block_mouse_except_scroll()
            .px_2()
            .py_1()
            .on_click(cx.listener(|editor, _, _, _| {
                editor.set_interface("inspectorOpen", !editor.interface("inspectorOpen"));
            })),
    );
    if editor.interface("inspectorOpen") {
        let mut advanced = div().flex().flex_col().gap_2();
        if show("strokeWidth") {
            advanced = advanced.child(field(editor, &targets, cx, "strokeWidth", "Width"));
        }
        if show("sloppiness") {
            advanced = advanced.child(field(editor, &targets, cx, "roughness", "Sloppiness"));
        }
        if show("fill") {
            advanced = advanced.child(group(
                editor,
                "Fill",
                choices(
                    editor,
                    &targets,
                    cx,
                    "fillStyle",
                    &[("Zigzag", json!("zigzag"))],
                ),
            ));
        }
        if show("opacity") {
            advanced = advanced.child(field(editor, &targets, cx, "opacity", "Percent"));
        }
        if text {
            advanced = advanced
                .child(field(editor, &targets, cx, "fontSize", "Size"))
                .child(field(editor, &targets, cx, "lineHeight", "Line height"));
            if selected && show("showExtraActions") {
                advanced = advanced.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap_1()
                        .child(action(editor, cx, "autoResize", "Auto size"))
                        .child(action(editor, cx, "toggleWrap", "Wrap text"))
                        .child(action(editor, cx, "unbindText", "Unbind text"))
                        .child(action(editor, cx, "wrapTextInContainer", "Wrap in shape")),
                );
            }
        }
        if selected && show("showExtraActions") {
            if editor
                .snapshot
                .as_ref()
                .is_some_and(|s| s.ui["inspectorPosition"].is_object())
            {
                advanced = advanced.child(heading(editor, "Position and size"));
                for pair in [
                    [("x", "X"), ("y", "Y")],
                    [("width", "Width"), ("height", "Height")],
                ] {
                    advanced =
                        advanced.child(div().flex().flex_wrap().gap_1().children(
                            pair.into_iter().map(|(key, label)| {
                                field(editor, &selected_targets, cx, key, label)
                            }),
                        ));
                }
                advanced = advanced.child(field(
                    editor,
                    &selected_targets,
                    cx,
                    "angle",
                    "Angle in radians",
                ));
            }
            if frame {
                advanced = advanced.child(field(editor, &targets, cx, "name", "Frame name"));
            }
            advanced = advanced.child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_1()
                    .child(action(editor, cx, "flipHorizontal", "Flip horizontal"))
                    .child(action(editor, cx, "flipVertical", "Flip vertical"))
                    .child(action(editor, cx, "toggleElementLock", "Lock or unlock"))
                    .child(action(editor, cx, "copyStyles", "Copy style"))
                    .child(action(editor, cx, "pasteStyles", "Paste style")),
            );
            if linear {
                advanced = advanced.child(action(editor, cx, "togglePolygon", "Close polygon"));
            }
            if image {
                advanced = advanced.child(
                    editor
                        .button("uncrop-image", "Reset crop", false)
                        .debug_selector(|| "uncrop-image".to_owned())
                        .block_mouse_except_scroll()
                        .px_2()
                        .py_1()
                        .on_click(cx.listener(|editor, _, _, _| {
                            let selected = editor.ids().into_iter().collect::<HashSet<_>>();
                            let ids = editor
                                .elements()
                                .filter(|element| element["type"] == "image")
                                .filter_map(|element| element["id"].as_str())
                                .filter(|id| selected.contains(*id))
                                .collect::<Vec<_>>();
                            if !ids.is_empty() {
                                editor.client.send("uncrop_images", json!({"ids":ids}));
                            }
                        })),
                );
            }
            if frame {
                advanced = advanced.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap_1()
                        .child(action(
                            editor,
                            cx,
                            "selectAllElementsInFrame",
                            "Select contents",
                        ))
                        .child(action(
                            editor,
                            cx,
                            "removeAllElementsFromFrame",
                            "Remove contents",
                        )),
                );
            }
        }
        body = body.child(advanced);
    }
    let height = editor
        .snapshot
        .as_ref()
        .and_then(|s| s.ui["height"].as_f64())
        .unwrap_or(900.) as f32;
    let panel = div()
        .absolute()
        .occlude()
        .top(px(76.))
        .left_4()
        .w(px(196.))
        .bg(rgb(palette.panel))
        .rounded_lg()
        .border_1()
        .border_color(rgb(palette.border))
        .overflow_hidden()
        .child(body.max_h(px((height - 166.).max(32.))));
    editor
        .viewport
        .observe(super::viewport::UiName::StylesPanel, panel)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_tests::{QuitOnDrop, Service, draw, wait_for};
    use crate::{assets, text_input};
    use gpui::{TestAppContext, TestDispatcher, size};

    #[test]
    fn bound_labels_do_not_clear_geometry_property_selection() {
        let service = Service::start();
        service.call("create_elements", json!({"elements":[
            {"id":"node","type":"rectangle","x":400,"y":200,"width":160,"height":100,"roundness":{"type":3},"label":{"text":"Node"}},
            {"id":"end","type":"rectangle","x":800,"y":400,"width":160,"height":100,"roundness":null},
            {"id":"straight","type":"arrow","x":400,"y":500,"width":160,"height":0,"points":[[0,0],[160,0]],"roundness":null}
        ]}));
        let connected = service.call(
            "connect",
            json!({"fromId":"node","toId":"end","elbowed":true,"label":"Route"}),
        );
        let arrow = connected["arrowId"].as_str().unwrap();
        service.call("set_tool", json!({"tool":"selection"}));
        service.call("save", json!({}));
        let before = service.call("get_state", json!({}));
        let platform = gpui_platform::current_platform(true);
        let dispatcher = TestDispatcher::new(611);
        let captures = std::env::var_os("CUTBOARD_CAPTURE_DIR");
        let mut app = if captures.is_some() {
            TestAppContext::build_with_renderer(
                dispatcher,
                Some("bound_geometry_properties"),
                platform.text_system(),
                Box::new(gpui_platform::current_headless_renderer),
                assets::Assets,
            )
        } else {
            TestAppContext::build_with_text_system(
                dispatcher,
                Some("bound_geometry_properties"),
                platform.text_system(),
            )
        };
        let _shutdown = QuitOnDrop(app.clone());
        text_input::register_fonts(app.text_system()).unwrap();
        app.update(text_input::bind_keys);
        let (client, events) = service.client();
        let (editor, cx) =
            app.add_window_view(|window, cx| service.editor(client, events, window, cx));
        cx.simulate_resize(size(px(1440.), px(900.)));
        for theme in ["light", "dark"] {
            service.call("set_viewport", json!({"theme":theme}));
            for (ids, key, expected) in [
                (vec![arrow], "arrowType", Some("elbow")),
                (vec![arrow, "node"], "arrowType", Some("elbow")),
                (vec![arrow, "straight"], "arrowType", None),
                (vec!["node"], "roundness", Some("round")),
                (vec!["node", "straight"], "roundness", Some("round")),
                (vec!["node", "end"], "roundness", None),
            ] {
                service.call("select", json!({"ids":ids}));
                wait_for(cx, &editor, "geometry property selection", |editor| {
                    editor.ids() == ids
                        && editor
                            .snapshot
                            .as_ref()
                            .is_some_and(|s| s.ui["theme"] == theme)
                });
                cx.read_entity(&editor, |editor, _| {
                    let (targets, selected) = selection_targets(editor.elements(), &editor.ids());
                    let targets = if key == "roundness" {
                        &selected
                    } else {
                        &targets
                    };
                    assert_eq!(
                        current(editor, targets, key),
                        expected.map(|value| json!(value)),
                        "{key} for {ids:?}"
                    );
                });
                draw(cx, &editor);
                if let Some(directory) = captures.as_ref() {
                    let (image, scale) = cx.update(|window, _| {
                        (window.render_to_image().unwrap(), window.scale_factor())
                    });
                    let active = cx.read_entity(&editor, |editor, _| editor.palette().selected);
                    let choices: &[(&str, &str)] = if key == "arrowType" {
                        &[
                            ("sharp", "property:arrowType:\"sharp\""),
                            ("round", "property:arrowType:\"round\""),
                            ("elbow", "property:arrowType:\"elbow\""),
                        ]
                    } else {
                        &[
                            ("sharp", "property:roundness:\"sharp\""),
                            ("round", "property:roundness:\"round\""),
                        ]
                    };
                    for (value, selector) in choices {
                        let bounds = cx.debug_bounds(selector).unwrap();
                        let pixel = image
                            .get_pixel(
                                (f32::from(bounds.center().x) * scale).round() as u32,
                                ((f32::from(bounds.top()) + 3.) * scale).round() as u32,
                            )
                            .0;
                        let color = if expected == Some(*value) {
                            active
                        } else if theme == "dark" {
                            0x2e2d39
                        } else {
                            0xf6f6f9
                        };
                        assert_eq!(
                            &pixel[..3],
                            &[(color >> 16) as u8, (color >> 8) as u8, color as u8],
                            "{theme} {key} {value} for {ids:?}"
                        );
                    }
                    if ids.len() == 1 {
                        std::fs::create_dir_all(directory).unwrap();
                        image
                            .save(
                                std::path::Path::new(directory)
                                    .join(format!("bound-{key}-{theme}.png")),
                            )
                            .unwrap();
                    }
                }
            }
        }
        let final_state = service.call("get_state", json!({}));
        assert_eq!(final_state["dirty"], false);
        for key in ["canUndo", "canRedo"] {
            assert_eq!(final_state[key], before[key]);
        }
        for key in ["elements", "files"] {
            assert_eq!(final_state["document"][key], before["document"][key]);
        }
    }

    #[test]
    fn inspector_targets_keep_scene_order_and_include_bound_labels_once() {
        let elements = json!([
            {"id":"other","type":"rectangle"},
            {"id":"label-b","type":"text","containerId":"node-b"},
            {"id":"node-a","type":"rectangle"},
            {"id":"deleted","type":"rectangle","isDeleted":true},
            {"id":"label-a","type":"text","containerId":"node-a"},
            {"id":"node-b","type":"rectangle"}
        ]);
        let elements = elements.as_array().unwrap();
        let live = || {
            elements
                .iter()
                .filter(|element| element["isDeleted"] != true)
        };
        let ids = ["node-b", "node-a", "label-a", "deleted", "missing"].map(str::to_owned);
        let (targets, selected) = selection_targets(live(), &ids);
        let names = |elements: Vec<&Value>| {
            elements
                .iter()
                .map(|element| element["id"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(names(targets), ["label-b", "node-a", "label-a", "node-b"]);
        assert_eq!(names(selected), ["node-a", "label-a", "node-b"]);
        let (targets, selected) = selection_targets(live(), &[]);
        assert!(targets.is_empty() && selected.is_empty());
    }
}
