use anyhow::{Context, Result, bail};
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    io::{BufRead, BufReader, Write},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    sync::{Arc, mpsc},
    time::Duration,
};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    pub id: String,
    pub version: Value,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(deserialize_with = "shared_string")]
    pub svg: Arc<str>,
}

fn shared_string<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Arc<str>, D::Error> {
    String::deserialize(deserializer).map(Arc::from)
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub engine_pid: u32,
    pub revision: u64,
    pub document: Value,
    pub ui: Value,
    pub layers: Vec<Layer>,
    pub file_path: Option<String>,
    pub dirty: bool,
    pub persistence_error: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Deserialize)]
#[serde(bound(deserialize = "T: Deserialize<'de>"))]
struct RecordPatch<T> {
    upsert: Vec<T>,
    removed: Vec<String>,
    order: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentPatch {
    elements: RecordPatch<Value>,
    app_state: Option<Value>,
    files: FilePatch,
    extras: Option<serde_json::Map<String, Value>>,
}

#[derive(Deserialize)]
struct FilePatch {
    upsert: serde_json::Map<String, Value>,
    removed: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatePatch {
    engine_pid: u32,
    base_revision: u64,
    revision: u64,
    document: DocumentPatch,
    ui: Value,
    layers: RecordPatch<Layer>,
    file_path: Option<String>,
    dirty: bool,
    persistence_error: Option<String>,
    can_undo: bool,
    can_redo: bool,
}

#[derive(Default)]
struct StateMirror {
    snapshot: Option<Snapshot>,
}

impl StateMirror {
    fn receive(&mut self, mut message: Value) -> Result<&Snapshot> {
        let envelope = message
            .as_object_mut()
            .context("Invalid subscription message")?;
        if let Some(error) = envelope.remove("error") {
            bail!("{error}");
        }
        if let Some(patch) = envelope.remove("patch") {
            let patch: StatePatch =
                serde_json::from_value(patch).context("Invalid incremental document state")?;
            let state = self
                .snapshot
                .as_mut()
                .context("Incremental state arrived before a full snapshot")?;
            if patch.engine_pid != state.engine_pid
                || patch.base_revision != state.revision
                || patch.revision < patch.base_revision
            {
                bail!("Document stream revision gap; reconnecting for a complete snapshot");
            }
            let document = state
                .document
                .as_object_mut()
                .context("Invalid document state")?;
            merge_records(
                document
                    .get_mut("elements")
                    .and_then(Value::as_array_mut)
                    .context("Document has no elements")?,
                patch.document.elements,
                |value| {
                    value["id"]
                        .as_str()
                        .map(str::to_owned)
                        .context("Element has no ID")
                },
            )?;
            if let Some(app_state) = patch.document.app_state {
                document.insert("appState".into(), app_state);
            }
            let files = document
                .get_mut("files")
                .and_then(Value::as_object_mut)
                .context("Document has no files")?;
            for id in patch.document.files.removed {
                files.remove(&id);
            }
            files.extend(patch.document.files.upsert);
            if let Some(extras) = patch.document.extras {
                document.retain(|key, _| matches!(key.as_str(), "elements" | "appState" | "files"));
                document.extend(extras);
            }
            merge_records(&mut state.layers, patch.layers, |layer| {
                Ok(layer.id.clone())
            })?;
            state.revision = patch.revision;
            state.ui = patch.ui;
            state.file_path = patch.file_path;
            state.dirty = patch.dirty;
            state.persistence_error = patch.persistence_error;
            state.can_undo = patch.can_undo;
            state.can_redo = patch.can_redo;
        } else {
            let state = envelope
                .remove("state")
                .or_else(|| envelope.remove("result"))
                .context("Subscription sent no document state")?;
            self.snapshot = Some(
                serde_json::from_value(state)
                    .context("Engine returned an invalid document snapshot")?,
            );
        }
        self.snapshot
            .as_ref()
            .context("Subscription has no document state")
    }
}

fn merge_records<T>(
    current: &mut Vec<T>,
    patch: RecordPatch<T>,
    id: impl Fn(&T) -> Result<String>,
) -> Result<()> {
    let mut order = current.iter().map(&id).collect::<Result<Vec<_>>>()?;
    let removed = patch.removed.into_iter().collect::<HashSet<_>>();
    order.retain(|key| !removed.contains(key));
    let mut values = current
        .drain(..)
        .map(|value| Ok((id(&value)?, value)))
        .collect::<Result<HashMap<_, _>>>()?;
    for key in &removed {
        values.remove(key);
    }
    let mut updated = HashSet::new();
    for value in patch.upsert {
        let key = id(&value)?;
        if !updated.insert(key.clone()) {
            bail!("Duplicate ID in incremental state: {key}");
        }
        if !values.contains_key(&key) {
            order.push(key.clone());
        }
        values.insert(key, value);
    }
    let order = patch.order.unwrap_or(order);
    if order.len() != values.len() {
        bail!("Incremental ordering omits document records");
    }
    *current = order
        .into_iter()
        .map(|key| {
            values
                .remove(&key)
                .with_context(|| format!("Invalid incremental ordering ID: {key}"))
        })
        .collect::<Result<_>>()?;
    Ok(())
}

pub struct PreparedState {
    pub snapshot: Snapshot,
    pub layers: Vec<crate::render::PaintedLayer>,
}

pub enum Event {
    State(PreparedState),
    Error(String),
    Result { method: String, value: Value },
}

pub struct Command {
    pub method: String,
    pub params: Value,
}

#[derive(Clone)]
pub struct Client {
    sender: mpsc::Sender<Command>,
}

impl Client {
    pub fn start(socket: PathBuf) -> (Self, async_channel::Receiver<Event>) {
        let (sender, commands) = mpsc::channel::<Command>();
        let (events, receiver) = async_channel::unbounded();
        let command_socket = socket.clone();
        let command_events = events.clone();
        let initial = request(&socket, "ping", json!({})).ok();
        std::thread::spawn(move || {
            while let Ok(command) = commands.recv() {
                let event = match request(&command_socket, &command.method, command.params) {
                    Ok(value) => Event::Result {
                        method: command.method,
                        value,
                    },
                    Err(error) => Event::Error(format!("{error:#}")),
                };
                if command_events.send_blocking(event).is_err() {
                    break;
                }
            }
        });
        std::thread::spawn(move || {
            let mut renderer = crate::render::Renderer::new();
            let mut known_file = initial
                .as_ref()
                .and_then(|state| state["filePath"].as_str())
                .map(PathBuf::from);
            let mut known_pid = initial
                .as_ref()
                .and_then(|state| state["enginePid"].as_u64());
            while !events.is_closed() {
                let result = (|| -> Result<()> {
                    let mut stream = UnixStream::connect(&socket)?;
                    stream.write_all(
                        b"{\"id\":0,\"method\":\"subscribe\",\"params\":{\"incremental\":true}}\n",
                    )?;
                    let mut mirror = StateMirror::default();
                    for line in BufReader::new(stream).lines() {
                        let value: Value = serde_json::from_str(&line?)?;
                        let snapshot = mirror.receive(value)?;
                        if known_pid != Some(u64::from(snapshot.engine_pid))
                            && known_file
                                .as_ref()
                                .is_some_and(|path| snapshot.file_path.as_deref() != path.to_str())
                        {
                            bail!(
                                "The document engine now owns a different drawing; refusing to attach"
                            );
                        }
                        known_pid = Some(u64::from(snapshot.engine_pid));
                        known_file = snapshot.file_path.as_ref().map(PathBuf::from);
                        let state = prepare(snapshot.clone(), &mut renderer)?;
                        if events.send_blocking(Event::State(state)).is_err() {
                            return Ok(());
                        }
                    }
                    bail!("The document engine disconnected");
                })();
                if let Err(error) = result {
                    if events
                        .send_blocking(Event::Error(format!("{error:#}")))
                        .is_err()
                    {
                        break;
                    }
                    std::thread::sleep(Duration::from_secs(1));
                    if let Some(file) = &known_file {
                        if let Err(error) = ensure_service(Some(&socket), Some(file)) {
                            let _ = events.send_blocking(Event::Error(format!(
                                "Could not reconnect to the drawing: {error:#}"
                            )));
                        }
                    }
                }
            }
        });
        (Self { sender }, receiver)
    }

