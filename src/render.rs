use anyhow::{Context, Result, bail};
use gpui::{
    Bounds, ContentMask, FillOptions, FillRule, PathBuilder, PathStyle, Pixels, Rgba, Window,
    point, px, size,
};
use resvg::{tiny_skia, usvg};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

const TILE_SIZE: u32 = 1024;
const GUTTER: u32 = 2;
const RASTER_BUDGET: usize = 128 * 1024 * 1024;

#[derive(Clone, Hash, PartialEq, Eq)]
struct DrawingKey {
    id: String,
    version: String,
}

struct Drawing {
    tree: usvg::Tree,
    vectors: bool,
    meshes: Mutex<Option<Meshes>>,
}

struct Meshes {
    scale: f32,
    paths: Option<Arc<Vec<PaintPath>>>,
}

#[derive(Clone)]
struct PaintPath {
    path: gpui::Path<Pixels>,
    color: Rgba,
}

#[derive(Clone, Copy, Debug)]
struct RasterRegion {
    left: f32,
    top: f32,
    width: f32,
    height: f32,
}

impl RasterRegion {
    fn tile_origin(self, x: u64, y: u64) -> (f32, f32) {
        (
            self.left + x as f32 * TILE_SIZE as f32,
            self.top + y as f32 * TILE_SIZE as f32,
        )
    }
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct TileKey {
    drawing: DrawingKey,
    scale: u32,
    x: u64,
    y: u64,
}

struct Tile {
    image: Arc<gpui::RenderImage>,
    bytes: usize,
    used: u64,
}

struct RasterCache {
    tiles: HashMap<TileKey, Tile>,
    bytes: usize,
    clock: u64,
    budget: usize,
    retired: Vec<Tile>,
    allocated: Arc<AtomicUsize>,
}

impl RasterCache {
    fn new(budget: usize) -> Self {
        Self {
            tiles: HashMap::new(),
            bytes: 0,
            clock: 0,
            budget,
            retired: Vec::new(),
            allocated: Arc::new(AtomicUsize::new(0)),
        }
    }

    fn get(&mut self, key: &TileKey) -> Option<Arc<gpui::RenderImage>> {
        self.clock += 1;
        let tile = self.tiles.get_mut(key)?;
        tile.used = self.clock;
        Some(tile.image.clone())
    }

    fn remove(&mut self, key: &TileKey) {
        if let Some(tile) = self.tiles.remove(key) {
            self.bytes -= tile.bytes;
            self.retired.push(tile);
        }
    }

    fn reserve(&mut self, bytes: usize) -> Result<()> {
        if bytes > self.budget {
            bail!("A raster tile exceeds the drawing cache budget");
        }
        while self.bytes + bytes > self.budget {
            let oldest = self
                .tiles
                .iter()
                .min_by_key(|(_, tile)| tile.used)
                .map(|(key, _)| key.clone())
                .context("Raster cache has inconsistent accounting")?;
            self.remove(&oldest);
        }
        // Retired atlas tiles stay alive until the next frame. Count those
        // pixels too, so cache churn cannot turn this into an unbounded queue.
        if self.allocated.load(Ordering::Relaxed) + bytes > self.budget * 2 {
            bail!("Visible raster content exceeds the 128 MiB drawing memory budget");
        }
        Ok(())
    }

    fn insert(&mut self, key: TileKey, image: Arc<gpui::RenderImage>, bytes: usize) -> Result<()> {
        self.remove(&key);
        self.reserve(bytes)?;
        self.clock += 1;
        self.bytes += bytes;
        self.allocated.fetch_add(bytes, Ordering::Relaxed);
        self.tiles.insert(
            key,
            Tile {
                image,
                bytes,
                used: self.clock,
            },
        );
        Ok(())
    }

    fn retain(&mut self, active: &HashSet<DrawingKey>) {
        let stale: Vec<_> = self
            .tiles
            .keys()
            .filter(|key| !active.contains(&key.drawing))
            .cloned()
            .collect();
        for key in stale {
            self.remove(&key);
        }
    }

    fn retire_from_atlas(&mut self, window: &mut Window) {
        if self.retired.is_empty() {
            return;
        }
        let retired = std::mem::take(&mut self.retired);
        let bytes: usize = retired.iter().map(|tile| tile.bytes).sum();
        let allocated = self.allocated.clone();
        // The current frame may still reference an evicted atlas tile. Remove
        // it at the next frame boundary, after those paint operations finish.
        window.on_next_frame(move |window, _| {
            for tile in retired {
                let _ = window.drop_image(tile.image);
            }
            allocated.fetch_sub(bytes, Ordering::Relaxed);
        });
    }
}

pub struct Renderer {
    layers: HashMap<DrawingKey, PaintedLayer>,
    rasters: Arc<Mutex<RasterCache>>,
}

impl Default for Renderer {
    fn default() -> Self {
        Self {
            layers: HashMap::new(),
            rasters: Arc::new(Mutex::new(RasterCache::new(RASTER_BUDGET / 2))),
        }
    }
}

impl Renderer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn prepare(
        &mut self,
        layers: &[crate::ipc::Layer],
        zoom: f64,
    ) -> Result<Vec<PaintedLayer>> {
        if !zoom.is_finite() || zoom <= 0.0 {
            bail!("Drawing zoom must be positive and finite");
        }
        let mut active = HashSet::new();
        let mut result = Vec::with_capacity(layers.len());
        for layer in layers {
            if ![layer.x, layer.y, layer.width, layer.height]
                .iter()
                .all(|value| value.is_finite())
                || layer.width <= 0.0
                || layer.height <= 0.0
            {
                bail!("Invalid drawing bounds for element {}", layer.id);
            }
            if let Some(hole) = layer.fixed_hole
                && (!hole.iter().all(|value| value.is_finite()) || hole[2] <= 0. || hole[3] <= 0.)
            {
                bail!("Invalid fixed label hole for element {}", layer.id);
            }
            let key = DrawingKey {
                id: layer.id.clone(),
                version: layer.version.to_string(),
            };
            let prepared = if let Some(cached) = self.layers.get_mut(&key) {
                if cached.layer.as_ref() != layer {
                    cached.layer = Arc::new(layer.clone());
                }
                cached.clone()
            } else {
                let tree = usvg::Tree::from_str(&layer.svg, &usvg::Options::default())
                    .with_context(|| format!("Invalid drawing for element {}", layer.id))?;
                let drawing = Arc::new(Drawing {
                    // Bound arrows already used raster clipping. Keep their stroke
                    // rasterization while applying the fixed hole at native paint time.
                    vectors: layer.fixed_hole.is_none() && supports_vectors(tree.root()),
                    tree,
                    meshes: Mutex::new(None),
                });
                let prepared = PaintedLayer {
                    layer: Arc::new(layer.clone()),
                    drawing,
                    key: key.clone(),
                    rasters: self.rasters.clone(),
                };
                self.layers.insert(key.clone(), prepared.clone());
                prepared
            };
            active.insert(key);
            result.push(prepared);
        }
        self.layers.retain(|key, _| active.contains(key));
        self.rasters
            .lock()
            .map_err(|_| anyhow::anyhow!("Raster cache lock failed"))?
            .retain(&active);
        Ok(result)
    }
}

