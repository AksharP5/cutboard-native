use crate::{
    ipc::Layer,
    render::{PaintedLayer, Renderer},
};
use anyhow::{Context as _, Result, ensure};
use gpui::{
    Animation, AnimationExt, AnyElement, BoxShadow, SharedString, canvas, div, hsla, prelude::*,
    px, rgb,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hint {
    svg: String,
    nonce: f64,
    fading: bool,
    fade_duration_ms: u64,
    position: Option<Position>,
}

#[derive(Deserialize)]
struct Position {
    left: f32,
    top: f32,
}

#[derive(Default)]
pub struct State {
    engine_pid: u32,
    hint: Option<Hint>,
    dismissed: Option<(u32, u64)>,
    renderer: Renderer,
    icon: Option<PaintedLayer>,
}

impl State {
    pub fn sync(&mut self, engine_pid: u32, value: &Value) -> Result<()> {
        let hint: Option<Hint> =
            serde_json::from_value(value.clone()).context("Invalid cursor hint")?;
        self.engine_pid = engine_pid;
        let Some(next) = hint else {
            self.hint = None;
            self.dismissed = None;
            return Ok(());
        };
        if self.dismissed == Some((engine_pid, next.nonce.to_bits())) {
            self.hint = None;
            return Ok(());
        }
        ensure!(next.nonce.is_finite(), "Invalid cursor hint identity");
        if let Some(position) = &next.position {
            ensure!(
                position.left.is_finite() && position.top.is_finite(),
                "Invalid cursor hint position"
            );
        }
        if self
            .hint
            .as_ref()
            .is_none_or(|current| current.svg != next.svg)
        {
            let svg = format!(
                "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"16\" height=\"16\" color=\"#e3e3e8\">{}</svg>",
                next.svg
            );
            let layer = Layer {
                id: "cursor-hint-icon".into(),
                version: json!(next.nonce),
                x: 0.,
                y: 0.,
                width: 16.,
                height: 16.,
                kind: None,
                pixel_snap: None,
                fixed_hole: None,
                svg: Arc::from(svg),
            };
            self.icon = self.renderer.prepare(&[layer], 1.)?.pop();
        }
        self.dismissed = None;
        self.hint = Some(next);
        Ok(())
    }

    pub fn active(&self) -> bool {
        self.hint.is_some()
    }

    pub fn dismiss(&mut self) -> bool {
        let Some(hint) = self.hint.take() else {
            return false;
        };
        self.dismissed = Some((self.engine_pid, hint.nonce.to_bits()));
        true
    }

    pub fn element(&self) -> Option<AnyElement> {
        let hint = self.hint.as_ref()?;
        let position = hint.position.as_ref()?;
        let icon = self.icon.clone()?;
        let fading = hint.fading;
        // Measured from pinned CursorHint.scss in Chromium: a 1rem icon with 0.375rem padding.
        let island = div()
            .id("cursor-hint")
            .debug_selector(|| "cursor-hint".into())
            .absolute()
            .left(px(position.left))
            .top(px(position.top))
            .size(px(28.))
            .p(px(6.))
            .bg(rgb(0x232329))
            .rounded(px(6.))
            .shadow(vec![
                BoxShadow::new(px(0.), px(0.), hsla(0., 0., 0., 0.17)).blur_radius(px(1.)),
                BoxShadow::new(px(0.), px(0.), hsla(0., 0., 0., 0.08)).blur_radius(px(3.)),
                BoxShadow::new(px(0.), px(7.), hsla(0., 0., 0., 0.05)).blur_radius(px(14.)),
            ])
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, _, window, _| {
                        if let Err(error) = icon.paint(bounds, 1., (0., 0.), false, window) {
                            eprintln!("Cursor hint paint failed: {error:#}");
                        }
                    },
                )
                .size(px(16.)),
            );
        if hint.fade_duration_ms == 0 {
            return Some(
                island
                    .opacity(if fading { 0. } else { 1. })
                    .into_any_element(),
            );
        }
        let key = SharedString::from(format!(
            "cursor-hint-{}-{}-{fading}",
            self.engine_pid,
            hint.nonce.to_bits()
        ));
        Some(
            island
                .with_animation(
                    key,
                    Animation::new(Duration::from_millis(hint.fade_duration_ms))
                        .with_easing(css_ease_out),
                    move |island, opacity| {
                        island.opacity(if fading { 1. - opacity } else { opacity })
                    },
                )
                .into_any_element(),
        )
    }
}

// CSS ease-out is cubic-bezier(0, 0, 0.58, 1). Invert its x coordinate before sampling y.
fn css_ease_out(progress: f32) -> f32 {
    if progress <= 0. {
        return 0.;
    }
    if progress >= 1. {
        return 1.;
    }
    let (mut low, mut high) = (0., 1.);
    for _ in 0..20 {
        let t = (low + high) / 2.;
        let x = 3. * 0.58 * (1. - t) * t * t + t * t * t;
        if x < progress {
            low = t;
        } else {
            high = t;
        }
    }
    let t = (low + high) / 2.;
    3. * (1. - t) * t * t + t * t * t
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hint(nonce: f64) -> Value {
        json!({"svg":"<svg viewBox=\"0 0 24 24\"><path d=\"M0 0L24 24\" stroke=\"currentColor\"/></svg>",
            "nonce":nonce,"fading":false,"fadeDurationMs":100,"position":{"left":116,"top":66}})
    }

    #[test]
    fn dismissal_survives_queued_metadata_and_is_scoped_to_the_source_engine() {
        let mut state = State::default();
        state.sync(1, &hint(0.25)).unwrap();
        assert!(state.active());
        assert!(state.dismiss());
        state.sync(1, &hint(0.25)).unwrap();
        assert!(!state.active());
        state.sync(1, &hint(0.5)).unwrap();
        assert!(state.active());
        state.dismiss();
        state.sync(2, &hint(0.5)).unwrap();
        assert!(state.active());
        state.sync(2, &Value::Null).unwrap();
        assert!(!state.active());
    }

    #[test]
    fn easing_matches_chromium_samples_of_the_source_css() {
        for (progress, opacity) in [
            (0., 0.),
            (0.25, 0.378138),
            (0.5, 0.684643),
            (0.75, 0.906535),
            (1., 1.),
        ] {
            assert!((css_ease_out(progress) - opacity).abs() < 0.00001);
        }
    }
}
