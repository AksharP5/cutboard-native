use anyhow::{Context, Result, bail};
use gpui::{Bounds, Corners, Pixels, RenderImage, Window, swap_rgba_pa_to_bgra};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
};

const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 64 * 1024 * 1024;
pub const PAGE: &str = include_str!("../assets/browser-page.html");

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Audio {
    pub muted: bool,
    pub playing_audio: bool,
}

#[derive(Deserialize)]
pub struct Frame {
    pub sequence: u64,
    pub generation: u64,
    pub target: crate::browser_popups::Target,
    width: u32,
    height: u32,
    stride: usize,
    #[serde(rename = "byteLength")]
    byte_length: usize,
    #[serde(skip)]
    pixels: Vec<u8>,
}

impl Frame {
    /// Runs on the browser reader thread, so per-pixel conversion never blocks the UI.
    fn read_pixels(&mut self, reader: &mut impl Read) -> Result<()> {
        let row = usize::try_from(self.width)?
            .checked_mul(4)
            .context("Browser row overflow")?;
        let expected = self
            .stride
            .checked_mul(usize::try_from(self.height)?)
            .context("Browser frame overflow")?;
        if self.width == 0
            || self.height == 0
            || self.width > 16_384
            || self.height > 16_384
            || self.stride != row
            || self.byte_length != expected
            || expected > MAX_FRAME_BYTES
        {
            bail!("Invalid browser frame dimensions");
        }
        self.pixels.resize(expected, 0);
        reader
            .read_exact(&mut self.pixels)
            .context("Browser frame ended before its pixel payload")?;
        // Cairo sends premultiplied BGRA; GPUI samples straight BGRA and applies alpha.
        for pixel in self.pixels.as_chunks_mut::<4>().0 {
            if matches!(pixel[3], 0 | 255) {
                continue;
            }
            pixel.swap(0, 2);
            swap_rgba_pa_to_bgra(pixel);
        }
        Ok(())
    }

    pub fn into_image(self) -> Result<Arc<RenderImage>> {
        let image = image::RgbaImage::from_raw(self.width, self.height, self.pixels)
            .context("Invalid browser image size")?;
        Ok(Arc::new(RenderImage::new([image::Frame::new(image)])))
    }
}

pub enum Event {
    Ready,
    Fullscreen(Option<String>),
    Ime(crate::browser_input::Metadata),
    Download(crate::browser_downloads::Download),
    Audio(Audio),
    Dialogs(Vec<crate::browser_dialogs::Record>),
    Popups(crate::browser_popups::Update),
    FileChoosers(Vec<crate::browser_file_chooser::Record>),
    OptionMenus(Vec<crate::browser_option_menu::Record>),
    ColorChoosers(Vec<crate::browser_color_chooser::Record>),
    PopupError(String),
    Frame(Frame),
    Result {
        id: u64,
        result: std::result::Result<Value, Value>,
    },
    Error(String),
}

#[derive(Clone)]
pub struct BrowserImage {
    data: Arc<RenderImage>,
    painted: Arc<AtomicBool>,
}
impl BrowserImage {
    fn new(data: Arc<RenderImage>) -> Self {
        Self {
            data,
            painted: Arc::new(AtomicBool::new(false)),
        }
    }
    fn retire(self, retired: &mut Vec<Arc<RenderImage>>) {
        // Never-painted CPU frames have no atlas entry to defer until another paint.
        if self.painted.load(Ordering::Acquire) {
            retired.push(self.data);
        }
    }
}
impl std::ops::Deref for BrowserImage {
    type Target = RenderImage;
    fn deref(&self) -> &Self::Target {
        &self.data
    }
}
pub struct Presentation {
    image: Option<BrowserImage>,
    client: Client,
    pending: Arc<AtomicU64>,
    sequence: u64,
}

impl Presentation {
    pub fn paint(&self, bounds: Bounds<Pixels>, window: &mut Window) -> Result<()> {
        if let Some(image) = &self.image {
            paint(&image.data, bounds, window)?;
            image.painted.store(true, Ordering::Release);
        }
        Ok(())
    }

    pub fn acknowledge(&self) -> Result<()> {
        if self.sequence > 0 && self.pending.load(Ordering::Acquire) == self.sequence {
            self.client
                .send("frame_ack", json!({"sequence":self.sequence}))?;
            let _ = self.pending.compare_exchange(
                self.sequence,
                0,
                Ordering::AcqRel,
                Ordering::Acquire,
            );
        }
        Ok(())
    }
}