#[derive(Clone)]
pub struct PaintedLayer {
    pub layer: Arc<crate::ipc::Layer>,
    drawing: Arc<Drawing>,
    key: DrawingKey,
    rasters: Arc<Mutex<RasterCache>>,
}

fn pixel_offset(
    snap: &crate::ipc::PixelSnap,
    zoom: f64,
    scale: f64,
    scroll: (f64, f64),
) -> (f64, f64) {
    let [x, y] = [
        (snap.origin[0] + scroll.0) * scale - snap.padding,
        (snap.origin[1] + scroll.1) * scale - snap.padding,
    ];
    let [cx, cy] = [
        (snap.center[0] + scroll.0) * scale,
        (snap.center[1] + scroll.1) * scale,
    ];
    let quarter_turn = (snap.angle / std::f64::consts::FRAC_PI_2).round();
    let (sin, cos) = if snap.angle.abs() <= std::f64::consts::TAU
        && snap.angle == quarter_turn * std::f64::consts::FRAC_PI_2
    {
        // Canvas keeps cardinal rotations exact; trig residue can flip a half tie.
        match quarter_turn.rem_euclid(4.) as u8 {
            0 => (0., 1.),
            1 => (1., 0.),
            2 => (0., -1.),
            _ => (-1., 0.),
        }
    } else {
        snap.angle.sin_cos()
    };
    let (a, b, c, d) = (zoom * cos, zoom * sin, -zoom * sin, zoom * cos);
    let (e, f) = (zoom * cx - a * cx - c * cy, zoom * cy - b * cx - d * cy);
    let (raw_x, raw_y) = (a * x + c * y + e, b * x + d * y + f);
    let (snapped_x, snapped_y) = if let Some(anchor) = &snap.shared_anchor {
        let (anchor_x, anchor_y) = (
            (anchor.origin[0] + scroll.0) * scale - anchor.padding,
            (anchor.origin[1] + scroll.1) * scale - anchor.padding,
        );
        let (dx, dy) = (
            (snap.origin[0] - anchor.origin[0]) * scale + anchor.padding - snap.padding,
            (snap.origin[1] - anchor.origin[1]) * scale + anchor.padding - snap.padding,
        );
        // Source labels round their container anchor and relative vector separately.
        // Its relative-vector bias keeps near-half ties stable before scroll enters.
        (
            (a * anchor_x + c * anchor_y + e + 0.5).floor()
                + (a * dx + c * dy + 1e-6 + 0.5).floor(),
            (b * anchor_x + d * anchor_y + f + 0.5).floor()
                + (b * dx + d * dy + 1e-6 + 0.5).floor(),
        )
    } else {
        ((raw_x + 0.5).floor(), (raw_y + 0.5).floor())
    };
    // Canvas uses JavaScript's negative half-tie behavior, unlike f64::round.
    ((snapped_x - raw_x) / scale, (snapped_y - raw_y) / scale)
}

fn hole_masks(
    viewport: Bounds<Pixels>,
    hole: Option<Bounds<Pixels>>,
) -> [Option<Bounds<Pixels>>; 4] {
    let Some(hole) = hole.map(|hole| hole.intersect(&viewport)) else {
        return [Some(viewport), None, None, None];
    };
    if hole.size.width <= px(0.) || hole.size.height <= px(0.) {
        return [Some(viewport), None, None, None];
    }
    [
        Bounds::new(
            viewport.origin,
            size(viewport.size.width, hole.top() - viewport.top()),
        ),
        Bounds::new(
            point(viewport.left(), hole.bottom()),
            size(viewport.size.width, viewport.bottom() - hole.bottom()),
        ),
        Bounds::new(
            point(viewport.left(), hole.top()),
            size(hole.left() - viewport.left(), hole.size.height),
        ),
        Bounds::new(
            point(hole.right(), hole.top()),
            size(viewport.right() - hole.right(), hole.size.height),
        ),
    ]
    .map(|bounds| (bounds.size.width > px(0.) && bounds.size.height > px(0.)).then_some(bounds))
}

