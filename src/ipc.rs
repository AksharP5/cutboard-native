use anyhow::{Context, Result, bail};
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    io::{BufRead, BufReader, Write},
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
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
    pub recovery: Option<Value>,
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
    recovery: Option<Value>,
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
            state.recovery = patch.recovery;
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
    pub editing_layer: Option<crate::render::PaintedLayer>,
}

pub enum Event {
    State(Box<PreparedState>),
    Error(String),
    Result {
        method: String,
        value: Value,
        context: Option<u64>,
    },
}

pub struct Command {
    pub method: String,
    pub params: Value,
    pub context: Option<u64>,
    coalesce_pointer: bool,
}

// A queued command is a barrier. Only adjacent, explicitly opted-in geometry
// moves with identical modifiers can replace each other before transmission.
fn next_command(
    commands: &mpsc::Receiver<Command>,
    pending: &mut Option<Command>,
) -> Option<Command> {
    let mut command = pending.take().or_else(|| commands.recv().ok())?;
    while command.coalesce_pointer {
        let Ok(next) = commands.try_recv() else {
            break;
        };
        if next.coalesce_pointer
            && ["shift", "alt", "ctrl"]
                .iter()
                .all(|key| command.params[key] == next.params[key])
        {
            command = next;
        } else {
            *pending = Some(next);
            break;
        }
    }
    Some(command)
}

#[derive(Clone)]
pub struct Client {
    sender: mpsc::Sender<Command>,
    socket: PathBuf,
    identity: Arc<Mutex<Option<DocumentIdentity>>>,
    events: async_channel::Sender<Event>,
    lifetime: Arc<ClientLifetime>,
}

#[derive(Default)]
struct Connections {
    closed: AtomicBool,
    next_id: AtomicU64,
    sockets: Mutex<HashMap<u64, UnixStream>>,
}

impl Connections {
    fn track(self: &Arc<Self>, stream: &UnixStream) -> Result<ConnectionLease> {
        let mut sockets = self
            .sockets
            .lock()
            .map_err(|_| anyhow::anyhow!("Connection registry lock failed"))?;
        anyhow::ensure!(
            !self.closed.load(Ordering::Acquire),
            "The native document client is closed"
        );
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        sockets.insert(id, stream.try_clone()?);
        Ok(ConnectionLease {
            connections: self.clone(),
            id,
        })
    }

    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        if let Ok(mut sockets) = self.sockets.lock() {
            for (_, socket) in sockets.drain() {
                let _ = socket.shutdown(std::net::Shutdown::Both);
            }
        }
    }
}

struct ConnectionLease {
    connections: Arc<Connections>,
    id: u64,
}

impl Drop for ConnectionLease {
    fn drop(&mut self) {
        if let Ok(mut sockets) = self.connections.sockets.lock() {
            sockets.remove(&self.id);
        }
    }
}

struct ClientLifetime {
    connections: Arc<Connections>,
    events: async_channel::Sender<Event>,
    wake: mpsc::Sender<Command>,
}

impl ClientLifetime {
    fn close(&self) {
        self.events.close();
        self.connections.close();
        let _ = self.wake.send(Command {
            method: String::new(),
            params: Value::Null,
            context: None,
            coalesce_pointer: false,
        });
    }
}

impl Drop for ClientLifetime {
    fn drop(&mut self) {
        self.close();
    }
}

#[derive(Clone)]
struct DocumentIdentity {
    pid: u64,
    file: Option<PathBuf>,
}

impl DocumentIdentity {
    fn from_ping(state: &Value) -> Option<Self> {
        Some(Self {
            pid: state["enginePid"].as_u64()?,
            file: state["filePath"].as_str().map(PathBuf::from),
        })
    }

    fn check(&self, other: &Self) -> Result<()> {
        if self.pid != other.pid && self.file != other.file {
            bail!("The document engine now owns a different drawing; refusing to attach");
        }
        Ok(())
    }
}