#[derive(Clone)]
pub struct Client {
    commands: mpsc::SyncSender<Value>,
    sequence: Arc<AtomicU64>,
    pending: Arc<Mutex<HashMap<u64, bool>>>,
}

pub fn reserved_control(method: &str) -> bool {
    matches!(
        method,
        "dialog_list"
            | "dialog_respond"
            | "popup_list"
            | "popup_select"
            | "popup_close"
            | "file_chooser_list"
            | "file_chooser_select"
            | "file_chooser_cancel"
            | "option_menu_list"
            | "option_menu_select"
            | "option_menu_cancel"
            | "color_chooser_list"
            | "color_chooser_finish"
            | "color_chooser_cancel"
    )
}

pub fn global_control(method: &str) -> bool {
    reserved_control(method)
        || matches!(
            method,
            "download_list" | "download_save" | "download_cancel" | "audio" | "color_chooser_set"
        )
}
impl Client {
    pub fn send(&self, method: &str, params: Value) -> Result<u64> {
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        let control = matches!(method, "frame_ack" | "close");
        if !control {
            let mut pending = self
                .pending
                .lock()
                .map_err(|_| anyhow::anyhow!("Browser request lock failed"))?;
            let modal = reserved_control(method);
            let count = pending
                .values()
                .filter(|&&is_modal| is_modal == modal)
                .count();
            if count >= if modal { 8 } else { 48 } {
                bail!(if modal {
                    "The browser already has eight pending dialog controls"
                } else {
                    "The browser already has 48 pending requests"
                });
            }
            pending.insert(id, modal);
        }
        if let Err(error) = self
            .commands
            .try_send(json!({"id":id,"method":method,"params":params}))
        {
            if let Ok(mut pending) = self.pending.lock() {
                pending.remove(&id);
            }
            return Err(error).context("Browser input queue is full or disconnected");
        }
        Ok(id)
    }
}

pub struct Browser {
    pub client: Client,
    process: Arc<Mutex<Child>>,
    pub ready: bool,
    pub generation: u64,
    viewport: Option<(f64, f64, f64)>,
    loading: Option<u64>,
    pub pending_ack: Arc<AtomicU64>,
    pub image: Option<BrowserImage>,
    pub popup_image: Option<BrowserImage>,
    pub popups: crate::browser_popups::State,
    pending_popup: bool,
    pub retired: Vec<Arc<RenderImage>>,
    scene: Option<Value>,
    pub active_id: Option<String>,
    pub ime_boundary: u64,
    pub audio: Option<Audio>,
    pub audio_request: Option<u64>,
    focused: bool,
    focus_target: Option<crate::browser_popups::Target>,
}

fn embed_updates(plans: &Value, previous: &Value) -> Value {
    let Some(plans) = plans.as_array() else {
        return plans.clone();
    };
    let previous: HashMap<_, _> = previous
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|plan| Some((plan["id"].as_str()?, plan)))
        .collect();
    Value::Array(
        plans
            .iter()
            .map(|plan| {
                let Some(fields) = plan.as_object() else {
                    return plan.clone();
                };
                let reusable = plan["id"]
                    .as_str()
                    .and_then(|id| previous.get(id))
                    .is_some_and(|previous| {
                        // Offscreen embeds may not have mounted yet.
                        previous["resolution"] == plan["resolution"]
                            && (plan["visible"] != true || previous["visible"] == true)
                    });
                if !reusable {
                    return plan.clone();
                }
                Value::Object(
                    fields
                        .iter()
                        .filter(|(key, _)| key.as_str() != "resolution")
                        .map(|(key, value)| (key.clone(), value.clone()))
                        .collect(),
                )
            })
            .collect(),
    )
}