impl PaintedLayer {
    pub fn paint(
        &self,
        viewport: Bounds<Pixels>,
        zoom: f32,
        scroll: (f64, f64),
        snap_origins: bool,
        window: &mut Window,
    ) -> Result<()> {
        if !zoom.is_finite() || zoom <= 0.0 {
            bail!("Drawing zoom must be positive and finite");
        }
        self.rasters
            .lock()
            .map_err(|_| anyhow::anyhow!("Raster cache lock failed"))?
            .retire_from_atlas(window);
        let offset = self
            .layer
            .pixel_snap
            .as_ref()
            .filter(|_| snap_origins)
            .map_or((0., 0.), |snap| {
                pixel_offset(
                    snap,
                    f64::from(zoom),
                    f64::from(window.scale_factor()),
                    scroll,
                )
            });
        if !offset.0.is_finite() || !offset.1.is_finite() {
            bail!("Invalid canvas projection for element {}", self.layer.id);
        }
        let origin = point(
            viewport.left() + px((((self.layer.x + scroll.0) * f64::from(zoom)) + offset.0) as f32),
            viewport.top() + px((((self.layer.y + scroll.1) * f64::from(zoom)) + offset.1) as f32),
        );
        let bounds = Bounds::new(
            origin,
            size(
                px(self.layer.width as f32 * zoom),
                px(self.layer.height as f32 * zoom),
            ),
        );
        let visible = bounds.intersect(&viewport);
        if visible.size.width <= px(0.) || visible.size.height <= px(0.) {
            return Ok(());
        }
        let sx = self.layer.width as f32 / self.drawing.tree.size().width();
        let sy = self.layer.height as f32 / self.drawing.tree.size().height();
        let pixel_scale = zoom * window.scale_factor() * sx.max(sy);
        let resolution = scale_bucket(pixel_scale)?;
        let hole = self
            .layer
            .fixed_hole
            .map(|[x, y, width, height]| {
                let values = [
                    (x + scroll.0) * f64::from(zoom),
                    (y + scroll.1) * f64::from(zoom),
                    width * f64::from(zoom),
                    height * f64::from(zoom),
                ]
                .map(|value| value as f32);
                if !values.iter().all(|value| value.is_finite()) {
                    bail!(
                        "Invalid fixed label hole projection for element {}",
                        self.layer.id
                    );
                }
                Ok(Bounds::new(
                    viewport.origin + point(px(values[0]), px(values[1])),
                    size(px(values[2]), px(values[3])),
                ))
            })
            .transpose()?;

        for clip in hole_masks(viewport, hole).into_iter().flatten() {
            window.with_content_mask(Some(ContentMask { bounds: clip }), |window| {
                if self.drawing.vectors {
                    let mut cache = self
                        .drawing
                        .meshes
                        .lock()
                        .map_err(|_| anyhow::anyhow!("Vector cache lock failed"))?;
                    if cache
                        .as_ref()
                        .is_none_or(|meshes| meshes.scale != resolution)
                    {
                        // Tessellation tolerance is measured at the display's pixel
                        // scale. Zooming never stretches a fixed-resolution mesh.
                        *cache = Some(Meshes {
                            scale: resolution,
                            paths: build_meshes(self.drawing.tree.root(), resolution)
                                .ok()
                                .map(Arc::new),
                        });
                    }
                    let paths = cache
                        .as_ref()
                        .context("Native path preparation failed")?
                        .paths
                        .clone();
                    drop(cache);
                    let Some(paths) = paths else {
                        return self.paint_raster(visible, bounds, pixel_scale, window);
                    };
                    for item in paths.iter() {
                        let mut path = item.path.clone();
                        let x_scale = zoom * sx / resolution;
                        let y_scale = zoom * sy / resolution;
                        path.bounds.origin = point(
                            origin.x + path.bounds.origin.x * x_scale,
                            origin.y + path.bounds.origin.y * y_scale,
                        );
                        path.bounds.size.width *= x_scale;
                        path.bounds.size.height *= y_scale;
                        for vertex in &mut path.vertices {
                            vertex.xy_position = point(
                                origin.x + vertex.xy_position.x * x_scale,
                                origin.y + vertex.xy_position.y * y_scale,
                            );
                        }
                        window.paint_path(path, item.color);
                    }
                    return Ok(());
                }
                self.paint_raster(visible, bounds, pixel_scale, window)
            })?;
        }
        Ok(())
    }

