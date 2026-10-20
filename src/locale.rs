use gpui::SharedString;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize)]
pub struct Language {
    pub code: String,
    pub label: String,
    #[serde(default)]
    pub rtl: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocaleData {
    language: Language,
    languages: Vec<Language>,
    translations: HashMap<String, String>,
    english_keys: HashMap<String, String>,
}

#[derive(Default)]
pub struct Locale {
    data: Option<LocaleData>,
}

impl Locale {
    pub fn update(&mut self, value: &Value) -> serde_json::Result<()> {
        self.data = Some(serde_json::from_value(value.clone())?);
        Ok(())
    }

    pub fn code(&self) -> &str {
        self.data.as_ref().map_or("en", |data| &data.language.code)
    }

    pub fn rtl(&self) -> bool {
        self.data.as_ref().is_some_and(|data| data.language.rtl)
    }

    pub fn languages(&self) -> &[Language] {
        self.data.as_ref().map_or(&[], |data| &data.languages)
    }

    pub fn text(&self, key: &str, fallback: &str) -> SharedString {
        self.data
            .as_ref()
            .and_then(|data| data.translations.get(key))
            .filter(|text| !text.is_empty())
            .map_or_else(|| fallback.to_owned(), Clone::clone)
            .into()
    }

    /// English lookup only uses source keys whose English text is unique.
    pub fn label(&self, english: &str) -> SharedString {
        self.data
            .as_ref()
            .and_then(|data| data.english_keys.get(english))
            .map_or_else(|| english.to_owned().into(), |key| self.text(key, english))
    }

    pub fn tool(&self, tool: &str, fallback: &str) -> SharedString {
        self.text(&format!("toolBar.{tool}"), fallback)
    }

    pub fn text_with(
        &self,
        key: &str,
        fallback: &str,
        replacements: &[(&str, &str)],
    ) -> SharedString {
        let mut text = self.text(key, fallback).to_string();
        for (key, value) in replacements {
            text = text.replacen(&format!("{{{{{key}}}}}"), value, 1);
        }
        text.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn source_keys_take_precedence_and_native_labels_have_an_explicit_fallback() {
        let mut locale = Locale::default();
        assert_eq!(locale.label("Assets"), "Assets");
        locale.update(&json!({
            "language":{"code":"fr-FR","label":"Français"},
            "languages":[{"code":"fr-FR","label":"Français"},{"code":"ar-SA","label":"العربية","rtl":true}],
            "translations":{"labels.copy":"Copier","labels.cancel":"Annuler","toolBar.rectangle":"Rectangle","fixture.template":"{{name}} and {{name}}"},
            "englishKeys":{"Copy":"labels.copy"}
        })).unwrap();
        assert_eq!(locale.code(), "fr-FR");
        assert!(!locale.rtl());
        assert!(locale.languages()[1].rtl);
        assert_eq!(locale.label("Copy"), "Copier");
        assert_eq!(locale.label("Cancel"), "Cancel");
        assert_eq!(locale.text("labels.cancel", "Cancel"), "Annuler");
        assert_eq!(locale.tool("rectangle", "Box"), "Rectangle");
        assert_eq!(locale.text("native.assets", "Assets"), "Assets");
        assert_eq!(
            locale.text_with("fixture.template", "", &[("name", "Akshar")]),
            "Akshar and {{name}}"
        );
        assert!(locale.update(&json!({"language":{}})).is_err());
        assert_eq!(locale.label("Copy"), "Copier");
    }
}