impl Browser {
    pub fn presentation(&self) -> Presentation {
        Presentation {
            image: self.image.clone(),
            client: self.client.clone(),
            pending: self.pending_ack.clone(),
            sequence: if self.pending_popup {
                0
            } else {
                self.pending_ack.load(Ordering::Acquire)
            },
        }
    }
    pub fn popup_presentation(&self) -> Presentation {
        Presentation {
            image: self.popup_image.clone(),
            client: self.client.clone(),
            pending: self.pending_ack.clone(),
            sequence: if self.pending_popup {
                self.pending_ack.load(Ordering::Acquire)
            } else {
                0
            },
        }
    }
    pub fn receive_popups(&mut self, update: crate::browser_popups::Update) -> Result<()> {
        if self.popups.target.as_ref() != Some(&update.target) {
            let sequence = self.pending_ack.swap(0, Ordering::AcqRel);
            if sequence > 0 {
                self.client
                    .send("frame_ack", json!({"sequence":sequence}))?;
            }
            if let Some(image) = self.popup_image.take() {
                image.retire(&mut self.retired);
            }
            self.focus_target = None;
        }
        self.popups.records = update.popups;
        self.popups.target = Some(update.target);
        Ok(())
    }
    #[cfg(test)]
    pub fn process_id(&self) -> u32 {
        self.process.lock().unwrap().id()
    }

    pub fn start() -> Result<(Self, async_channel::Receiver<Event>)> {
        let root = crate::runtime::locate()?.root();
        let mut process = Command::new(
            std::env::var_os("CUTBOARD_BROWSER_PYTHON").unwrap_or_else(|| "python3".into()),
        )
        .arg("-u")
        .arg(root.join("browser/host.py"))
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .context(
            "Cannot start the embedded browser. Python GI, GTK 3 and WebKitGTK 4.1 are required",
        )?;
        let input = process.stdin.take().context("Browser has no input pipe")?;
        let output = process
            .stdout
            .take()
            .context("Browser has no output pipe")?;
        let process = Arc::new(Mutex::new(process));
        let (commands, receiver) = mpsc::sync_channel::<Value>(64);
        let (events, updates) = async_channel::bounded(2);
        let errors = events.clone();
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let read_pending = pending.clone();
        std::thread::spawn(move || {
            let mut input = input;
            for command in receiver {
                let result = (|| -> Result<()> {
                    serde_json::to_writer(&mut input, &command)?;
                    input.write_all(b"\n")?;
                    input.flush()?;
                    Ok(())
                })();
                if let Err(error) = result {
                    let _ = errors
                        .send_blocking(Event::Error(format!("Browser input failed: {error:#}")));
                    break;
                }
            }
        });
        std::thread::spawn(move || {
            let error = receive(output, &events, &read_pending)
                .err()
                .map(|error| format!("{error:#}"))
                .unwrap_or_else(|| "The browser process closed its output".into());
            let _ = events.send_blocking(Event::Error(format!("Browser disconnected: {error}")));
        });
        Ok((
            Self {
                client: Client {
                    commands,
                    sequence: Arc::new(AtomicU64::new(1)),
                    pending,
                },
                process,
                ready: false,
                generation: 0,
                viewport: None,
                loading: None,
                pending_ack: Arc::new(AtomicU64::new(0)),
                image: None,
                popup_image: None,
                popups: Default::default(),
                pending_popup: false,
                retired: Vec::new(),
                scene: None,
                active_id: None,
                ime_boundary: 0,
                audio: None,
                audio_request: None,
                focused: false,
                focus_target: None,
            },
            updates,
        ))
    }

    pub fn sync(
        &mut self,
        width: f64,
        height: f64,
        dpr: f64,
        plans: &Value,
        active: Option<&str>,
        focused: bool,
    ) -> Result<()> {
        if !self.ready || width <= 0. || height <= 0. {
            return Ok(());
        }
        let viewport = (width, height, dpr);
        if self.viewport != Some(viewport) {
            self.generation += 1;
            let mut params =
                json!({"width":width,"height":height,"dpr":dpr,"generation":self.generation});
            let method = if self.viewport.is_none() {
                params["html"] = json!(PAGE);
                "load"
            } else {
                "resize"
            };
            let id = self.client.send(method, params)?;
            if self.popups.selected().is_none() {
                self.ime_boundary = id;
            }
            if method == "load" {
                self.loading = Some(id);
            }
            self.viewport = Some(viewport);
            self.scene = None;
        }
        if self.loading.is_some() {
            return Ok(());
        }
        if self
            .scene
            .as_ref()
            .is_none_or(|scene| scene[0] != *plans || scene[1].as_str() != active)
        {
            let update = self
                .scene
                .as_ref()
                .map(|scene| Value::Array(vec![embed_updates(plans, &scene[0]), json!(active)]));
            let scene = json!([plans, active]);
            let active_changed = active != self.active_id.as_deref();
            if (active_changed || self.scene.is_none())
                && self.popups.selected().is_none()
                && self
                    .popups
                    .target
                    .as_ref()
                    .is_some_and(|target| target.generation == self.generation)
                && let Ok(params) = self.popups.input(json!({"focused":false}), None)
            {
                self.ime_boundary = self.client.send("focus", params)?;
                self.focused = false;
            }
            self.client.send(
                "evaluate",
                json!({"script":format!("window.cutboardEmbeds.update(...{})",update.as_ref().unwrap_or(&scene))}),
            )?;
            if active_changed && let Some(id) = active {
                self.client.send("evaluate", json!({"script":format!("window.cutboardEmbeds.activate({})",serde_json::to_string(id)?)}))?;
            }
            self.active_id = active.map(str::to_owned);
            self.scene = Some(scene);
        }
        let focused = focused && (active.is_some() || self.popups.selected().is_some());
        if (self.focused != focused || self.focus_target != self.popups.target)
            && self.popups.target.as_ref().is_some_and(|target| {
                target.generation
                    == if target.popup_id.is_some() {
                        self.popups.generation
                    } else {
                        self.generation
                    }
            })
        {
            let popup = self.popups.selected().map(|popup| popup.id.as_str());
            let params = self.popups.input(json!({"focused":focused}), popup)?;
            self.ime_boundary = self.client.send("focus", params)?;
            self.focused = focused;
            self.focus_target = self.popups.target.clone();
        }
        Ok(())
    }