    fn paint_raster(
        &self,
        visible: Bounds<Pixels>,
        bounds: Bounds<Pixels>,
        resolution: f32,
        window: &mut Window,
    ) -> Result<()> {
        let Some(region) = raster_region(&self.drawing.tree, resolution)? else {
            return Ok(());
        };
        let source = self.drawing.tree.size();
        let x_scale = f32::from(bounds.size.width) / source.width();
        let y_scale = f32::from(bounds.size.height) / source.height();
        let content = Bounds::new(
            point(
                bounds.left() + px(region.left / resolution * x_scale),
                bounds.top() + px(region.top / resolution * y_scale),
            ),
            size(
                px(region.width / resolution * x_scale),
                px(region.height / resolution * y_scale),
            ),
        );
        let visible = visible.intersect(&content);
        if visible.size.width <= px(0.) || visible.size.height <= px(0.) {
            return Ok(());
        }
        let range = tile_range(
            (
                f32::from(visible.left() - bounds.left()) / x_scale * resolution - region.left,
                f32::from(visible.top() - bounds.top()) / y_scale * resolution - region.top,
            ),
            (
                (f32::from(visible.right() - bounds.left()) / x_scale * resolution - region.left)
                    .min(region.width),
                (f32::from(visible.bottom() - bounds.top()) / y_scale * resolution - region.top)
                    .min(region.height),
            ),
        )?;
        let mut cache = self
            .rasters
            .lock()
            .map_err(|_| anyhow::anyhow!("Raster cache lock failed"))?;
        cache.retire_from_atlas(window);
        for y in range.1.clone() {
            for x in range.0.clone() {
                let key = TileKey {
                    drawing: self.key.clone(),
                    scale: resolution.to_bits(),
                    x,
                    y,
                };
                let image = if let Some(image) = cache.get(&key) {
                    image
                } else {
                    let (width, height) = tile_dimensions(region, x, y);
                    let reservation = cache.reserve(width as usize * height as usize * 4);
                    cache.retire_from_atlas(window);
                    reservation?;
                    let (image, bytes) = raster_tile(&self.drawing.tree, resolution, region, x, y)?;
                    cache.insert(key, image.clone(), bytes)?;
                    image
                };
                let (tile_x, tile_y) = region.tile_origin(x, y);
                let image_bounds = Bounds::new(
                    point(
                        bounds.left() + px((tile_x - GUTTER as f32) / resolution * x_scale),
                        bounds.top() + px((tile_y - GUTTER as f32) / resolution * y_scale),
                    ),
                    size(
                        px(image.size(0).width.0 as f32 / resolution * x_scale),
                        px(image.size(0).height.0 as f32 / resolution * y_scale),
                    ),
                );
                let interior = Bounds::new(
                    point(
                        bounds.left() + px(tile_x / resolution * x_scale),
                        bounds.top() + px(tile_y / resolution * y_scale),
                    ),
                    size(
                        px(TILE_SIZE as f32 / resolution * x_scale),
                        px(TILE_SIZE as f32 / resolution * y_scale),
                    ),
                )
                .intersect(&visible);
                window.paint_image(interior, image_bounds, Default::default(), image, 0, false)?;
            }
        }
        cache.retire_from_atlas(window);
        Ok(())
    }
}

fn scale_bucket(scale: f32) -> Result<f32> {
    if !scale.is_finite() || scale <= 0.0 {
        bail!("Invalid drawing resolution");
    }
    let bucket = 2.0_f32.powf(scale.log2().ceil());
    if !bucket.is_finite() {
        bail!("Drawing resolution exceeds supported coordinates");
    }
    Ok(bucket)
}

fn tile_range(
    min: (f32, f32),
    max: (f32, f32),
) -> Result<(std::ops::Range<u64>, std::ops::Range<u64>)> {
    if ![min.0, min.1, max.0, max.1]
        .iter()
        .all(|number| number.is_finite())
    {
        bail!("Invalid visible drawing region");
    }
    let first_x = (min.0.max(0.) / TILE_SIZE as f32).floor() as u64;
    let first_y = (min.1.max(0.) / TILE_SIZE as f32).floor() as u64;
    let last_x = (max.0.max(0.) / TILE_SIZE as f32).ceil() as u64;
    let last_y = (max.1.max(0.) / TILE_SIZE as f32).ceil() as u64;
    // A malformed transform must not turn one frame into an unbounded loop.
    if last_x
        .saturating_sub(first_x)
        .saturating_mul(last_y.saturating_sub(first_y))
        > 4096
    {
        bail!("The visible drawing exceeds the raster tile budget");
    }
    Ok((first_x..last_x, first_y..last_y))
}

fn supports_vectors(group: &usvg::Group) -> bool {
    if group.opacity().get() != 1.0
        || group.blend_mode() != usvg::BlendMode::Normal
        || group.clip_path().is_some()
        || group.mask().is_some()
        || !group.filters().is_empty()
    {
        return false;
    }
    group.children().iter().all(|node| match node {
        usvg::Node::Group(group) => supports_vectors(group),
        usvg::Node::Path(path) => {
            path.fill()
                .is_none_or(|fill| matches!(fill.paint(), usvg::Paint::Color(_)))
                && path
                    .stroke()
                    .is_none_or(|stroke| matches!(stroke.paint(), usvg::Paint::Color(_)))
        }
        _ => false,
    })
}

fn build_meshes(group: &usvg::Group, scale: f32) -> Result<Vec<PaintPath>> {
    let mut paths = Vec::new();
    append_meshes(group, scale, &mut paths)?;
    Ok(paths)
}

fn append_meshes(group: &usvg::Group, scale: f32, paths: &mut Vec<PaintPath>) -> Result<()> {
    for node in group.children() {
        match node {
            usvg::Node::Group(group) => append_meshes(group, scale, paths)?,
            usvg::Node::Path(path) if path.is_visible() => {
                if path.paint_order() == usvg::PaintOrder::FillAndStroke {
                    append_fill(path, scale, paths)?;
                    append_stroke(path, scale, paths)?;
                } else {
                    append_stroke(path, scale, paths)?;
                    append_fill(path, scale, paths)?;
                }
            }
            usvg::Node::Path(_) => {}
            _ => bail!("Unsupported node in native vector drawing"),
        }
    }
    Ok(())
}

fn paint_color(paint: &usvg::Paint, opacity: f32) -> Result<Rgba> {
    let usvg::Paint::Color(color) = paint else {
        bail!("Native paths require a solid color");
    };
    Ok(Rgba {
        r: f32::from(color.red) / 255.,
        g: f32::from(color.green) / 255.,
        b: f32::from(color.blue) / 255.,
        a: opacity,
    })
}

fn append_fill(path: &usvg::Path, scale: f32, paths: &mut Vec<PaintPath>) -> Result<()> {
    let Some(fill) = path.fill().filter(|fill| fill.opacity().get() > 0.) else {
        return Ok(());
    };
    let rule = match fill.rule() {
        usvg::FillRule::NonZero => FillRule::NonZero,
        usvg::FillRule::EvenOdd => FillRule::EvenOdd,
    };
    let geometry = path
        .data()
        .clone()
        .transform(path.abs_transform())
        .context("Invalid native fill transform")?;
    paths.push(PaintPath {
        path: mesh(&geometry, rule, scale)?,
        color: paint_color(fill.paint(), fill.opacity().get())?,
    });
    Ok(())
}

