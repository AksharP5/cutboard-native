use gpui::{ClipboardItem, Context, Div, ElementId, div, prelude::*, px, rgb};
use serde_json::{Value, json};

use super::Editor;

fn heading(editor: &Editor, title: &str) -> Div {
    div()
        .text_size(px(12.))
        .text_color(rgb(editor.palette().muted))
        .child(editor.locale.label(title))
}

fn current(editor: &Editor, targets: &[&Value], key: &str) -> Option<Value> {
    let value = |element: &Value| match key {
        "roundness" => Some(json!(if element["roundness"].is_null() {
            "sharp"
        } else {
            "round"
        })),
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
    defaults.and_then(value)
}

fn apply(editor: &Editor, key: &str, value: Value) {
    let action = match key {
        "fontFamily" => Some(("changeFontFamily", json!({"currentItemFontFamily":value}))),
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
    let font_families = (key == "fontFamily").then(|| {
        std::rc::Rc::new(
            options
                .iter()
                .filter_map(|(_, value)| value.as_u64())
                .collect::<Vec<_>>(),
        )
    });
    div()
        .flex()
        .flex_wrap()
        .gap_1()
        .children(options.iter().map(|(label, value)| {
            let value = value.clone();
            editor
                .button(
                    ElementId::Name(format!("property:{key}:{value}").into()),
                    (*label).to_owned(),
                    selected.as_ref() == Some(&value),
                )
                .block_mouse_except_scroll()
                .debug_selector(|| format!("property:{key}:{value}"))
                .px_2()
                .py_1()
                .when_some(font_families.clone(), |button, families| {
                    let family = value.as_u64().expect("Font choices have numeric families");
                    button
                        .on_hover(cx.listener(move |editor, hovered, _, _| {
                            if *hovered {
                                editor.preview_font(Some(family));
                            } else if editor.hovered_font == Some(family) {
                                editor.preview_font(None);
                            }
                        }))
                        .on_key_down(cx.listener(
                            move |editor, event: &gpui::KeyDownEvent, window, cx| {
                                let current = editor.hovered_font.unwrap_or(family);
                                match event.keystroke.key.as_str() {
                                    "up" | "down" => {
                                        let index = families
                                            .iter()
                                            .position(|id| *id == current)
                                            .unwrap_or(0);
                                        let next = if event.keystroke.key == "down" {
                                            (index + 1) % families.len()
                                        } else {
                                            (index + families.len() - 1) % families.len()
                                        };
                                        editor.preview_font(Some(families[next]));
                                    }
                                    "enter" => {
                                        apply(editor, key, json!(current));
                                        editor.hovered_font = None;
                                    }
                                    "escape" => {
                                        editor.preview_font(None);
                                    }
                                    _ => return,
                                }
                                if matches!(event.keystroke.key.as_str(), "enter" | "escape") {
                                    if matches!(editor.dialog, Some(super::Dialog::Text { .. })) {
                                        editor.focus_active_text(window, cx);
                                    } else {
                                        editor.focus.focus(window, cx);
                                    }
                                }
                                window.prevent_default();
                                cx.stop_propagation();
                            },
                        ))
                })
                .on_click(cx.listener(move |editor, _, window, cx| {
                    apply(editor, key, value.clone());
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
    editor
        .button(
            ElementId::Name(format!("property-action:{name}").into()),
            label.to_owned(),
            false,
        )
        .block_mouse_except_scroll()
        .debug_selector(|| format!("property-action:{name}"))
        .px_2()
        .py_1()
        .on_click(cx.listener(move |editor, _, window, cx| {
            editor.client.send("run_action", json!({"name":name}));
            editor.focus_active_text(window, cx);
        }))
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
    div()
        .flex()
        .flex_col()
        .gap_1()
        .child(heading(editor, label))
        .child(
            div()
                .flex()
                .gap_2()
                .children(colors.iter().enumerate().map(|(index, color)| {
                    let color = *color;
                    let palette = editor.palette();
                    let fill = u32::from_str_radix(color.trim_start_matches('#'), 16)
                        .unwrap_or(palette.panel);
                    div()
                        .id(ElementId::Name(format!("swatch:{key}:{index}").into()))
                        .debug_selector(|| format!("swatch:{key}:{index}"))
                        .role(gpui::Role::Button)
                        .aria_label(format!("{} {color}", editor.locale.label(label)))
                        .focusable()
                        .tab_stop(true)
                        .size(px(26.))
                        .rounded_md()
                        .bg(rgb(fill))
                        .border_2()
                        .border_color(rgb(if selected == Some(json!(color)) {
                            palette.accent
                        } else {
                            palette.border
                        }))
                        .cursor_pointer()
                        .on_click(cx.listener(move |editor, _, window, cx| {
                            editor.style(key, json!(color));
                            editor.focus_active_text(window, cx);
                        }))
                })),
        )
        .child(field(editor, targets, cx, key, "Custom"))
}

/// Native controls share the engine's document commands with CLI and MCP.
/// Semantic changes use upstream actions; raw property edits use the shared field editor.
pub fn inspector(editor: &Editor, cx: &mut Context<Editor>) -> Div {
    let palette = editor.palette();
    let ids = editor.ids();
    let targets = editor
        .elements()
        .filter(|element| {
            element["id"]
                .as_str()
                .is_some_and(|id| ids.iter().any(|selected| selected == id))
                || element["containerId"]
                    .as_str()
                    .is_some_and(|id| ids.iter().any(|selected| selected == id))
        })
        .collect::<Vec<_>>();
    let selected_targets = targets
        .iter()
        .copied()
        .filter(|element| {
            element["id"]
                .as_str()
                .is_some_and(|id| ids.iter().any(|selected| selected == id))
        })
        .collect::<Vec<_>>();
    let contains = |kind: &str| targets.iter().any(|element| element["type"] == kind);
    let text = editor.tool() == "text"
        || editor.tool() == "stickynote"
        || contains("text")
        || contains("stickynote");
    let linear = matches!(editor.tool(), "arrow" | "line") || contains("arrow") || contains("line");
    let image = contains("image");
    let frame = contains("frame") || contains("magicframe");
    let selected = !ids.is_empty();
    let mut body = div()
        .id("properties-scroll")
        .size_full()
        .overflow_y_scroll()
        .flex()
        .flex_col()
        .gap_3()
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
    body = body
        .child(colors(
            editor,
            &targets,
            cx,
            "strokeColor",
            "Stroke",
            &["#1e1e1e", "#e03131", "#2f9e44", "#1971c2", "#f08c00"],
        ))
        .child(colors(
            editor,
            &targets,
            cx,
            "backgroundColor",
            "Background",
            &["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99"],
        ));

    if !text || linear {
        body = body
            .child(heading(editor, "Fill"))
            .child(choices(
                editor,
                &targets,
                cx,
                "fillStyle",
                &[
                    ("Hatch", json!("hachure")),
                    ("Cross", json!("cross-hatch")),
                    ("Solid", json!("solid")),
                    ("Zigzag", json!("zigzag")),
                ],
            ))
            .child(heading(editor, "Stroke"))
            .child(choices(
                editor,
                &targets,
                cx,
                "strokeStyle",
                &[
                    ("Solid", json!("solid")),
                    ("Dashed", json!("dashed")),
                    ("Dotted", json!("dotted")),
                ],
            ))
            .child(choices(
                editor,
                &targets,
                cx,
                "strokeWidth",
                &[
                    ("Thin", json!(1)),
                    ("Medium", json!(2)),
                    ("Thick", json!(4)),
                ],
            ))
            .child(field(editor, &targets, cx, "strokeWidth", "Width"))
            .child(heading(editor, "Sloppiness"))
            .child(choices(
                editor,
                &targets,
                cx,
                "roughness",
                &[
                    ("Architect", json!(0)),
                    ("Artist", json!(1)),
                    ("Cartoonist", json!(2)),
                ],
            ))
            .child(field(editor, &targets, cx, "roughness", "Custom"))
            .child(heading(editor, "Edges"))
            .child(choices(
                editor,
                &targets,
                cx,
                "roundness",
                &[("Sharp", json!("sharp")), ("Round", json!("round"))],
            ));
    }
    body = body
        .child(heading(editor, "Opacity"))
        .child(choices(
            editor,
            &targets,
            cx,
            "opacity",
            &[
                ("0", json!(0)),
                ("25", json!(25)),
                ("50", json!(50)),
                ("75", json!(75)),
                ("100", json!(100)),
            ],
        ))
        .child(field(editor, &targets, cx, "opacity", "Percent"));

    if text {
        let fonts = super::text_input::native_font_choices()
            .map(|(name, id)| (name, json!(id)))
            .collect::<Vec<_>>();
        body = body
            .child(heading(editor, "Font"))
            .child(choices(editor, &targets, cx, "fontFamily", &fonts))
            .child(choices(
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
            ))
            .child(field(editor, &targets, cx, "fontSize", "Size"))
            .child(heading(editor, "Text alignment"))
            .child(choices(
                editor,
                &targets,
                cx,
                "textAlign",
                &[
                    ("Left", json!("left")),
                    ("Center", json!("center")),
                    ("Right", json!("right")),
                ],
            ))
            .child(choices(
                editor,
                &targets,
                cx,
                "verticalAlign",
                &[
                    ("Top", json!("top")),
                    ("Middle", json!("middle")),
                    ("Bottom", json!("bottom")),
                ],
            ))
            .child(field(editor, &targets, cx, "lineHeight", "Line height"));
        if selected {
            body = body.child(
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
    if linear {
        body = body.child(heading(editor, "Arrow type")).child(choices(
            editor,
            &targets,
            cx,
            "arrowType",
            &[
                ("Straight", json!("sharp")),
                ("Curved", json!("round")),
                ("Elbow", json!("elbow")),
            ],
        ));
        let arrowheads = [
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
        ];
        body = body
            .child(heading(editor, "Start arrowhead"))
            .child(choices(editor, &targets, cx, "startArrowhead", &arrowheads))
            .child(heading(editor, "End arrowhead"))
            .child(choices(editor, &targets, cx, "endArrowhead", &arrowheads));
        if selected {
            body = body
                .child(action(editor, cx, "toggleLinearEditor", "Edit points"))
                .child(action(editor, cx, "togglePolygon", "Close polygon"));
        }
    }
    if selected {
        body = body.child(heading(editor, "Position and size"));
        for pair in [
            [("x", "X"), ("y", "Y")],
            [("width", "Width"), ("height", "Height")],
        ] {
            body = body.child(
                div().flex().flex_wrap().gap_1().children(
                    pair.into_iter()
                        .map(|(key, label)| field(editor, &selected_targets, cx, key, label)),
                ),
            );
        }
        body = body.child(field(
            editor,
            &selected_targets,
            cx,
            "angle",
            "Angle in radians",
        ));
        if frame {
            body = body.child(field(editor, &targets, cx, "name", "Frame name"));
        }
        body = body
            .child(heading(editor, "Arrange"))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_1()
                    .child(action(editor, cx, "sendToBack", "Back"))
                    .child(action(editor, cx, "sendBackward", "Backward"))
                    .child(action(editor, cx, "bringForward", "Forward"))
                    .child(action(editor, cx, "bringToFront", "Front")),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_1()
                    .child(action(editor, cx, "flipHorizontal", "Flip horizontal"))
                    .child(action(editor, cx, "flipVertical", "Flip vertical")),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_1()
                    .child(action(editor, cx, "group", "Group"))
                    .child(action(editor, cx, "ungroup", "Ungroup"))
                    .child(action(editor, cx, "toggleElementLock", "Lock or unlock")),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_1()
                    .child(action(editor, cx, "copyStyles", "Copy style"))
                    .child(action(editor, cx, "pasteStyles", "Paste style")),
            );
        if ids.len() >= 2 {
            body = body.child(heading(editor, "Align"));
            for (axis, label) in [("x", "Horizontal"), ("y", "Vertical")] {
                body = body.child(
                    div().flex().flex_wrap().gap_1().children(
                        [("start", "Start"), ("center", "Center"), ("end", "End")]
                            .into_iter()
                            .map(|(position, name)| {
                                editor
                                    .button(
                                        ElementId::Name(format!("align:{axis}:{position}").into()),
                                        format!("{label} {name}"),
                                        false,
                                    )
                                    .block_mouse_except_scroll()
                                    .px_2()
                                    .py_1()
                                    .on_click(cx.listener(move |editor, _, _, _| {
                                        editor
                                            .client
                                            .send("align", json!({"axis":axis,"position":position}))
                                    }))
                            }),
                    ),
                );
            }
            if ids.len() >= 3 {
                body = body.child(heading(editor, "Distribute")).child(
                    div().flex().flex_wrap().gap_1().children(
                        [("x", "Horizontally"), ("y", "Vertically")]
                            .into_iter()
                            .map(|(axis, label)| {
                                editor
                                    .button(
                                        ElementId::Name(format!("distribute:{axis}").into()),
                                        label,
                                        false,
                                    )
                                    .block_mouse_except_scroll()
                                    .px_2()
                                    .py_1()
                                    .on_click(cx.listener(move |editor, _, _, _| {
                                        editor.client.send("distribute", json!({"axis":axis}))
                                    }))
                            }),
                    ),
                );
            }
        }
        if image {
            body = body.child(heading(editor, "Image"))
                .child(action(editor, cx, "cropEditor", "Crop image"))
                .child(editor.button("uncrop-image", "Reset crop", false).block_mouse_except_scroll().px_2().py_1().on_click(cx.listener(|editor, _, _, _| {
                    let commands = editor.elements().filter(|element| element["type"] == "image" && element["id"].as_str().is_some_and(|id| editor.ids().iter().any(|selected| selected == id)))
                        .map(|element| json!({"method":"uncrop_image","params":{"id":element["id"]}})).collect::<Vec<_>>();
                    if !commands.is_empty() { editor.client.send("batch", json!({"commands":commands})); }
                })));
        }
        if frame {
            body = body.child(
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
    let panel = div()
        .absolute()
        .occlude()
        .top(px(76.))
        .left_4()
        .bottom(px(80.))
        .w(px(252.))
        .bg(rgb(palette.panel))
        .rounded_lg()
        .border_1()
        .border_color(rgb(palette.border))
        .overflow_hidden()
        .child(body);
    editor
        .viewport
        .observe(super::viewport::UiName::StylesPanel, panel)
}