    pub fn receive_frame(&mut self, frame: Frame) -> Result<()> {
        let sequence = frame.sequence;
        let popup = frame.target.popup_id.is_some();
        let generation = if popup {
            self.popups.generation
        } else {
            self.generation
        };
        if frame.generation == generation && self.popups.target.as_ref() == Some(&frame.target) {
            let image = BrowserImage::new(frame.into_image()?);
            let slot = if popup {
                &mut self.popup_image
            } else {
                &mut self.image
            };
            if let Some(previous) = slot.replace(image) {
                previous.retire(&mut self.retired);
            }
            self.pending_popup = popup;
            self.pending_ack.store(sequence, Ordering::Release);
            return Ok(());
        }
        self.client
            .send("frame_ack", json!({"sequence":sequence}))?;
        Ok(())
    }

    pub fn receive_result(&mut self, id: u64) -> bool {
        let loading = self.loading == Some(id);
        if loading {
            self.loading = None;
        }
        loading
    }

    pub fn request_audio(&mut self, muted: Option<bool>) -> Result<()> {
        if !self.ready {
            bail!("The embedded browser is unavailable");
        }
        if self.audio_request.is_some() {
            bail!("A browser audio request is already pending");
        }
        let params = muted.map_or_else(|| json!({}), |muted| json!({"muted":muted}));
        self.audio_request = Some(self.client.send("audio", params)?);
        Ok(())
    }

    pub fn loaded(&self) -> bool {
        self.ready && self.viewport.is_some() && self.loading.is_none()
    }

