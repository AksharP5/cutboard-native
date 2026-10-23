use gpui::{Bounds, PathBuilder, Pixels, Point, Window, fill, point, px, rgb, rgba, size};
use serde_json::Value;

pub fn paint(
    ui: &Value,
    bounds: Bounds<Pixels>,
    zoom: f32,
    scroll: (f64, f64),
    canvas_scroll: (f64, f64),
    accent: u32,
    window: &mut Window,
) {
    if ui["viewMode"] == true {
        return;
    }
    let source_linear = ui["linearFeedbackLayer"].is_object();
    let screen = |x: f64, y: f64, scroll: (f64, f64)| {
        point(
            bounds.left() + px(((x + scroll.0) * zoom as f64) as f32),
            bounds.top() + px(((y + scroll.1) * zoom as f64) as f32),
        )
    };
    let line = |points: Vec<(f64, f64)>, closed: bool, scroll: (f64, f64), window: &mut Window| {
        let mut path = PathBuilder::stroke(px(1.));
        for (i, (x, y)) in points.iter().enumerate() {
            if i == 0 {
                path.move_to(screen(*x, *y, scroll));
            } else {
                path.line_to(screen(*x, *y, scroll));
            }
        }
        if closed {
            path.close();
        }
        if let Ok(path) = path.build() {
            window.paint_path(path, rgb(accent));
        }
    };
    if !source_linear && let Some(outlines) = ui["selectionOutlines"].as_array() {
        for outline in outlines {
            let Some(coords) = outline["coords"]
                .as_array()
                .filter(|coords| coords.len() == 6)
            else {
                continue;
            };
            let [x1, y1, x2, y2, cx, cy] =
                std::array::from_fn(|index| coords[index].as_f64().unwrap_or(0.));
            let a = outline["angle"].as_f64().unwrap_or(0.);
            let (sin, cos) = a.sin_cos();
            let padding = outline["padding"].as_f64().unwrap_or(4.) / zoom as f64;
            line(
                [
                    (x1 - padding, y1 - padding),
                    (x2 + padding, y1 - padding),
                    (x2 + padding, y2 + padding),
                    (x1 - padding, y2 + padding),
                ]
                .into_iter()
                .map(|(x, y)| {
                    let dx = x - cx;
                    let dy = y - cy;
                    (cx + dx * cos - dy * sin, cy + dx * sin + dy * cos)
                })
                .collect(),
                true,
                canvas_scroll,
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
            canvas_scroll,
            window,
        );
    }
    for field in ["handles", "linearPoints", "linearMidpoints"] {
        if source_linear || field == "handles" && ui["editingTextId"].is_string() {
            continue;
        }
        if let Some(handles) = ui[field].as_array() {
            for h in handles {
                let (Some(x), Some(y)) = (h["x"].as_f64(), h["y"].as_f64()) else {
                    continue;
                };
                let b = if field == "handles" {
                    Bounds::new(
                        screen(x, y, canvas_scroll),
                        size(
                            px((h["width"].as_f64().unwrap_or(8.) * zoom as f64) as f32),
                            px((h["height"].as_f64().unwrap_or(8.) * zoom as f64) as f32),
                        ),
                    )
                } else {
                    Bounds::new(
                        screen(x, y, canvas_scroll) - point(px(4.), px(4.)),
                        size(px(8.), px(8.)),
                    )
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
        let p0 = screen(
            m[0].as_f64().unwrap_or(0.),
            m[1].as_f64().unwrap_or(0.),
            canvas_scroll,
        );
        let p1 = screen(
            m[2].as_f64().unwrap_or(0.),
            m[3].as_f64().unwrap_or(0.),
            canvas_scroll,
        );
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
            scroll,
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
                    canvas_scroll,
                    window,
                );
            }
        }
    }
    for (field, color) in [
        ("laserOutlines", rgba(0xff0000ff)),
        (
            "eraserOutlines",
            rgba(if ui["theme"] == "dark" {
                0xffffff33
            } else {
                0x00000033
            }),
        ),
    ] {
        let Some(outlines) = ui[field].as_array() else {
            continue;
        };
        for outline in outlines {
            let Some(points) = outline.as_array().filter(|p| p.len() >= 4) else {
                continue;
            };
            let points = points
                .iter()
                .filter_map(|p| Some(screen(p[0].as_f64()?, p[1].as_f64()?, scroll)))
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
                window.paint_path(path, color);
            }
        }
    }
}
