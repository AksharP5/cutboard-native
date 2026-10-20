use super::*;

struct Field {
    name: String,
    label: String,
    schema: Value,
    required: bool,
    input: Option<gpui::Entity<TextInput>>,
    value: Value,
}

pub struct ActionForm {
    fields: Vec<Field>,
    object: bool,
    dark: bool,
}
pub struct Submit;
impl gpui::EventEmitter<Submit> for ActionForm {}

impl ActionForm {
    pub fn new(schema: &Value, dark: bool, cx: &mut Context<Self>) -> Self {
        let object = schema["type"] == "object";
        let entries = if object {
            schema["properties"]
                .as_object()
                .map(|p| {
                    p.iter()
                        .map(|(key, value)| (key.clone(), value.clone()))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        } else {
            vec![(String::new(), schema.clone())]
        };
        let required_names = schema["required"].as_array();
        let fields = entries
            .into_iter()
            .filter(|(name, _)| name != "currentHoveredFontFamily")
            .map(|(name, schema)| {
                let mut schema = normalize_schema(&schema);
                if name == "currentItemFontFamily" {
                    let catalog: Value =
                        serde_json::from_str(include_str!("../assets/fonts/catalog.json"))
                            .expect("Font catalog must be valid");
                    schema["enum"] = Value::Array(
                        catalog["fonts"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|f| f["id"].clone())
                            .collect(),
                    );
                    schema["default"] = json!(5);
                }
                let required = !object
                    || required_names.is_some_and(|keys| keys.iter().any(|key| key == &name));
                let value = schema
                    .get("default")
                    .cloned()
                    .or_else(|| schema["enum"].as_array().and_then(|a| a.first()).cloned())
                    .unwrap_or_else(|| {
                        if schema["type"] == "boolean" {
                            json!(false)
                        } else {
                            Value::Null
                        }
                    });
                let input = if schema["enum"].is_array() || schema["type"] == "boolean" {
                    None
                } else {
                    let content = if value.is_null() {
                        String::new()
                    } else {
                        value
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| value.to_string())
                    };
                    let input = cx.new(|cx| {
                        let mut input = TextInput::new(&content, cx);
                        input.single_line = true;
                        input
                    });
                    cx.subscribe(&input, |_, _, _: &text_input::TextInputEvent, cx| {
                        cx.emit(Submit)
                    })
                    .detach();
                    Some(input)
                };
                let label = match name.as_str() {
                    "currentItemFontFamily" => "Font family".to_owned(),
                    "currentItemBackgroundColor" => "Background color".to_owned(),
                    "viewBackgroundColor" => "Canvas color".to_owned(),
                    "" => "Value".to_owned(),
                    _ => {
                        let mut label = String::new();
                        for (index, ch) in name.chars().enumerate() {
                            if ch.is_uppercase() && index > 0 {
                                label.push(' ');
                            }
                            label.extend(if index == 0 {
                                ch.to_uppercase().collect::<Vec<_>>()
                            } else {
                                vec![ch.to_ascii_lowercase()]
                            });
                        }
                        label
                    }
                };
                Field {
                    name,
                    label,
                    schema,
                    required,
                    input,
                    value,
                }
            })
            .collect::<Vec<_>>();
        Self {
            fields,
            object,
            dark,
        }
    }

    pub fn value(&self, cx: &App) -> anyhow::Result<Value> {
        let mut object = serde_json::Map::new();
        for field in &self.fields {
            let value = if let Some(input) = &field.input {
                let text = input.read(cx).content.to_string();
                if text.is_empty() && !field.required {
                    continue;
                }
                match field.schema["type"].as_str() {
                    Some("number" | "integer") => {
                        let value = serde_json::from_str::<Value>(&text)
                            .map_err(|_| anyhow::anyhow!("Enter a number for {}", field.label))?;
                        anyhow::ensure!(value.is_number(), "Enter a number for {}", field.label);
                        value
                    }
                    Some("string") | None => json!(text),
                    _ => anyhow::bail!("Use the inspector to change {}", field.label),
                }
            } else {
                field.value.clone()
            };
            if !self.object {
                return Ok(value);
            }
            object.insert(field.name.clone(), value);
        }
        Ok(Value::Object(object))
    }

    pub fn focus_handle(&self, cx: &App) -> Option<FocusHandle> {
        self.fields
            .iter()
            .find_map(|f| f.input.as_ref())
            .map(|input| input.focus_handle(cx))
    }
}

impl Render for ActionForm {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = Palette::new(self.dark);
        let mut form = div().flex().flex_col().gap_3();
        for (index, field) in self.fields.iter().enumerate() {
            let mut row = div().flex().flex_col().gap_2().child(field.label.clone());
            if let Some(options) = field.schema["enum"].as_array() {
                row = row.child(div().flex().flex_wrap().gap_1().children(
                    options.iter().enumerate().map(|(option, value)| {
                        let value = value.clone();
                        let selected = field.value == value;
                        let label = if field.name == "currentItemFontFamily" {
                            text_input::native_font_family(value.as_u64().unwrap_or(5))
                                .trim_start_matches("Cutboard Native ")
                                .to_owned()
                        } else if value.is_null() {
                            "None".to_owned()
                        } else {
                            value
                                .as_str()
                                .map(str::to_owned)
                                .unwrap_or_else(|| value.to_string())
                        };
                        div()
                            .id(format!("choice-{index}-{option}"))
                            .role(gpui::Role::Button)
                            .aria_label(label.clone())
                            .focusable()
                            .tab_stop(true)
                            .px_2()
                            .py_1()
                            .rounded_md()
                            .when(selected, |d| d.bg(rgb(palette.selected)))
                            .hover(move |d| d.bg(rgb(palette.selected)))
                            .child(label)
                            .on_click(cx.listener(move |form, _, _, cx| {
                                form.fields[index].value = value.clone();
                                cx.notify();
                            }))
                    }),
                ));
            } else if field.schema["type"] == "boolean" {
                let checked = field.value == true;
                row = row.child(
                    div()
                        .id(format!("check-{index}"))
                        .role(gpui::Role::CheckBox)
                        .aria_toggled(if checked {
                            gpui::accesskit::Toggled::True
                        } else {
                            gpui::accesskit::Toggled::False
                        })
                        .aria_label(field.label.clone())
                        .focusable()
                        .tab_stop(true)
                        .px_2()
                        .py_1()
                        .child(if checked { "Enabled" } else { "Disabled" })
                        .on_click(cx.listener(move |form, _, _, cx| {
                            form.fields[index].value = json!(!checked);
                            cx.notify();
                        })),
                );
            } else if let Some(input) = &field.input {
                row = row.child(
                    div()
                        .border_1()
                        .border_color(rgb(palette.border))
                        .rounded_md()
                        .child(input.clone()),
                );
            }
            form = form.child(row);
        }
        form
    }
}

fn normalize_schema(schema: &Value) -> Value {
    if let Some(choices) = schema["anyOf"]
        .as_array()
        .or_else(|| schema["oneOf"].as_array())
        && let Some(base) = choices.iter().find(|s| s["type"] != "null")
    {
        let mut base = base.clone();
        if choices.iter().any(|s| s["type"] == "null")
            && let Some(options) = base["enum"].as_array_mut()
        {
            options.push(Value::Null);
        }
        return base;
    }
    schema.clone()
}