    pub fn take_retired_images(&mut self) -> Vec<Arc<RenderImage>> {
        if let Some(image) = self.image.take() {
            image.retire(&mut self.retired);
        }
        if let Some(image) = self.popup_image.take() {
            image.retire(&mut self.retired);
        }
        std::mem::take(&mut self.retired)
    }
    pub fn retire_images(&mut self, window: &mut Window) {
        let retired = std::mem::take(&mut self.retired);
        if retired.is_empty() {
            return;
        }
        window.on_next_frame(move |window, _| {
            for image in retired {
                let _ = window.drop_image(image);
            }
        });
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        let _ = self.client.send("close", json!({}));
        let process = self.process.clone();
        // EOF/close normally tears WebKit down; bound shutdown if the child hangs.
        std::thread::spawn(move || {
            // Allow the helper's two-second download-cancellation grace to finish.
            for _ in 0..60 {
                let finished = process
                    .lock()
                    .ok()
                    .is_none_or(|mut process| process.try_wait().ok().flatten().is_some());
                if finished {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            if let Ok(mut process) = process.lock() {
                let _ = process.kill();
                let _ = process.wait();
            }
        });
    }
}

pub fn paint(image: &Arc<RenderImage>, bounds: Bounds<Pixels>, window: &mut Window) -> Result<()> {
    window.paint_image(bounds, bounds, Corners::default(), image.clone(), 0, false)
}

fn receive(
    output: impl Read,
    events: &async_channel::Sender<Event>,
    pending: &Mutex<HashMap<u64, bool>>,
) -> Result<()> {
    let mut reader = BufReader::new(output);
    loop {
        let mut line = Vec::new();
        if reader
            .by_ref()
            .take(MAX_HEADER_BYTES as u64 + 1)
            .read_until(b'\n', &mut line)?
            == 0
        {
            return Ok(());
        }
        if line.len() > MAX_HEADER_BYTES || line.last() != Some(&b'\n') {
            bail!("Invalid browser response header");
        }
        let message: Value =
            serde_json::from_slice(&line).context("Invalid browser response JSON")?;
        if let Some(id) = message["id"].as_u64() {
            pending
                .lock()
                .map_err(|_| anyhow::anyhow!("Browser request lock failed"))?
                .remove(&id);
        }
        let event = match message["event"].as_str() {
            Some("ready") => Event::Ready,
            Some("fullscreen") => Event::Fullscreen(serde_json::from_value(
                message
                    .get("id")
                    .context("Browser fullscreen event has no id")?
                    .clone(),
            )?),
            Some("ime") => Event::Ime(serde_json::from_value(message)?),
            Some("download") => Event::Download(crate::browser_downloads::Download::parse(
                message["download"].clone(),
            )?),
            Some("audio") => Event::Audio(serde_json::from_value(message["audio"].clone())?),
            Some("popup_error") => {
                let popup: Option<String> = serde_json::from_value(message["popupId"].clone())?;
                anyhow::ensure!(
                    popup.as_deref().is_none_or(crate::browser_popups::valid_id),
                    "Invalid browser page error target"
                );
                Event::PopupError(format!(
                    "{}: {}",
                    message["error"]["code"]
                        .as_str()
                        .context("Browser page error has no code")?,
                    message["error"]["message"]
                        .as_str()
                        .context("Browser page error has no message")?
                ))
            }
            Some("popups") => Event::Popups(crate::browser_popups::Update::parse(message)?),
            Some("file_choosers") => Event::FileChoosers(
                crate::browser_file_chooser::parse_records(message["choosers"].clone())?,
            ),
            Some("option_menus") => Event::OptionMenus(crate::browser_option_menu::parse_records(
                message["menus"].clone(),
            )?),
            Some("color_choosers") => Event::ColorChoosers(
                crate::browser_color_chooser::parse_records(message["choosers"].clone())?,
            ),
            Some("dialogs") => Event::Dialogs(crate::browser_dialogs::parse_records(
                message["dialogs"].clone(),
            )?),
            Some("error") => Event::Error(format!(
                "{}: {}",
                message["error"]["code"]
                    .as_str()
                    .context("Browser error has no code")?,
                message["error"]["message"]
                    .as_str()
                    .context("Browser error has no message")?,
            )),
            Some("frame") => {
                let mut frame: Frame = serde_json::from_value(message)?;
                frame.read_pixels(&mut reader)?;
                Event::Frame(frame)
            }
            _ => Event::Result {
                id: message["id"]
                    .as_u64()
                    .context("Browser response has no request id")?,
                result: message
                    .get("error")
                    .map_or_else(|| Ok(message["result"].clone()), |error| Err(error.clone())),
            },
        };
        if events.send_blocking(event).is_err() {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame_browser() -> (Browser, mpsc::Receiver<Value>) {
        let (commands, receiver) = mpsc::sync_channel(64);
        (
            Browser {
                client: Client {
                    commands,
                    sequence: Arc::new(AtomicU64::new(1)),
                    pending: Arc::new(Mutex::new(HashMap::new())),
                },
                process: Arc::new(Mutex::new(Command::new("true").spawn().unwrap())),
                ready: true,
                generation: 1,
                viewport: Some((1., 1., 1.)),
                loading: None,
                pending_ack: Arc::new(AtomicU64::new(0)),
                image: None,
                popup_image: None,
                popups: crate::browser_popups::State::default(),
                pending_popup: false,
                retired: vec![],
                scene: None,
                active_id: None,
                ime_boundary: 0,
                audio: None,
                audio_request: None,
                focused: false,
                focus_target: None,
            },
            receiver,
        )
    }
    fn scene_command(receiver: &mpsc::Receiver<Value>) -> Value {
        let command = receiver
            .try_iter()
            .find(|command| {
                command["method"] == "evaluate"
                    && command["params"]["script"].as_str().is_some_and(|script| {
                        script.starts_with("window.cutboardEmbeds.update(...")
                    })
            })
            .expect("Missing embed scene update");
        let script = command["params"]["script"].as_str().unwrap();
        serde_json::from_str(
            script
                .strip_prefix("window.cutboardEmbeds.update(...")
                .unwrap()
                .strip_suffix(')')
                .unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn embed_layout_updates_retain_resolution_until_visibility_or_content_changes() {
        let (mut browser, receiver) = frame_browser();
        let mut plans = json!([
            {"id":"visible","visible":true,"x":10,"futureField":{"preserved":true},"resolution":{"content":{"type":"document","html":"<input>"}}},
            {"id":"offscreen","visible":false,"x":1000,"resolution":{"content":{"type":"document","html":"<table>"}}}
        ]);
        plans[0]["resolution"]["content"]["html"] =
            json!(format!("<input><!--{}-->", "x".repeat(512 * 1024)));
        browser.sync(1., 1., 1., &plans, None, false).unwrap();
        let initial = scene_command(&receiver);
        assert!(serde_json::to_vec(&initial).unwrap().len() > 512 * 1024);
        assert_eq!(initial, json!([plans, null]));
        plans[0]["x"] = json!(20);
        browser
            .sync(1., 1., 1., &plans, Some("visible"), false)
            .unwrap();
        let update = scene_command(&receiver);
        assert!(serde_json::to_vec(&update).unwrap().len() < 1024);
        assert_eq!(update[1], "visible");
        assert_eq!(update[0][0]["x"], 20);
        assert_eq!(update[0][0]["futureField"], plans[0]["futureField"]);
        assert!(update[0][0].get("resolution").is_none());
        assert!(update[0][1].get("resolution").is_none());
        plans[1]["visible"] = json!(true);
        browser
            .sync(1., 1., 1., &plans, Some("visible"), false)
            .unwrap();
        let update = scene_command(&receiver);
        assert_eq!(update[0][1]["resolution"], plans[1]["resolution"]);
        assert!(update[0][0].get("resolution").is_none());
        plans[0]["resolution"]["generationStream"] = json!({"sequence":1,"html":"partial"});
        browser
            .sync(1., 1., 1., &plans, Some("visible"), false)
            .unwrap();
        assert_eq!(
            scene_command(&receiver)[0][0]["resolution"],
            plans[0]["resolution"]
        );
        plans[0]["resolution"]["content"]["html"] = json!("<input value=changed>");
        plans[0]["visible"] = json!(false);
        browser
            .sync(1., 1., 1., &plans, Some("visible"), false)
            .unwrap();
        assert_eq!(
            scene_command(&receiver)[0][0]["resolution"],
            plans[0]["resolution"]
        );
        plans[0]["visible"] = json!(true);
        browser
            .sync(1., 1., 1., &plans, Some("visible"), false)
            .unwrap();
        assert_eq!(
            scene_command(&receiver)[0][0]["resolution"],
            plans[0]["resolution"]
        );
        plans.as_array_mut().unwrap().swap(0, 1);
        browser
            .sync(1., 1., 1., &plans, Some("visible"), false)
            .unwrap();
        let update = scene_command(&receiver);
        assert_eq!(update[0][0]["id"], "offscreen");
        assert!(update[0][0].get("resolution").is_none());
        assert!(update[0][1].get("resolution").is_none());
        browser.sync(1., 1., 1., &json!([]), None, false).unwrap();
        assert_eq!(scene_command(&receiver)[0], json!([]));
        browser.sync(1., 1., 1., &plans, None, false).unwrap();
        assert_eq!(scene_command(&receiver)[0], plans);
        browser.sync(2., 1., 1., &plans, None, false).unwrap();
        assert_eq!(scene_command(&receiver)[0], plans);
    }
    #[test]
    fn unpainted_popup_switches_do_not_retain_retired_cpu_frames() {
        let (mut browser, receiver) = frame_browser();
        browser.popups.generation = 1;
        let mut previous: Option<std::sync::Weak<RenderImage>> = None;
        for serial in 1..=80 {
            let update=crate::browser_popups::Update::parse(json!({"popups":[{"id":"12345678-1234-1234-1234-123456789abc","sourcePopupId":null,"title":"Page","uri":"about:blank","ready":true,"navigationSerial":1}],"selectedPopupId":"12345678-1234-1234-1234-123456789abc","target":{"popupId":"12345678-1234-1234-1234-123456789abc","presentationSerial":serial,"navigationSerial":1,"generation":1}})).unwrap();
            browser.receive_popups(update).unwrap();
            assert!(
                browser.retired.is_empty(),
                "Unpainted frame was held for a future GPUI frame"
            );
            assert!(
                previous
                    .take()
                    .is_none_or(|image| image.upgrade().is_none()),
                "Retired CPU pixels remain referenced"
            );
            browser
                .receive_frame(Frame {
                    sequence: serial,
                    generation: 1,
                    target: browser.popups.target.clone().unwrap(),
                    width: 1,
                    height: 1,
                    stride: 4,
                    byte_length: 4,
                    pixels: vec![0, 128, 255, 255],
                })
                .unwrap();
            previous = Some(Arc::downgrade(&browser.popup_image.as_ref().unwrap().data));
            while receiver.try_recv().is_ok() {}
        }
        let image = browser.popup_image.as_ref().unwrap().clone();
        image.painted.store(true, Ordering::Release);
        let weak = Arc::downgrade(&image.data);
        drop(image);
        let retirement = browser.take_retired_images();
        assert_eq!(
            retirement.len(),
            1,
            "Painted texture must remain alive for deferred atlas removal"
        );
        assert!(weak.upgrade().is_some());
        drop(retirement);
        assert!(weak.upgrade().is_none());
    }

    #[test]
    fn browser_stream_audio_is_typed_and_rejects_incomplete_state() {
        let (sender, receiver) = async_channel::unbounded();
        let pending = Mutex::new(HashMap::new());
        receive(
            b"{\"event\":\"audio\",\"audio\":{\"muted\":true,\"playingAudio\":false}}\n".as_slice(),
            &sender,
            &pending,
        )
        .unwrap();
        assert!(matches!(
            receiver.try_recv().unwrap(),
            Event::Audio(Audio {
                muted: true,
                playing_audio: false
            })
        ));
        for state in [
            json!({"muted":false}),
            json!({"muted":"false","playingAudio":false}),
        ] {
            let message = format!("{}\n", json!({"event":"audio","audio":state}));
            assert!(receive(message.as_bytes(), &sender, &pending).is_err());
        }
    }

    #[test]
    fn browser_stream_decodes_bounded_download_records() {
        let (sender, receiver) = async_channel::unbounded();
        let pending = Mutex::new(HashMap::new());
        let record = json!({"id":"11111111-1111-4111-8111-111111111111","uri":"blob:local","suggestedName":"data.bin","status":"requested","destination":null,"receivedBytes":0,"totalBytes":256,"error":null});
        let message = format!("{}\n", json!({"event":"download","download":record}));
        receive(message.as_bytes(), &sender, &pending).unwrap();
        let Event::Download(download) = receiver.try_recv().unwrap() else {
            panic!("Expected download event");
        };
        assert_eq!(download.suggested_name, "data.bin");
        assert_eq!(download.total_bytes, Some(256));
        for (key, value) in [
            ("id", json!("not-a-uuid")),
            ("receivedBytes", json!(-1)),
            ("suggestedName", json!("x".repeat(256))),
            ("status", json!("unknown")),
        ] {
            let mut record = record.clone();
            record[key] = value;
            let message = format!("{}\n", json!({"event":"download","download":record}));
            assert!(receive(message.as_bytes(), &sender, &pending).is_err());
        }
    }

    #[test]
    fn browser_stream_preserves_frame_bytes_and_rejects_invalid_lengths() {
        let (sender, receiver) = async_channel::unbounded();
        let pending = Mutex::new(HashMap::new());
        let pixels = [1_u8, 2, 3, 255, 4, 5, 6, 128];
        let mut input = b"{\"event\":\"ready\"}\n{\"event\":\"frame\",\"sequence\":1,\"generation\":7,\"target\":{\"popupId\":null,\"presentationSerial\":0,\"navigationSerial\":0,\"generation\":7},\"width\":2,\"height\":1,\"stride\":8,\"byteLength\":8}\n".to_vec();
        input.extend(pixels);
        input.extend(b"{\"id\":2,\"result\":true}\n");
        input.extend(b"{\"event\":\"error\",\"error\":{\"code\":\"UNAVAILABLE\",\"message\":\"WebKitGTK is required\"}}\n");
        receive(input.as_slice(), &sender, &pending).unwrap();
        assert!(matches!(receiver.try_recv().unwrap(), Event::Ready));
        let Event::Frame(frame) = receiver.try_recv().unwrap() else {
            panic!("Expected frame")
        };
        assert_eq!(frame.generation, 7);
        assert_eq!(
            frame.into_image().unwrap().as_bytes(0).unwrap(),
            [1, 2, 3, 255, 7, 9, 11, 128]
        );
        assert!(matches!(
            receiver.try_recv().unwrap(),
            Event::Result {
                id: 2,
                result: Ok(Value::Bool(true))
            }
        ));
        assert!(
            matches!(receiver.try_recv().unwrap(),Event::Error(message) if message=="UNAVAILABLE: WebKitGTK is required")
        );
        for (width, height, stride, length) in [
            (0, 1, 0, 0),
            (16_385, 1, 65_540, 65_540),
            (2, 1, 12, 12),
            (2, 1, 8, 7),
            (8192, 8192, 32768, 268435456),
        ] {
            let mut frame: Frame = serde_json::from_value(json!({"sequence":1,"generation":1,"target":{"popupId":null,"presentationSerial":0,"navigationSerial":0,"generation":1},"width":width,"height":height,"stride":stride,"byteLength":length})).unwrap();
            assert!(frame.read_pixels(&mut &[][..]).is_err());
        }
        assert!(receive(&b"{\"event\":\"frame\",\"sequence\":1,\"generation\":1,\"target\":{\"popupId\":null,\"presentationSerial\":0,\"navigationSerial\":0,\"generation\":1},\"width\":2,\"height\":1,\"stride\":8,\"byteLength\":8}\nabc"[..], &sender,&pending).is_err());
    }

    #[test]
    fn browser_frames_convert_cairo_alpha_to_straight_bgra() {
        let mut frame = Frame {
            sequence: 1,
            generation: 1,
            target: crate::browser_popups::Target {
                popup_id: None,
                presentation_serial: 0,
                navigation_serial: 0,
                generation: 1,
            },
            width: 4,
            height: 1,
            stride: 16,
            byte_length: 16,
            pixels: Vec::new(),
        };
        let cairo: &[u8] = &[
            0, 0, 0, 0, 0, 0, 179, 179, 32, 64, 96, 128, 17, 43, 241, 255,
        ];
        frame.read_pixels(&mut &cairo[..]).unwrap();
        let image = frame.into_image().unwrap();
        assert_eq!(
            image.as_bytes(0).unwrap(),
            [
                0, 0, 0, 0, 0, 0, 255, 179, 63, 127, 191, 128, 17, 43, 241, 255
            ]
        );
    }

    #[test]
    fn browser_inflight_limit_reserves_acknowledgements_and_releases_completed_slots() {
        let (commands, receiver) = mpsc::sync_channel(64);
        let pending = Arc::new(Mutex::new(HashMap::new()));
        let client = Client {
            commands,
            sequence: Arc::new(AtomicU64::new(1)),
            pending: pending.clone(),
        };
        for _ in 0..48 {
            client.send("evaluate", json!({"script":"null"})).unwrap();
        }
        assert!(
            client
                .send("key", json!({}))
                .unwrap_err()
                .to_string()
                .contains("48 pending")
        );
        // A JS modal blocks ordinary requests, but its bounded control lane stays live.
        let mut controls = Vec::new();
        for method in [
            "dialog_respond",
            "popup_select",
            "file_chooser_cancel",
            "option_menu_list",
            "option_menu_select",
            "option_menu_cancel",
            "dialog_list",
            "popup_close",
        ] {
            controls.push(client.send(method, json!({})).unwrap());
        }
        assert!(
            client
                .send("dialog_list", json!({}))
                .unwrap_err()
                .to_string()
                .contains("eight pending")
        );
        client.send("frame_ack", json!({"sequence":1})).unwrap();
        client.send("close", json!({})).unwrap();
        assert_eq!(pending.lock().unwrap().len(), 56);
        assert_eq!(receiver.try_recv().unwrap()["id"], 1);
        let (events, _) = async_channel::unbounded();
        receive(&b"{\"id\":1,\"result\":null}\n"[..], &events, &pending).unwrap();
        client.send("evaluate", json!({"script":"null"})).unwrap();
        assert_eq!(pending.lock().unwrap().len(), 56);
        let result = format!(
            "{}\n",
            json!({"id":controls[0],"result":{"responded":true}})
        );
        receive(result.as_bytes(), &events, &pending).unwrap();
        client.send("dialog_list", json!({})).unwrap();
        assert_eq!(pending.lock().unwrap().len(), 56);
    }
}