fn append_stroke(path: &usvg::Path, scale: f32, paths: &mut Vec<PaintPath>) -> Result<()> {
    let Some(stroke) = path.stroke().filter(|stroke| stroke.opacity().get() > 0.) else {
        return Ok(());
    };
    let (sx, sy) = path.abs_transform().get_scale();
    let resolution = scale * sx.max(sy);
    // The same stroker used by resvg expands dashes, caps and joins before
    // applying SVG transforms. GPUI then only needs an ordinary filled path.
    let style = stroke.to_tiny_skia();
    let data = if let Some(dash) = &style.dash {
        path.data()
            .dash(dash, resolution)
            .context("Could not expand SVG dash pattern")?
    } else {
        path.data().clone()
    };
    let outline = data
        .stroke(&style, resolution)
        .context("Could not expand SVG stroke")?
        .transform(path.abs_transform())
        .context("Invalid native stroke transform")?;
    paths.push(PaintPath {
        path: mesh(&outline, FillRule::NonZero, scale)?,
        color: paint_color(stroke.paint(), stroke.opacity().get())?,
    });
    Ok(())
}

fn mesh(path: &tiny_skia::Path, rule: FillRule, scale: f32) -> Result<gpui::Path<Pixels>> {
    let mut builder = PathBuilder::fill().with_style(PathStyle::Fill(
        FillOptions::default()
            .with_fill_rule(rule)
            .with_tolerance(0.1),
    ));
    let position = |p: tiny_skia::Point| point(px(p.x * scale), px(p.y * scale));
    for segment in path.segments() {
        match segment {
            tiny_skia::PathSegment::MoveTo(p) => builder.move_to(position(p)),
            tiny_skia::PathSegment::LineTo(p) => builder.line_to(position(p)),
            tiny_skia::PathSegment::QuadTo(control, p) => {
                builder.curve_to(position(p), position(control))
            }
            tiny_skia::PathSegment::CubicTo(a, b, p) => {
                builder.cubic_bezier_to(position(p), position(a), position(b))
            }
            tiny_skia::PathSegment::Close => builder.close(),
        }
    }
    builder.build()
}

fn painted_bounds(group: &usvg::Group) -> Result<Option<tiny_skia::Rect>> {
    if group.opacity().get() == 0. {
        return Ok(None);
    }
    // Filters can paint beyond their children, or produce pixels from empty input.
    if !group.filters().is_empty() {
        return Ok(Some(group.abs_layer_bounding_box().to_rect()));
    }
    let mut content: Option<tiny_skia::Rect> = None;
    for node in group.children() {
        let bounds = match node {
            // Skia serializes clearRect as a fully transparent viewport-sized path.
            usvg::Node::Path(path)
                if !path.is_visible()
                    || path.fill().is_none_or(|fill| fill.opacity().get() == 0.)
                        && path
                            .stroke()
                            .is_none_or(|stroke| stroke.opacity().get() == 0.) =>
            {
                continue;
            }
            usvg::Node::Group(group) => {
                let Some(bounds) = painted_bounds(group)? else {
                    continue;
                };
                bounds
            }
            node => node.abs_stroke_bounding_box(),
        };
        content = Some(match content {
            Some(current) => current
                .join(&bounds)
                .context("Drawing content bounds overflow")?,
            None => bounds,
        });
    }
    Ok(content)
}

fn raster_region(tree: &usvg::Tree, scale: f32) -> Result<Option<RasterRegion>> {
    let viewport = tree.size().to_rect(0., 0.).unwrap();
    let Some(content) = painted_bounds(tree.root())? else {
        return Ok(None);
    };
    // Keep the full-render pixel phase while bounding allocation to painted layers,
    // including usvg's stroke/filter extents rather than the SVG's empty viewport.
    let left = (content.left() * scale).floor() - GUTTER as f32;
    let top = (content.top() * scale).floor() - GUTTER as f32;
    let right = (content.right() * scale).ceil() + GUTTER as f32;
    let bottom = (content.bottom() * scale).ceil() + GUTTER as f32;
    if ![left, top, right, bottom]
        .iter()
        .all(|value| value.is_finite())
    {
        bail!("Drawing content exceeds supported raster coordinates");
    }
    // Expand before clipping: thin-stroke antialiasing can enter the viewport
    // even when its exact geometry is entirely outside it.
    let left = left.max(0.);
    let top = top.max(0.);
    let width = right.min((viewport.right() * scale).ceil()) - left;
    let height = bottom.min((viewport.bottom() * scale).ceil()) - top;
    if width <= 0. || height <= 0. {
        return Ok(None);
    }
    Ok(Some(RasterRegion {
        left,
        top,
        width,
        height,
    }))
}

fn tile_dimensions(region: RasterRegion, x: u64, y: u64) -> (u32, u32) {
    let width = ((region.width - x as f32 * TILE_SIZE as f32)
        .ceil()
        .max(1.)
        .min(TILE_SIZE as f32) as u32)
        + GUTTER * 2;
    let height = ((region.height - y as f32 * TILE_SIZE as f32)
        .ceil()
        .max(1.)
        .min(TILE_SIZE as f32) as u32)
        + GUTTER * 2;
    (width, height)
}