impl Client {
    pub fn start(socket: PathBuf) -> (Self, async_channel::Receiver<Event>) {
        let (sender, commands) = mpsc::channel::<Command>();
        let (events, receiver) = async_channel::unbounded();
        let command_socket = socket.clone();
        let command_events = events.clone();
        let identity = Arc::new(Mutex::new(
            request(&socket, "ping", json!({}))
                .ok()
                .as_ref()
                .and_then(DocumentIdentity::from_ping),
        ));
        let command_identity = identity.clone();
        let readonly_identity = identity.clone();
        let readonly_socket = socket.clone();
        let readonly_events = events.clone();
        let connections = Arc::new(Connections::default());
        let command_connections = connections.clone();
        let subscription_connections = connections.clone();
        let lifetime = Arc::new(ClientLifetime {
            connections,
            events: events.clone(),
            wake: sender.clone(),
        });
        std::thread::spawn(move || {
            let mut connection = None;
            let mut pending = None;
            while let Some(command) = next_command(&commands, &mut pending) {
                if command_connections.closed.load(Ordering::Acquire) {
                    break;
                }
                let result = (|| -> Result<Value> {
                    if connection.is_none() {
                        let stream = connect(&command_socket)?;
                        let lease = command_connections.track(&stream)?;
                        let mut reader = BufReader::new(stream);
                        let ping = request_stream(&mut reader, "ping", json!({}))?;
                        let actual = DocumentIdentity::from_ping(&ping)
                            .context("Engine sent no document identity")?;
                        let expected = command_identity
                            .lock()
                            .map_err(|_| anyhow::anyhow!("Document identity lock failed"))?;
                        expected
                            .as_ref()
                            .context("Waiting for the document connection")?
                            .check(&actual)?;
                        connection = Some((reader, lease));
                    }
                    request_stream(
                        &mut connection.as_mut().context("No engine connection")?.0,
                        &command.method,
                        command.params,
                    )
                })();
                if result.is_err() {
                    connection = None;
                }
                let event = match result {
                    Ok(value) => Event::Result {
                        method: command.method,
                        value,
                        context: command.context,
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
            let mut editing_renderer = crate::render::Renderer::new();
            while !events.is_closed() && !subscription_connections.closed.load(Ordering::Acquire) {
                let result = (|| -> Result<()> {
                    let mut stream = UnixStream::connect(&socket)?;
                    let _lease = subscription_connections.track(&stream)?;
                    stream.write_all(
                        b"{\"id\":0,\"method\":\"subscribe\",\"params\":{\"incremental\":true}}\n",
                    )?;
                    let mut mirror = StateMirror::default();
                    for line in BufReader::new(stream).lines() {
                        let value: Value = serde_json::from_str(&line?)?;
                        let snapshot = mirror.receive(value)?;
                        let actual = DocumentIdentity {
                            pid: u64::from(snapshot.engine_pid),
                            file: snapshot.file_path.as_ref().map(PathBuf::from),
                        };
                        {
                            let mut expected = identity
                                .lock()
                                .map_err(|_| anyhow::anyhow!("Document identity lock failed"))?;
                            if let Some(expected) = expected.as_ref() {
                                expected.check(&actual)?;
                            }
                            *expected = Some(actual);
                        }
                        let state =
                            prepare(snapshot.clone(), &mut renderer, &mut editing_renderer)?;
                        if events.send_blocking(Event::State(Box::new(state))).is_err() {
                            return Ok(());
                        }
                    }
                    bail!("The document engine disconnected");
                })();
                if let Err(error) = result {
                    if subscription_connections.closed.load(Ordering::Acquire) {
                        break;
                    }
                    if events
                        .send_blocking(Event::Error(format!("{error:#}")))
                        .is_err()
                    {
                        break;
                    }
                    std::thread::sleep(Duration::from_secs(1));
                    if events.is_closed() || subscription_connections.closed.load(Ordering::Acquire)
                    {
                        break;
                    }
                    let file = identity.lock().ok().and_then(|identity| {
                        identity.as_ref().and_then(|identity| identity.file.clone())
                    });
                    if let Some(file) = file
                        && let Err(error) = ensure_service(Some(&socket), Some(&file))
                    {
                        let _ = events.send_blocking(Event::Error(format!(
                            "Could not reconnect to the drawing: {error:#}"
                        )));
                    }
                }
            }
        });
        (
            Self {
                sender,
                socket: readonly_socket,
                identity: readonly_identity,
                events: readonly_events,
                lifetime,
            },
            receiver,
        )
    }

    pub fn send(&self, method: impl Into<String>, params: Value) {
        self.send_command(Command {
            method: method.into(),
            params,
            context: None,
            coalesce_pointer: false,
        });
    }

    /// Closing a window must release its text lease and prevent service restart.
    pub fn close(&self) {
        self.lifetime.close();
    }

    pub fn send_with_context(&self, method: impl Into<String>, params: Value, context: u64) {
        self.send_command(Command {
            method: method.into(),
            params,
            context: Some(context),
            coalesce_pointer: false,
        });
    }

    /// Latest-position geometry only. Freehand, eraser, lasso, autoshape and
    /// laser input must use send(), preserving every sampled point.
    pub fn send_pointer_move(&self, params: Value) {
        self.send_command(Command {
            method: "ui.pointer".into(),
            coalesce_pointer: params["phase"] == "move",
            params,
            context: None,
        });
    }

    fn send_command(&self, command: Command) {
        if self.lifetime.connections.closed.load(Ordering::Acquire) {
            return;
        }
        let Command {
            method,
            params,
            context,
            coalesce_pointer,
        } = command;
        if method == "asset_search" {
            let socket = self.socket.clone();
            let identity = self.identity.clone();
            let events = self.events.clone();
            let job_id = params.get("jobId").cloned().unwrap_or(Value::Null);
            let connections = self.lifetime.connections.clone();
            std::thread::spawn(move || {
                let result = (|| -> Result<Value> {
                    let stream = connect(&socket)?;
                    let _lease = connections.track(&stream)?;
                    stream.set_read_timeout(Some(Duration::from_secs(300)))?;
                    let mut reader = BufReader::new(stream);
                    let actual = DocumentIdentity::from_ping(&request_stream(
                        &mut reader,
                        "ping",
                        json!({}),
                    )?)
                    .context("Engine sent no document identity")?;
                    identity
                        .lock()
                        .map_err(|_| anyhow::anyhow!("Document identity lock failed"))?
                        .as_ref()
                        .context("Waiting for the document connection")?
                        .check(&actual)?;
                    request_stream(&mut reader, &method, params)
                })();
                let event = match result {
                    Ok(value) => Event::Result {
                        method,
                        value,
                        context,
                    },
                    Err(error) => Event::Result {
                        method: "asset_search_failed".into(),
                        value: json!({"jobId":job_id,"error":format!("{error:#}")}),
                        context,
                    },
                };
                let _ = events.send_blocking(event);
            });
            return;
        }
        let _ = self.sender.send(Command {
            method,
            params,
            context,
            coalesce_pointer,
        });
    }
}

pub fn request(socket: &Path, method: &str, params: Value) -> Result<Value> {
    request_stream(&mut BufReader::new(connect(socket)?), method, params)
}

fn connect(socket: &Path) -> Result<UnixStream> {
    let stream = UnixStream::connect(socket)
        .with_context(|| format!("Could not connect to {}", socket.display()))?;
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    Ok(stream)
}

fn request_stream(
    reader: &mut BufReader<UnixStream>,
    method: &str,
    params: Value,
) -> Result<Value> {
    let message = json!({"id":1,"method":method,"params":params});
    serde_json::to_writer(reader.get_mut(), &message)?;
    reader.get_mut().write_all(b"\n")?;
    let mut response = String::new();
    reader.read_line(&mut response)?;
    let mut response: Value =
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
        .as_object_mut()
        .and_then(|response| response.remove("result"))
        .context("Engine response has no result")
}

fn prepare(
    snapshot: Snapshot,
    renderer: &mut crate::render::Renderer,
    editing_renderer: &mut crate::render::Renderer,
) -> Result<PreparedState> {
    let zoom = snapshot.ui["zoom"].as_f64().unwrap_or(1.0);
    let layers = renderer.prepare(&snapshot.layers, zoom)?;
    let editing_layer = match snapshot
        .ui
        .get("editingLayer")
        .filter(|value| !value.is_null())
    {
        Some(value) => {
            let layer: Layer = serde_json::from_value(value.clone())
                .context("Invalid native text editing layer")?;
            editing_renderer.prepare(&[layer], zoom)?.into_iter().next()
        }
        None => {
            editing_renderer.prepare(&[], zoom)?;
            None
        }
    };
    Ok(PreparedState {
        snapshot,
        layers,
        editing_layer,
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pointer_coalescing_retains_barriers_modifiers_and_lossless_samples() {
        let (sender, receiver) = mpsc::channel();
        let movement = |x, shift, coalesce_pointer| Command {
            method: "ui.pointer".into(),
            params: json!({"phase":"move","x":x,"shift":shift}),
            context: None,
            coalesce_pointer,
        };
        sender.send(movement(1, false, true)).unwrap();
        sender.send(movement(2, false, true)).unwrap();
        sender
            .send(Command {
                method: "save".into(),
                params: json!({}),
                context: Some(11),
                coalesce_pointer: false,
            })
            .unwrap();
        sender.send(movement(3, false, true)).unwrap();
        sender.send(movement(4, true, true)).unwrap();
        sender.send(movement(5, true, true)).unwrap();
        sender.send(movement(6, true, false)).unwrap();
        sender.send(movement(7, true, false)).unwrap();
        drop(sender);
        let mut pending = None;
        let mut result = Vec::new();
        while let Some(command) = next_command(&receiver, &mut pending) {
            result.push((command.method, command.params["x"].clone(), command.context));
        }
        assert_eq!(
            result,
            vec![
                ("ui.pointer".into(), json!(2), None),
                ("save".into(), Value::Null, Some(11)),
                ("ui.pointer".into(), json!(3), None),
                ("ui.pointer".into(), json!(5), None),
                ("ui.pointer".into(), json!(6), None),
                ("ui.pointer".into(), json!(7), None),
            ]
        );
    }

    fn layer(id: &str) -> Value {
        json!({"id":id,"version":"v1","x":0,"y":0,"width":100,"height":80,"svg":"<svg/>"})
    }

    fn initial() -> Value {
        json!({"result":{
            "enginePid":1,"revision":4,"document":{
                "type":"excalidraw","version":2,"elements":[{"id":"a"},{"id":"b"},{"id":"c"}],
                "appState":{"vendor":true},"files":{"old":{"id":"old"}},"oldExtension":true
            },
            "ui":{"zoom":1},"layers":[layer("a"),layer("b"),layer("c")],"filePath":"/tmp/drawing.excalidraw",
            "dirty":false,"persistenceError":null,"canUndo":true,"canRedo":false
        }})
    }

    fn patch() -> Value {
        json!({"event":"patch","patch":{
            "enginePid":1,"baseRevision":4,"revision":5,
            "document":{
                "elements":{"upsert":[{"id":"b","x":25}],"removed":["a"],"order":["c","b"]},
                "appState":{"vendor":42},"files":{"upsert":{"new":{"id":"new"}},"removed":["old"]},
                "extras":{"type":"excalidraw","version":2,"newExtension":true}
            },
            "ui":{"zoom":2},"layers":{"upsert":[{"id":"b","version":"v2","x":25,"y":0,"width":100,"height":80,"svg":"<svg>changed</svg>"}],"removed":["a"],"order":["c","b"]},
            "filePath":"/tmp/drawing.excalidraw","dirty":true,"persistenceError":"Disk full","canUndo":false,"canRedo":true
        }})
    }

    #[test]
    fn incremental_merge_preserves_order_extensions_files_and_shared_svg() {
        let mut mirror = StateMirror::default();
        let unchanged = mirror.receive(initial()).unwrap().layers[2].svg.clone();
        let state = mirror.receive(patch()).unwrap();
        assert_eq!(state.revision, 5);
        assert_eq!(
            state.document["elements"],
            json!([{"id":"c"},{"id":"b","x":25}])
        );
        assert_eq!(state.document["appState"]["vendor"], 42);
        assert_eq!(state.document["files"], json!({"new":{"id":"new"}}));
        assert_eq!(state.document["newExtension"], true);
        assert!(state.document.get("oldExtension").is_none());
        assert_eq!(
            state
                .layers
                .iter()
                .map(|layer| layer.id.as_str())
                .collect::<Vec<_>>(),
            ["c", "b"]
        );
        assert!(Arc::ptr_eq(&unchanged, &state.layers[0].svg));
        assert!(Arc::ptr_eq(&unchanged, &state.clone().layers[0].svg));
        assert_eq!(state.layers[1].svg.as_ref(), "<svg>changed</svg>");
        assert!(state.dirty && !state.can_undo && state.can_redo);
        assert_eq!(state.persistence_error.as_deref(), Some("Disk full"));
    }

    #[test]
    fn stream_gaps_bad_orders_and_wrong_document_restarts_fail_explicitly() {
        let mut mirror = StateMirror::default();
        mirror.receive(initial()).unwrap();
        let mut gap = patch();
        gap["patch"]["baseRevision"] = json!(3);
        assert!(
            mirror
                .receive(gap)
                .err()
                .unwrap()
                .to_string()
                .contains("revision gap")
        );
        assert_eq!(mirror.snapshot.as_ref().unwrap().revision, 4);
        let mut invalid = patch();
        invalid["patch"]["layers"]["order"] = json!(["c", "missing"]);
        assert!(
            mirror
                .receive(invalid)
                .err()
                .unwrap()
                .to_string()
                .contains("ordering ID")
        );
        let identity = DocumentIdentity {
            pid: 1,
            file: Some("/tmp/a.excalidraw".into()),
        };
        assert!(
            identity
                .check(&DocumentIdentity {
                    pid: 2,
                    file: Some("/tmp/b.excalidraw".into())
                })
                .is_err()
        );
        assert!(
            identity
                .check(&DocumentIdentity {
                    pid: 2,
                    file: identity.file.clone()
                })
                .is_ok()
        );
    }
}
