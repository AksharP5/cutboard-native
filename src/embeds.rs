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
        atomic::{AtomicU64, Ordering},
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
    width: u32,
    height: u32,
    stride: usize,
    #[serde(rename = "byteLength")]
    byte_length: usize,
    #[serde(skip)]
    pixels: Vec<u8>,
}

impl Frame {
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
            .context("Browser frame ended before its pixel payload")
    }

    pub fn into_image(mut self) -> Result<Arc<RenderImage>> {
        // Cairo sends premultiplied BGRA; GPUI samples straight BGRA and applies alpha.
        for pixel in self.pixels.as_chunks_mut::<4>().0 {
            if matches!(pixel[3], 0 | 255) {
                continue;
            }
            pixel.swap(0, 2);
            swap_rgba_pa_to_bgra(pixel);
        }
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
    Frame(Frame),
    Result {
        id: u64,
        result: std::result::Result<Value, Value>,
    },
    Error(String),
}

pub struct Presentation {
    image: Option<Arc<RenderImage>>,
    client: Client,
    pending: Arc<AtomicU64>,
    sequence: u64,
}

impl Presentation {
    pub fn paint(&self, bounds: Bounds<Pixels>, window: &mut Window) -> Result<()> {
        if let Some(image) = &self.image {
            paint(image, bounds, window)?;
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

impl Client {
    pub fn send(&self, method: &str, params: Value) -> Result<u64> {
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        let control = matches!(method, "frame_ack" | "close");
        if !control {
            let mut pending = self
                .pending
                .lock()
                .map_err(|_| anyhow::anyhow!("Browser request lock failed"))?;
            let modal = matches!(method, "dialog_list" | "dialog_respond");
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
    pub image: Option<Arc<RenderImage>>,
    pub retired: Vec<Arc<RenderImage>>,
    scene: Option<Value>,
    pub active_id: Option<String>,
    pub ime_boundary: u64,
    pub audio: Option<Audio>,
    pub audio_request: Option<u64>,
    focused: bool,
}

impl Browser {
    pub fn presentation(&self) -> Presentation {
        Presentation {
            image: self.image.clone(),
            client: self.client.clone(),
            pending: self.pending_ack.clone(),
            sequence: self.pending_ack.load(Ordering::Acquire),
        }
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
                retired: Vec::new(),
                scene: None,
                active_id: None,
                ime_boundary: 0,
                audio: None,
                audio_request: None,
                focused: false,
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
            self.ime_boundary = id;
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
            let scene = json!([plans, active]);
            let active_changed = active != self.active_id.as_deref();
            if active_changed || self.scene.is_none() {
                self.ime_boundary = self.client.send("focus", json!({"focused":false}))?;
                self.focused = false;
            }
            self.client.send(
                "evaluate",
                json!({"script":format!("window.cutboardEmbeds.update(...{})",scene)}),
            )?;
            if active_changed && let Some(id) = active {
                self.client.send("evaluate", json!({"script":format!("window.cutboardEmbeds.activate({})",serde_json::to_string(id)?)}))?;
            }
            self.active_id = active.map(str::to_owned);
            self.scene = Some(scene);
        }
        let focused = focused && active.is_some();
        if self.focused != focused {
            self.ime_boundary = self.client.send("focus", json!({"focused":focused}))?;
            self.focused = focused;
        }
        Ok(())
    }

    pub fn receive_frame(&mut self, frame: Frame) -> Result<()> {
        let sequence = frame.sequence;
        if frame.generation == self.generation {
            let image = frame.into_image()?;
            if let Some(previous) = self.image.replace(image) {
                self.retired.push(previous);
            }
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
        let mut input = b"{\"event\":\"ready\"}\n{\"event\":\"frame\",\"sequence\":1,\"generation\":7,\"width\":2,\"height\":1,\"stride\":8,\"byteLength\":8}\n".to_vec();
        input.extend(pixels);
        input.extend(b"{\"id\":2,\"result\":true}\n");
        input.extend(b"{\"event\":\"error\",\"error\":{\"code\":\"UNAVAILABLE\",\"message\":\"WebKitGTK is required\"}}\n");
        receive(input.as_slice(), &sender, &pending).unwrap();
        assert!(matches!(receiver.try_recv().unwrap(), Event::Ready));
        let Event::Frame(frame) = receiver.try_recv().unwrap() else {
            panic!("Expected frame")
        };
        assert_eq!(frame.generation, 7);
        assert_eq!(frame.pixels, pixels);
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
            let mut frame: Frame = serde_json::from_value(json!({"sequence":1,"generation":1,"width":width,"height":height,"stride":stride,"byteLength":length})).unwrap();
            assert!(frame.read_pixels(&mut &[][..]).is_err());
        }
        assert!(receive(&b"{\"event\":\"frame\",\"sequence\":1,\"generation\":1,\"width\":2,\"height\":1,\"stride\":8,\"byteLength\":8}\nabc"[..], &sender,&pending).is_err());
    }

    #[test]
    fn browser_frames_convert_cairo_alpha_to_straight_bgra() {
        let frame = Frame {
            sequence: 1,
            generation: 1,
            width: 4,
            height: 1,
            stride: 16,
            byte_length: 16,
            pixels: vec![
                0, 0, 0, 0, 0, 0, 179, 179, 32, 64, 96, 128, 17, 43, 241, 255,
            ],
        };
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
        for _ in 0..8 {
            controls.push(client.send("dialog_respond", json!({})).unwrap());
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