fn raster_tile(
    tree: &usvg::Tree,
    scale: f32,
    region: RasterRegion,
    x: u64,
    y: u64,
) -> Result<(Arc<gpui::RenderImage>, usize)> {
    let (width, height) = tile_dimensions(region, x, y);
    let mut pixels = tiny_skia::Pixmap::new(width, height)
        .context("Could not allocate a visible raster tile")?;
    let (left, top) = region.tile_origin(x, y);
    let transform = tiny_skia::Transform::from_scale(scale, scale)
        .post_translate(-left + GUTTER as f32, -top + GUTTER as f32);
    resvg::render(tree, transform, &mut pixels.as_mut());
    let mut bytes = pixels.take();
    for pixel in bytes.as_chunks_mut::<4>().0 {
        gpui::swap_rgba_pa_to_bgra(pixel);
    }
    let length = bytes.len();
    let image = image::RgbaImage::from_raw(width, height, bytes)
        .context("Invalid raster tile dimensions")?;
    Ok((
        Arc::new(gpui::RenderImage::new([image::Frame::new(image)])),
        length,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bitmap_origin_projection_matches_the_actual_source_canvas() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Case {
            name: String,
            snap: crate::ipc::PixelSnap,
            zoom: f64,
            scale: f64,
            scroll: [f64; 2],
            offset: [f64; 2],
        }
        let cases = [
            ("tests/fixtures/canvas-projection.ts", 65),
            ("tests/fixtures/arrow-projection.ts", 114),
            ("tests/fixtures/bound-shape-projection.ts", 56),
            ("tests/fixtures/freehand-projection.ts", 153),
        ]
        .into_iter()
        .flat_map(|(fixture, expected)| {
            let output = std::process::Command::new("bun")
                .arg(fixture)
                .current_dir(env!("CARGO_MANIFEST_DIR"))
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "Source projection fixture {fixture} failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            let cases: Vec<Case> = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(cases.len(), expected, "Source fixture {fixture}");
            cases
        })
        .collect::<Vec<_>>();
        assert!(cases.iter().any(|case| case.snap.shared_anchor.is_some()));
        for case in cases {
            let actual = pixel_offset(
                &case.snap,
                case.zoom,
                case.scale,
                (case.scroll[0], case.scroll[1]),
            );
            for (actual, expected) in [actual.0, actual.1].into_iter().zip(case.offset) {
                assert!(
                    // Napi exposes float32 affine translations; this remains
                    // far below a pixel and still rejects a wrong snap decision.
                    (actual - expected).abs() < 1e-4,
                    "{}: source bitmap offset {expected}, native {actual}, zoom {}, scale {}, angle {}",
                    case.name,
                    case.zoom,
                    case.scale,
                    case.snap.angle
                );
            }
        }
    }

    fn tree(body: &str) -> usvg::Tree {
        usvg::Tree::from_str(
            &format!(
                "<svg xmlns='http://www.w3.org/2000/svg' width='100' height='100'>{body}</svg>"
            ),
            &usvg::Options::default(),
        )
        .unwrap()
    }

    #[test]
    fn unchanged_layers_reuse_preparation_and_metadata_changes_preserve_delivered_layers() {
        let mut renderer = Renderer::new();
        let mut layer: crate::ipc::Layer = serde_json::from_value(serde_json::json!({
            "id":"shape","version":"first","x":10,"y":20,"width":100,"height":100,
            "svg":"<svg xmlns='http://www.w3.org/2000/svg' width='100' height='100'><path d='M10 10H90V90H10Z'/></svg>"
        })).unwrap();
        let first = renderer
            .prepare(std::slice::from_ref(&layer), 1.)
            .unwrap()
            .remove(0);
        let unchanged = renderer
            .prepare(std::slice::from_ref(&layer), 2.)
            .unwrap()
            .remove(0);
        assert!(Arc::ptr_eq(&first.layer, &unchanged.layer));
        layer.x = 80.;
        layer.fixed_hole = Some([100., 40., 20., 10.]);
        let moved = renderer
            .prepare(std::slice::from_ref(&layer), 2.)
            .unwrap()
            .remove(0);
        assert_eq!(moved.layer.x, 80.);
        assert_eq!(moved.layer.fixed_hole, layer.fixed_hole);
        assert_eq!(first.layer.x, 10.);
        assert!(first.layer.fixed_hole.is_none());
        assert!(Arc::ptr_eq(&first.drawing, &moved.drawing));
        layer.version = serde_json::json!("second");
        layer.svg = "<svg xmlns='http://www.w3.org/2000/svg' width='100' height='100'><circle cx='50' cy='50' r='30'/></svg>".into();
        let changed = renderer.prepare(&[layer], 2.).unwrap().remove(0);
        assert!(!Arc::ptr_eq(&moved.drawing, &changed.drawing));
        renderer.prepare(&[], 1.).unwrap();
        assert!(renderer.layers.is_empty());
    }

    fn mesh_contains(path: &gpui::Path<Pixels>, x: f32, y: f32) -> bool {
        path.vertices.as_chunks::<3>().0.iter().any(|triangle| {
            let mut signs = [0.; 3];
            for edge in 0..3 {
                let a = triangle[edge].xy_position;
                let b = triangle[(edge + 1) % 3].xy_position;
                signs[edge] = (x - f32::from(a.x)) * f32::from(b.y - a.y)
                    - (y - f32::from(a.y)) * f32::from(b.x - a.x);
            }
            signs.iter().all(|value| *value >= -0.001) || signs.iter().all(|value| *value <= 0.001)
        })
    }

    #[test]
    fn native_paths_preserve_transforms_fill_holes_and_stroke_order() {
        let svg = tree(
            "<path transform='translate(10 20) scale(2)' fill-rule='evenodd' fill='red' d='M0 0H20V20H0Z M5 5H15V15H5Z'/>",
        );
        assert!(supports_vectors(svg.root()));
        let meshes = build_meshes(svg.root(), 2.).unwrap();
        let path = &meshes[0].path;
        let area: f32 = path
            .vertices
            .as_chunks::<3>()
            .0
            .iter()
            .map(|triangle| {
                let a = triangle[0].xy_position;
                let b = triangle[1].xy_position;
                let c = triangle[2].xy_position;
                ((f32::from(b.x - a.x) * f32::from(c.y - a.y))
                    - (f32::from(c.x - a.x) * f32::from(b.y - a.y)))
                .abs()
                    / 2.
            })
            .sum();
        assert!((area - 4800.).abs() < 0.1);
        assert_eq!(path.bounds.origin, point(px(20.), px(40.)));

        let svg = tree(
            "<path fill='red' stroke='blue' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' stroke-dasharray='4 4' stroke-dashoffset='2' paint-order='stroke fill' d='M10 10H90V90Z'/>",
        );
        let meshes = build_meshes(svg.root(), 4.).unwrap();
        assert_eq!(meshes.len(), 2);
        assert_eq!(meshes[0].color.b, 1.);
        assert_eq!(meshes[1].color.r, 1.);
        assert!(meshes[0].path.vertices.len() > 12);

        let svg = tree(
            "<path fill='none' stroke='blue' stroke-width='2' stroke-linecap='round' stroke-dasharray='4 4' d='M10 50H90'/>",
        );
        let meshes = build_meshes(svg.root(), 4.).unwrap();
        assert!(mesh_contains(&meshes[0].path, 12. * 4., 50. * 4.));
        assert!(!mesh_contains(&meshes[0].path, 16. * 4., 50. * 4.));
    }

    #[test]
    fn compositing_that_needs_a_surface_uses_resvg() {
        for body in [
            "<g opacity='.5'><path d='M0 0H90V90H0Z'/><path d='M10 10H100V100H10Z'/></g>",
            "<defs><clipPath id='clip'><circle cx='50' cy='50' r='20'/></clipPath></defs><path clip-path='url(#clip)' d='M0 0H100V100H0Z'/>",
            "<defs><mask id='mask'><rect width='100' height='100' fill='white'/></mask></defs><path mask='url(#mask)' d='M0 0H100V100H0Z'/>",
            "<defs><linearGradient id='g'><stop stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient></defs><path fill='url(#g)' d='M0 0H100V100H0Z'/>",
            "<image width='16' height='16' href='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARzQklUCAgICHwIZIgAAAAdSURBVDiNY2T4z/CfgQLARInmUQNGDRg1YDAZAABXbgIeq3BTpwAAAABJRU5ErkJggg=='/>",
        ] {
            assert!(!supports_vectors(tree(body).root()), "{body}");
        }
        let svg = tree(
            "<g opacity='.5'><path fill='red' d='M0 0H90V90H0Z'/><path fill='red' d='M10 10H100V100H10Z'/></g>",
        );
        let (raster, bytes) =
            raster_tile(&svg, 1., raster_region(&svg, 1.).unwrap().unwrap(), 0, 0).unwrap();
        assert_eq!(bytes, ((100 + GUTTER * 2).pow(2) * 4) as usize);
        let pixel =
            &raster.as_bytes(0).unwrap()[((52 * (100 + GUTTER * 2) + 52) * 4) as usize..][..4];
        assert_eq!([pixel[0], pixel[1], pixel[3]], [0, 0, 128]);
        assert!(
            pixel[2] >= 254,
            "GPUI requires unpremultiplied color: {pixel:?}"
        );
    }

    #[test]
    fn source_preview_tiles_allocate_for_content_instead_of_each_transparent_viewport_version() {
        let output = std::process::Command::new("bun")
            .args(["-e", r#"
                const {getDefaultAppState,convertToExcalidrawElements}=await import('./engine/upstream');
                const {renderDrawShapePreview}=await import('./engine/render');
                const state={...getDefaultAppState(),width:1440,height:900,offsetLeft:0,offsetTop:0,
                    newElement:convertToExcalidrawElements([{type:'rectangle',x:400.25,y:300.5,width:200,height:150,
                        roughness:0,backgroundColor:'#ff0000',fillStyle:'solid'}])[0]};
                process.stdout.write(renderDrawShapePreview([],state,1.5).svg);
                process.exit(0);
            "#])
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "Source preview fixture failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let svg = usvg::Tree::from_data(&output.stdout, &usvg::Options::default()).unwrap();
        let region = raster_region(&svg, 1.).unwrap().unwrap();
        assert_eq!((svg.size().width(), svg.size().height()), (2160., 1350.));
        assert!(region.left > 500. && region.top > 400.);
        assert!(region.width < 400. && region.height < 350., "{region:?}");
        let (image, bytes) = raster_tile(&svg, 1., region, 0, 0).unwrap();
        assert!(bytes < 600_000, "Sparse preview allocated {bytes} bytes");
        let mut cache = RasterCache::new(RASTER_BUDGET / 2);
        for version in 0..128 {
            let drawing = DrawingKey {
                id: "preview".into(),
                version: version.to_string(),
            };
            cache.retain(&HashSet::from([drawing.clone()]));
            cache
                .insert(
                    TileKey {
                        drawing,
                        scale: 1_f32.to_bits(),
                        x: 0,
                        y: 0,
                    },
                    image.clone(),
                    bytes,
                )
                .unwrap();
        }
        assert!(cache.allocated.load(Ordering::Relaxed) < RASTER_BUDGET);
        assert!(raster_region(&tree(""), 1.).unwrap().is_none());
        assert!(
            raster_region(&tree("<rect x='200' y='200' width='20' height='20'/>"), 1.)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn content_tile_origins_preserve_full_render_pixels_across_scales_filters_clips_and_seams() {
        let cases = [
            (
                240,
                180,
                "<g opacity='.7'><rect x='30.25' y='40.5' width='80.25' height='50.5' fill='red' stroke='blue' stroke-width='3'/></g>",
            ),
            (
                240,
                180,
                "<defs><filter id='blur' x='-40%' y='-40%' width='180%' height='180%'><feGaussianBlur stdDeviation='3'/></filter></defs><rect x='40.25' y='50.5' width='50' height='40' fill='red' filter='url(#blur)'/>",
            ),
            (
                240,
                180,
                "<defs><clipPath id='frame'><rect x='20' y='30' width='90' height='70' rx='7'/></clipPath></defs><g clip-path='url(#frame)' opacity='.4'><rect x='-10.25' y='10.5' width='220' height='130' fill='red' transform='rotate(5 60 60)'/></g>",
            ),
            (
                1800,
                120,
                "<g opacity='.7'><rect x='400.25' y='30.5' width='1200' height='50' fill='red' stroke='blue' stroke-width='3'/></g>",
            ),
            (
                10,
                10,
                "<g opacity='.7'><path d='M-0.2 2V8' fill='none' stroke='red' stroke-width='.25'/></g>",
            ),
            (
                10,
                10,
                "<g opacity='.7'><path d='M2 -0.2H8' fill='none' stroke='red' stroke-width='.25'/></g>",
            ),
            (
                10,
                10,
                "<g opacity='.7'><path d='M10.2 2V8' fill='none' stroke='red' stroke-width='.25'/></g>",
            ),
            (
                10,
                10,
                "<g opacity='.7'><path d='M2 10.2H8' fill='none' stroke='red' stroke-width='.25'/></g>",
            ),
        ];
        for (width, height, body) in cases {
            let svg = usvg::Tree::from_str(&format!("<svg xmlns='http://www.w3.org/2000/svg' width='{width}' height='{height}'>{body}</svg>"), &usvg::Options::default()).unwrap();
            for scale in [0.25, 1., 1.5, 2.] {
                let region = raster_region(&svg, scale).unwrap().unwrap();
                let full_width = (width as f32 * scale).ceil() as u32;
                let full_height = (height as f32 * scale).ceil() as u32;
                let mut full = tiny_skia::Pixmap::new(full_width, full_height).unwrap();
                resvg::render(
                    &svg,
                    tiny_skia::Transform::from_scale(scale, scale),
                    &mut full.as_mut(),
                );
                let mut expected = full.take();
                for pixel in expected.as_chunks_mut::<4>().0 {
                    gpui::swap_rgba_pa_to_bgra(pixel);
                }
                let mut actual = vec![0; expected.len()];
                let range = tile_range((0., 0.), (region.width, region.height)).unwrap();
                for y in range.1.clone() {
                    for x in range.0.clone() {
                        let (image, _) = raster_tile(&svg, scale, region, x, y).unwrap();
                        let (tile_width, tile_height) = tile_dimensions(region, x, y);
                        let (left, top) = region.tile_origin(x, y);
                        for row in 0..tile_height - GUTTER * 2 {
                            let source = (((row + GUTTER) * tile_width + GUTTER) * 4) as usize;
                            let target =
                                (((top as u32 + row) * full_width + left as u32) * 4) as usize;
                            let length = ((tile_width - GUTTER * 2) * 4) as usize;
                            actual[target..target + length].copy_from_slice(
                                &image.as_bytes(0).unwrap()[source..source + length],
                            );
                        }
                    }
                }
                if let Some(index) = actual.iter().zip(&expected).position(|(a, b)| a != b) {
                    let pixel = index / 4 * 4;
                    panic!(
                        "Cropped raster differs at scale {scale}, pixel {},{}: native {:?} expected {:?}; {region:?}; {body}",
                        index / 4 % full_width as usize,
                        index / 4 / full_width as usize,
                        &actual[pixel..pixel + 4],
                        &expected[pixel..pixel + 4]
                    );
                }
            }
        }
    }

    #[test]
    fn enormous_drawings_allocate_only_visible_tiles_and_cache_is_bounded() {
        let range = tile_range((1_000_000., 1_000_000.), (1_001_024., 1_000_768.)).unwrap();
        assert!((range.0.end - range.0.start) * (range.1.end - range.1.start) <= 4);
        assert_eq!(scale_bucket(1.25).unwrap(), 2.);
        assert_eq!(scale_bucket(30.).unwrap(), 32.);
        let svg = tree("<rect width='100' height='100'/>");
        let (image, bytes) =
            raster_tile(&svg, 1., raster_region(&svg, 1.).unwrap().unwrap(), 0, 0).unwrap();
        let mut cache = RasterCache::new(bytes * 2);
        let key = |x| TileKey {
            drawing: DrawingKey {
                id: "a".into(),
                version: "1".into(),
            },
            scale: 1_f32.to_bits(),
            x,
            y: 0,
        };
        cache.insert(key(0), image.clone(), bytes).unwrap();
        cache.insert(key(1), image.clone(), bytes).unwrap();
        cache.get(&key(0));
        cache.insert(key(2), image, bytes).unwrap();
        assert!(cache.get(&key(0)).is_some());
        assert!(cache.get(&key(1)).is_none());
        assert_eq!(cache.bytes, bytes * 2);
        let image = cache.get(&key(0)).unwrap();
        cache.insert(key(3), image.clone(), bytes).unwrap();
        assert!(cache.insert(key(4), image, bytes).is_err());
        assert_eq!(cache.allocated.load(Ordering::Relaxed), bytes * 4);
    }
}
