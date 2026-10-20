use gpui::{AssetSource, SharedString};
use std::{
    borrow::Cow,
    path::{Component, Path},
};

pub struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> anyhow::Result<Option<Cow<'static, [u8]>>> {
        let path = Path::new(path);
        if !path.starts_with("icons")
            || path
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            anyhow::bail!("Invalid application asset path");
        }
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("assets")
            .join(path);
        Ok(Some(Cow::Owned(std::fs::read(path)?)))
    }

    fn list(&self, _: &str) -> anyhow::Result<Vec<SharedString>> {
        Ok(vec![])
    }
}