    pub fn send(&self, method: impl Into<String>, params: Value) {
        let _ = self.sender.send(Command {
            method: method.into(),
            params,
        });
    }
}

pub fn request(socket: &Path, method: &str, params: Value) -> Result<Value> {
    let mut stream = UnixStream::connect(socket)
        .with_context(|| format!("Could not connect to {}", socket.display()))?;
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    let message = json!({"id":1,"method":method,"params":params});
    serde_json::to_writer(&mut stream, &message)?;
    stream.write_all(b"\n")?;
    let mut response = String::new();
    BufReader::new(stream).read_line(&mut response)?;
    let response: Value =
        serde_json::from_str(&response).context("Engine returned invalid JSON")?;
    if let Some(error) = response.get("error") {
        bail!(
            "{}",
            error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Engine request failed")
        );
    }
    response
        .get("result")
        .cloned()
        .context("Engine response has no result")
}

fn prepare(snapshot: Snapshot, renderer: &mut crate::render::Renderer) -> Result<PreparedState> {
    let zoom = snapshot.ui["zoom"].as_f64().unwrap_or(1.0);
    let layers = renderer.prepare(&snapshot.layers, zoom)?;
    Ok(PreparedState { snapshot, layers })
}

pub fn ensure_service(socket: Option<&Path>, file: Option<&Path>) -> Result<PathBuf> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut command = std::process::Command::new("bun");
    command
        .arg(root.join("agent/cli.ts"))
        .arg("serve")
        .arg("--json");
    if let Some(socket) = socket {
        command.arg("--socket").arg(socket);
    }
    if let Some(file) = file {
        command.arg("--file").arg(file);
    }
    let output = command
        .stdin(std::process::Stdio::null())
        .output()
        .context("Could not start the document engine. Bun must be installed")?;
    if !output.status.success() {
        bail!(
            "Could not open the document: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    let state: Value =
        serde_json::from_slice(&output.stdout).context("Engine startup returned invalid JSON")?;
    state
        .get("socketPath")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .context("Engine startup did not return a socket path")
}
