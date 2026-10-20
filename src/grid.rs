use anyhow::{Context, Result, bail};
use gpui::{Bounds, PathBuilder, Pixels, Window, point, px, rgb};
use serde::Deserialize;

#[derive(Clone, Deserialize)]
pub struct Line {
    x1: f32,
    y1: f32,
    x2: f32,
    y2: f32,
    width: f32,
    color: String,
    dash: Vec<f32>,
}

pub fn paint(lines: &[Line], bounds: Bounds<Pixels>, window: &mut Window) -> Result<()> {
    for line in lines {
        if ![line.x1, line.y1, line.x2, line.y2, line.width]
            .into_iter()
            .all(f32::is_finite)
            || line.width <= 0.
            || line
                .dash
                .iter()
                .any(|value| !value.is_finite() || *value <= 0.)
        {
            bail!("Invalid grid stroke");
        }
        let mut path = PathBuilder::stroke(px(line.width));
        if !line.dash.is_empty() {
            path = path.dash_array(&line.dash.iter().copied().map(px).collect::<Vec<_>>());
        }
        path.move_to(bounds.origin + point(px(line.x1), px(line.y1)));
        path.line_to(bounds.origin + point(px(line.x2), px(line.y2)));
        let color = line.color.strip_prefix('#').context("Invalid grid color")?;
        let color = if color.len() == 3 {
            color.chars().flat_map(|c| [c, c]).collect::<String>()
        } else {
            color.to_owned()
        };
        window.paint_path(
            path.build()?,
            rgb(u32::from_str_radix(&color, 16).context("Invalid grid color")?),
        );
    }
    Ok(())
}
