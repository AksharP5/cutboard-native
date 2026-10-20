use gpui::{Bounds, PathBuilder, Pixels, Point, Window, fill, point, px, rgb, rgba, size};
use serde_json::Value;

pub fn paint(
    ui: &Value,
    elements: &[Value],
    bounds: Bounds<Pixels>,
    zoom: f32,
    scroll: (f64, f64),
    accent: u32,
    window: &mut Window,
) {
    if ui["viewMode"] == true {
        return;
    }
    let screen = |x: f64, y: f64| {
        point(
            bounds.left() + px(((x + scroll.0) * zoom as f64) as f32),
            bounds.top() + px(((y + scroll.1) * zoom as f64) as f32),
        )
    };
    let line = |points: Vec<(f64, f64)>, closed: bool, window: &mut Window| {
        let mut path = PathBuilder::stroke(px(1.));
        for (i, (x, y)) in points.iter().enumerate() {
            if i == 0 {
                path.move_to(screen(*x, *y));
            } else {
                path.line_to(screen(*x, *y));
            }
        }
        if closed {
            path.close();
        }
        if let Ok(path) = path.build() {
            window.paint_path(path, rgb(accent));
        }
    };
    if let Some(ids) = ui["selectedIds"].as_array() {
        for e in elements.iter().filter(|e| ids.contains(&e["id"])) {
            let x = e["x"].as_f64().unwrap_or(0.);
            let y = e["y"].as_f64().unwrap_or(0.);
            let w = e["width"].as_f64().unwrap_or(0.);
            let h = e["height"].as_f64().unwrap_or(0.);
            let a = e["angle"].as_f64().unwrap_or(0.);
            let (sin, cos) = a.sin_cos();
            let padding = 4. / zoom as f64;
            line(
                [
                    (-padding, -padding),
                    (w + padding, -padding),
                    (w + padding, h + padding),
                    (-padding, h + padding),
                ]
                .into_iter()
                .map(|(dx, dy)| {
                    let dx = dx - w / 2.;
                    let dy = dy - h / 2.;
                    (
                        x + w / 2. + dx * cos - dy * sin,
                        y + h / 2. + dx * sin + dy * cos,
                    )
                })
                .collect(),
                true,
                window,
            );
        }
    }
    if ui["selectedIds"]
        .as_array()
        .is_some_and(|ids| ids.len() > 1)
        && let Some(bounds) = ui["selectionBounds"]
            .as_array()
            .filter(|bounds| bounds.len() == 4)
    {
        let [x0, y0, x1, y1] = std::array::from_fn(|index| bounds[index].as_f64().unwrap_or(0.));
        let padding = 4. / zoom as f64;
        line(
            vec![
                (x0 - padding, y0 - padding),
                (x1 + padding, y0 - padding),
                (x1 + padding, y1 + padding),
                (x0 - padding, y1 + padding),
            ],
            true,
            window,
        );
    }
    for field in ["handles", "linearPoints", "linearMidpoints"] {
        if field == "handles" && ui["editingTextId"].is_string() {
            continue;
        }
        if let Some(handles) = ui[field].as_array() {
            for h in handles {
                let (Some(x), Some(y)) = (h["x"].as_f64(), h["y"].as_f64()) else {
                    continue;
                };
                let b = if field == "handles" {
                    Bounds::new(
                        screen(x, y),
                        size(
                            px((h["width"].as_f64().unwrap_or(8.) * zoom as f64) as f32),
                            px((h["height"].as_f64().unwrap_or(8.) * zoom as f64) as f32),
                        ),
                    )
                } else {
                    Bounds::new(screen(x, y) - point(px(4.), px(4.)), size(px(8.), px(8.)))
                };
                let mut quad = fill(
                    b,
                    rgb(if h["selected"] == true {
                        accent
                    } else {
                        0xffffff
                    }),
                );
                quad.border_color = rgb(accent).into();
                quad.border_widths = gpui::Edges::all(px(1.));
                if h["kind"] == "rotation" || field != "handles" {
                    quad.corner_radii = gpui::Corners::all(px(8.));
                }
                window.paint_quad(quad);
            }
        }
    }
    if let Some(m) = ui["marquee"].as_array().filter(|m| m.len() == 4) {
        let p0 = screen(m[0].as_f64().unwrap_or(0.), m[1].as_f64().unwrap_or(0.));
        let p1 = screen(m[2].as_f64().unwrap_or(0.), m[3].as_f64().unwrap_or(0.));
        let b = Bounds::new(
            point(p0.x.min(p1.x), p0.y.min(p1.y)),
            size((p1.x - p0.x).abs(), (p1.y - p0.y).abs()),
        );
        window.paint_quad(fill(b, rgba((accent << 8) | 0x18)));
        window.paint_quad(gpui::outline(b, rgb(accent), gpui::BorderStyle::Solid));
    }
    if let Some(points) = ui["lassoPath"].as_array() {
        line(
            points
                .iter()
                .filter_map(|p| Some((p[0].as_f64()?, p[1].as_f64()?)))
                .collect(),
            false,
            window,
        );
    }
    if let Some(lines) = ui["snapLines"].as_array() {
        for guide in lines {
            if let Some(points) = guide["points"].as_array() {
                line(
                    points
                        .iter()
                        .filter_map(|p| Some((p[0].as_f64()?, p[1].as_f64()?)))
                        .collect(),
                    false,
                    window,
                );
            }
        }
    }
    if let Some(outlines) = ui["laserOutlines"].as_array() {
        for outline in outlines {
            let Some(points) = outline.as_array().filter(|p| p.len() >= 4) else {
                continue;
            };
            let points = points
                .iter()
                .filter_map(|p| Some(screen(p[0].as_f64()?, p[1].as_f64()?)))
                .collect::<Vec<_>>();
            if points.len() < 4 {
                continue;
            }
            // Match upstream getSvgPathFromStroke's Q/T midpoint path.
            let round = |p: Point<Pixels>| {
                point(
                    px((f32::from(p.x) * 100.).round() / 100.),
                    px((f32::from(p.y) * 100.).round() / 100.),
                )
            };
            let mut path = PathBuilder::fill();
            path.move_to(round(points[0]));
            let mut control = round(points[1]);
            let mut target = round((points[1] + points[2]) / 2.);
            path.curve_to(target, control);
            for pair in points[2..].windows(2) {
                control = target * 2. - control;
                target = round((pair[0] + pair[1]) / 2.);
                path.curve_to(target, control);
            }
            path.close();
            if let Ok(path) = path.build() {
                window.paint_path(path, rgb(0xff0000));
            }
        }
    }
}
