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

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum LayerKind {
    FrameTitle,
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PixelSnap {
    pub origin: [f64; 2],
    pub center: [f64; 2],
    pub angle: f64,
    pub padding: f64,
    pub shared_anchor: Option<PixelSnapAnchor>,
}

#[derive(Clone, Deserialize, PartialEq)]
pub struct PixelSnapAnchor {
    pub origin: [f64; 2],
    pub padding: f64,
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    pub id: String,
    pub version: Value,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub kind: Option<LayerKind>,
    pub pixel_snap: Option<PixelSnap>,
    pub fixed_hole: Option<[f64; 4]>,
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
    pub document: Arc<Value>,
    pub ui: Arc<Value>,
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

impl<T> RecordPatch<T> {
    fn is_empty(&self) -> bool {
        self.upsert.is_empty() && self.removed.is_empty() && self.order.is_none()
    }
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
    selection_outlines: Option<RecordPatch<Value>>,
    embeds: Option<RecordPatch<Value>>,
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
    elements_changed: bool,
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
            let elements_changed = !patch.document.elements.is_empty();
            let document_changed = elements_changed
                || patch.document.app_state.is_some()
                || !patch.document.files.upsert.is_empty()
                || !patch.document.files.removed.is_empty()
                || patch.document.extras.is_some();
            if document_changed {
                let document = Arc::make_mut(&mut state.document)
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
                    document
                        .retain(|key, _| matches!(key.as_str(), "elements" | "appState" | "files"));
                    document.extend(extras);
                }
            }
            merge_records(&mut state.layers, patch.layers, |layer| {
                Ok(layer.id.clone())
            })?;
            state.revision = patch.revision;
            let mut ui = patch.ui;
            if let Some(outline_patch) = patch.selection_outlines {
                let mut outlines = ui_records(&mut state.ui, "selectionOutlines");
                merge_records(&mut outlines, outline_patch, |value| {
                    value["id"]
                        .as_str()
                        .map(str::to_owned)
                        .context("Selection outline has no ID")
                })?;
                ui["selectionOutlines"] = Value::Array(outlines);
            }
            if let Some(embed_patch) = patch.embeds {
                let mut embeds = ui_records(&mut state.ui, "embeds");
                merge_embeds(&mut embeds, embed_patch)?;
                ui["embeds"] = Value::Array(embeds);
            }
            state.ui = ui.into();
            state.file_path = patch.file_path;
            state.dirty = patch.dirty;
            state.persistence_error = patch.persistence_error;
            state.recovery = patch.recovery;
            state.can_undo = patch.can_undo;
            state.can_redo = patch.can_redo;
            self.elements_changed = elements_changed;
        } else {
            let state = envelope
                .remove("state")
                .or_else(|| envelope.remove("result"))
                .context("Subscription sent no document state")?;
            self.snapshot = Some(
                serde_json::from_value(state)
                    .context("Engine returned an invalid document snapshot")?,
            );
            self.elements_changed = true;
        }
        self.snapshot
            .as_ref()
            .context("Subscription has no document state")
    }
}

fn ui_records(ui: &mut Arc<Value>, field: &str) -> Vec<Value> {
    let records = match Arc::get_mut(ui) {
        Some(ui) => ui.get_mut(field).map(Value::take),
        None => ui.get(field).cloned(),
    };
    match records {
        Some(Value::Array(records)) => records,
        _ => Vec::new(),
    }
}

fn merge_embeds(current: &mut Vec<Value>, mut patch: RecordPatch<Value>) -> Result<()> {
    if patch.is_empty() {
        return Ok(());
    }
    let indices = current
        .iter()
        .enumerate()
        .map(|(index, embed)| {
            Ok((
                embed["id"].as_str().context("Embed has no ID")?.to_owned(),
                index,
            ))
        })
        .collect::<Result<HashMap<_, _>>>()?;
    for update in &mut patch.upsert {
        let id = update["id"]
            .as_str()
            .context("Embed update has no ID")?
            .to_owned();
        let fields = update.as_object_mut().context("Invalid embed update")?;
        if !fields.contains_key("resolution") {
            let index = *indices.get(&id).context("New embed has no content")?;
            let resolution = current[index]
                .as_object_mut()
                .context("Invalid retained embed")?
                .remove("resolution")
                .context("Retained embed has no content")?;
            fields.insert("resolution".into(), resolution);
        }
        if !fields["resolution"].is_object() {
            bail!("Embed content is not an object");
        }
    }
    merge_records(current, patch, |embed| {
        embed["id"]
            .as_str()
            .map(str::to_owned)
            .context("Embed has no ID")
    })
}

fn merge_records<T>(
    current: &mut Vec<T>,
    patch: RecordPatch<T>,
    id: impl Fn(&T) -> Result<String>,
) -> Result<()> {
    if patch.is_empty() {
        return Ok(());
    }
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
    pub elements_changed: bool,
    pub layers: Vec<crate::render::PaintedLayer>,
    pub editing_layer: Option<crate::render::PaintedLayer>,
    pub editing_text_layer: Option<crate::render::PaintedLayer>,
    pub text_feedback_layer: Option<crate::render::PaintedLayer>,
    pub linear_feedback_layer: Option<crate::render::PaintedLayer>,
}

pub enum Event {
    State(Box<PreparedState>),
    Error(String),
    CommandError {
        method: String,
        context: Option<u64>,
        code: Option<String>,
        error: String,
    },
    Result {
        method: String,
        value: Value,
        context: Option<u64>,
    },
    BrowserRequest {
        request_id: String,
        host_token: String,
        method: String,
        params: Value,
    },
}

pub struct Command {
    pub method: String,
    pub params: Value,
    pub context: Option<u64>,
    coalescing: Option<Coalescing>,
}

#[derive(Clone, Copy, PartialEq)]
enum Coalescing {
    Pointer,
    Samples,
    Viewport,
    CursorHint,
}

fn same_pointer_stream(previous: &Value, next: &Value) -> bool {
    [
        "pointerId",
        "pointerType",
        "coordinateSpace",
        "button",
        "shift",
        "alt",
        "ctrl",
    ]
    .iter()
    .all(|key| previous[key] == next[key])
}

// Adjacent geometry updates replace one another; sampled contacts stay ordered.
// Every other queued command remains a barrier.
fn next_command(
    commands: &mpsc::Receiver<Command>,
    pending: &mut Option<Command>,
) -> Option<Command> {
    let mut command = pending.take().or_else(|| commands.recv().ok())?;
    if command.coalescing == Some(Coalescing::Samples) {
        let mut moves = vec![command.params.take()];
        while moves.len() < 64 {
            let Ok(next) = commands.try_recv() else { break };
            if next.coalescing == Some(Coalescing::Samples)
                && next.context.is_none()
                && command.context.is_none()
                && (same_pointer_stream(&moves[0], &next.params)
                    || [&moves[0], &next.params].iter().all(|sample| {
                        sample["pointerId"].is_u64()
                            && matches!(sample["pointerType"].as_str(), Some("touch" | "pen"))
                    }))
            {
                moves.push(next.params);
            } else {
                *pending = Some(next);
                break;
            }
        }
        if moves.len() == 1 {
            command.params = moves.pop().unwrap();
        } else {
            for sample in &mut moves {
                sample.as_object_mut().unwrap().remove("phase");
            }
            command.method = "ui.pointer_moves".into();
            command.params = json!({"moves": moves});
        }
        return Some(command);
    }
    while let Some(kind) = command.coalescing {
        let Ok(next) = commands.try_recv() else {
            break;
        };
        if next.coalescing == Some(kind)
            && (kind == Coalescing::Viewport || same_pointer_stream(&command.params, &next.params))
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
            coalescing: None,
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
        if self.file != other.file || self.file.is_none() && self.pid != other.pid {
            bail!("The document engine now owns a different drawing; refusing to attach");
        }
        Ok(())
    }
}

impl Client {
    pub fn start(socket: PathBuf) -> (Self, async_channel::Receiver<Event>) {
        Self::start_with_environment(socket, Vec::new())
    }

    #[cfg(test)]
    pub fn start_for_test(
        socket: PathBuf,
        state_home: PathBuf,
        data_home: PathBuf,
    ) -> (Self, async_channel::Receiver<Event>) {
        Self::start_with_environment(
            socket,
            vec![("XDG_STATE_HOME", state_home), ("XDG_DATA_HOME", data_home)],
        )
    }

    fn start_with_environment(
        socket: PathBuf,
        restart_environment: Vec<(&'static str, PathBuf)>,
    ) -> (Self, async_channel::Receiver<Event>) {
        let (sender, commands) = mpsc::channel::<Command>();
        let (events, receiver) = async_channel::unbounded();
        let command_socket = socket.clone();
        let command_events = events.clone();
        let initial = request(&socket, "ping", json!({})).and_then(|ping| {
            crate::engine_identity::verify(&ping, &socket)?;
            DocumentIdentity::from_ping(&ping).context("Engine sent no document identity")
        });
        let initial = match initial {
            Ok(identity) => Some(identity),
            Err(error) => {
                let _ = events.send_blocking(Event::Error(format!("{error:#}")));
                None
            }
        };
        let identity = Arc::new(Mutex::new(initial));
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
                        crate::engine_identity::verify(&ping, &command_socket)?;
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
                if result
                    .as_ref()
                    .is_err_and(|error| error.downcast_ref::<RequestRejected>().is_none())
                {
                    connection = None;
                }
                let event = match result {
                    Ok(value) => Event::Result {
                        method: command.method,
                        value,
                        context: command.context,
                    },
                    Err(error) => Event::CommandError {
                        method: command.method,
                        context: command.context,
                        code: error
                            .downcast_ref::<RequestRejected>()
                            .and_then(|error| error.code.clone()),
                        error: format!("{error:#}"),
                    },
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
                    let stream = connect(&socket)?;
                    let _lease = subscription_connections.track(&stream)?;
                    let mut reader = BufReader::new(stream);
                    let ping = request_stream(&mut reader, "ping", json!({}))?;
                    crate::engine_identity::verify(&ping, &socket)?;
                    let actual = DocumentIdentity::from_ping(&ping)
                        .context("Engine sent no document identity")?;
                    if let Some(expected) = identity
                        .lock()
                        .map_err(|_| anyhow::anyhow!("Document identity lock failed"))?
                        .as_ref()
                    {
                        expected.check(&actual)?;
                    }
                    reader.get_mut().set_read_timeout(None)?;
                    reader.get_mut().write_all(
                        b"{\"id\":0,\"method\":\"subscribe\",\"params\":{\"incremental\":true,\"browserHost\":true,\"embedPatches\":true}}\n",
                    )?;
                    let mut mirror = StateMirror::default();
                    for line in reader.lines() {
                        let value: Value = serde_json::from_str(&line?)?;
                        if value["event"] == "browser-request" {
                            let request_id = value["requestId"]
                                .as_str()
                                .context("Browser request has no id")?
                                .to_owned();
                            let host_token = value["hostToken"]
                                .as_str()
                                .context("Browser request has no host token")?
                                .to_owned();
                            let method = value["method"]
                                .as_str()
                                .context("Browser request has no method")?
                                .to_owned();
                            if !(crate::embeds::global_control(&method)
                                || matches!(
                                    method.as_str(),
                                    "pointer"
                                        | "key"
                                        | "scroll"
                                        | "ime"
                                        | "inspect"
                                        | "screenshot"
                                        | "fullscreen"
                                        | "restart"
                                        | "popup_inspect"
                                        | "popup_screenshot"
                                ))
                                || !value["params"].is_object()
                            {
                                bail!("Invalid browser host request");
                            }
                            if events
                                .send_blocking(Event::BrowserRequest {
                                    request_id,
                                    host_token,
                                    method,
                                    params: value["params"].clone(),
                                })
                                .is_err()
                            {
                                return Ok(());
                            }
                            continue;
                        }
                        let snapshot = mirror.receive(value)?.clone();
                        let elements_changed = mirror.elements_changed;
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
                        let state = prepare(
                            snapshot,
                            elements_changed,
                            &mut renderer,
                            &mut editing_renderer,
                        )?;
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
                        && let Err(error) = ensure_service_with_environment(
                            Some(&socket),
                            Some(&file),
                            &restart_environment,
                        )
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
            coalescing: None,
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
            coalescing: None,
        });
    }

    /// Latest-position geometry only. Freehand, eraser, lasso, autoshape and
    /// laser input must use send(), preserving every sampled point.
    pub fn send_pointer_move(&self, params: Value) {
        self.send_command(Command {
            method: "ui.pointer".into(),
            coalescing: (params["phase"] == "move").then_some(Coalescing::Pointer),
            params,
            context: None,
        });
    }

    /// Keep every free draw or raw contact sample in order, sharing a publication.
    pub fn send_sampled_pointer_move(&self, params: Value) {
        self.send_command(Command {
            method: "ui.pointer".into(),
            coalescing: (params["phase"] == "move").then_some(Coalescing::Samples),
            params,
            context: None,
        });
    }

    pub fn send_cursor_hint_move(&self, params: Value) {
        self.send_command(Command {
            method: "ui.cursor_hint".into(),
            params,
            context: None,
            coalescing: Some(Coalescing::CursorHint),
        });
    }

    /// Full absolute viewport updates can replace only adjacent viewport updates.
    /// Partial updates remain ordered commands so omitted properties survive.
    pub fn send_viewport(&self, params: Value, context: u64) {
        let complete = ["width", "height", "zoom", "scrollX", "scrollY"]
            .iter()
            .all(|key| params[key].as_f64().is_some_and(f64::is_finite));
        self.send_command(Command {
            method: "set_viewport".into(),
            params,
            context: Some(context),
            coalescing: complete.then_some(Coalescing::Viewport),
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
            coalescing,
        } = command;
        // A browser completion must reach the engine while its original RPC is waiting.
        if matches!(
            method.as_str(),
            "asset_search" | "asset_import" | "ui.browser_result"
        ) {
            let socket = self.socket.clone();
            let identity = self.identity.clone();
            let events = self.events.clone();
            let job_id = params.get("jobId").cloned().unwrap_or(Value::Null);
            let connections = self.lifetime.connections.clone();
            std::thread::spawn(move || {
                let result = (|| -> Result<Value> {
                    let stream = connect(&socket)?;
                    let _lease = connections.track(&stream)?;
                    stream.set_read_timeout(Some(Duration::from_secs(
                        if method == "asset_search" { 330 } else { 120 },
                    )))?;
                    let mut reader = BufReader::new(stream);
                    let ping = request_stream(&mut reader, "ping", json!({}))?;
                    crate::engine_identity::verify(&ping, &socket)?;
                    let actual = DocumentIdentity::from_ping(&ping)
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
                    Err(error) if method == "asset_search" => Event::Result {
                        method: "asset_search_failed".into(),
                        value: json!({"jobId":job_id,"error":format!("{error:#}")}),
                        context,
                    },
                    Err(error) => Event::CommandError {
                        method,
                        context,
                        code: error
                            .downcast_ref::<RequestRejected>()
                            .and_then(|error| error.code.clone()),
                        error: format!("{error:#}"),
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
            coalescing,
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

#[derive(Debug)]
struct RequestRejected {
    message: String,
    code: Option<String>,
}

impl std::fmt::Display for RequestRejected {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.message.fmt(formatter)
    }
}

impl std::error::Error for RequestRejected {}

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
        return Err(RequestRejected {
            message: error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Engine request failed")
                .to_owned(),
            code: error.get("code").and_then(Value::as_str).map(str::to_owned),
        }
        .into());
    }
    response
        .as_object_mut()
        .and_then(|response| response.remove("result"))
        .context("Engine response has no result")
}

fn prepare(
    snapshot: Snapshot,
    elements_changed: bool,
    renderer: &mut crate::render::Renderer,
    editing_renderer: &mut crate::render::Renderer,
) -> Result<PreparedState> {
    let zoom = snapshot.ui["zoom"].as_f64().unwrap_or(1.0);
    let layers = renderer.prepare(&snapshot.layers, zoom)?;
    let editing_layers = [
        "editingLayer",
        "editingTextLayer",
        "textFeedbackLayer",
        "linearFeedbackLayer",
    ]
    .into_iter()
    .filter_map(|key| snapshot.ui.get(key).filter(|value| !value.is_null()))
    .map(|value| {
        serde_json::from_value::<Layer>(value.clone()).context("Invalid native interaction layer")
    })
    .collect::<Result<Vec<_>>>()?;
    let mut prepared = editing_renderer.prepare(&editing_layers, zoom)?.into_iter();
    let editing_layer = if snapshot.ui["editingLayer"].is_object() {
        prepared.next()
    } else {
        None
    };
    let editing_text_layer = if snapshot.ui["editingTextLayer"].is_object() {
        prepared.next()
    } else {
        None
    };
    let text_feedback_layer = snapshot.ui["textFeedbackLayer"]
        .is_object()
        .then(|| prepared.next())
        .flatten();
    let linear_feedback_layer = prepared.next();
    Ok(PreparedState {
        snapshot,
        elements_changed,
        layers,
        editing_layer,
        editing_text_layer,
        text_feedback_layer,
        linear_feedback_layer,
    })
}

pub fn ensure_service(socket: Option<&Path>, file: Option<&Path>) -> Result<PathBuf> {
    ensure_service_with_environment(socket, file, &[])
}

fn ensure_service_with_environment(
    socket: Option<&Path>,
    file: Option<&Path>,
    environment: &[(&str, PathBuf)],
) -> Result<PathBuf> {
    let runtime = crate::runtime::locate()?;
    let root = runtime.root();
    let mut command = std::process::Command::new(runtime.bun());
    command
        .arg("--tsconfig-override")
        .arg(root.join("tsconfig.json"))
        .arg(root.join("agent/cli.ts"))
        .arg("serve")
        .arg("--json")
        .envs(environment.iter().map(|(key, value)| (key, value)));
    if let Some(socket) = socket {
        command.arg("--socket").arg(socket);
    }
    if let Some(file) = file {
        command.arg("--file").arg(file);
    }
    let output = command
        .stdin(std::process::Stdio::null())
        .output()
        .context("Could not start the runtime's document engine")?;
    if !output.status.success() {
        bail!(
            "Could not open the document: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    let state: Value =
        serde_json::from_slice(&output.stdout).context("Engine startup returned invalid JSON")?;
    let socket = state
        .get("socketPath")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .context("Engine startup did not return a socket path")?;
    crate::engine_identity::verify(&state, &socket)?;
    Ok(socket)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct DelayedAssetEngine {
        directory: PathBuf,
        socket: PathBuf,
        released: Arc<AtomicBool>,
        stopped: Arc<AtomicBool>,
        calls: mpsc::Receiver<(String, Value)>,
        sockets: Arc<Mutex<Vec<UnixStream>>>,
        workers: Arc<Mutex<Vec<std::thread::JoinHandle<()>>>>,
        acceptor: Option<std::thread::JoinHandle<()>>,
    }

    impl DelayedAssetEngine {
        fn start() -> Self {
            Self::with_identity(
                serde_json::from_str(crate::engine_identity::REQUIRED_JSON).unwrap(),
            )
        }

        fn with_identity(engine_identity: Value) -> Self {
            let execution_origin =
                serde_json::to_value(crate::runtime::locate().unwrap().origin()).unwrap();
            use std::os::unix::fs::DirBuilderExt;
            let directory = std::env::temp_dir().join(format!(
                "cutboard-asset-ipc-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::DirBuilder::new()
                .mode(0o700)
                .create(&directory)
                .unwrap();
            let socket = directory.join("engine.sock");
            let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            let released = Arc::new(AtomicBool::new(false));
            let stopped = Arc::new(AtomicBool::new(false));
            let sockets = Arc::new(Mutex::new(Vec::new()));
            let workers = Arc::new(Mutex::new(Vec::new()));
            let (calls, receiver) = mpsc::channel();
            let (stop, streams, threads, release) = (
                stopped.clone(),
                sockets.clone(),
                workers.clone(),
                released.clone(),
            );
            let acceptor = std::thread::spawn(move || {
                for stream in listener.incoming() {
                    if stop.load(Ordering::Acquire) {
                        break;
                    }
                    let stream = stream.unwrap();
                    streams.lock().unwrap().push(stream.try_clone().unwrap());
                    let calls = calls.clone();
                    let release = release.clone();
                    let engine_identity = engine_identity.clone();
                    let execution_origin = execution_origin.clone();
                    threads.lock().unwrap().push(std::thread::spawn(move || {
                        use std::io::Read;
                        let mut reader = BufReader::new(stream);
                        loop {
                            let mut line = String::new();
                            if reader.read_line(&mut line).ok().is_none_or(|size| size == 0) { break; }
                            let request: Value = serde_json::from_str(&line).unwrap();
                            let method = request["method"].as_str().unwrap();
                            let params = request["params"].clone();
                            let response = match method {
                                "ping" => json!({"enginePid":99,"filePath":"/tmp/asset-ipc.excalidraw","engineIdentity":engine_identity,"executionOrigin":execution_origin}),
                                "subscribe" => json!({"enginePid":99,"revision":0,"document":{"elements":[],"appState":{},"files":{}},"ui":{"zoom":1},"layers":[],"filePath":"/tmp/asset-ipc.excalidraw","dirty":false,"canUndo":false,"canRedo":false}),
                                "asset_import" => {
                                    calls.send(("import".into(), params.clone())).unwrap();
                                    reader.get_mut().set_read_timeout(Some(Duration::from_millis(20))).unwrap();
                                    while !release.load(Ordering::Acquire) {
                                        match reader.get_mut().read(&mut [0]) {
                                            Ok(0) => { let _ = calls.send(("closed".into(), params)); return; }
                                            Err(error) if matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                                            _ => return,
                                        }
                                    }
                                    reader.get_mut().set_read_timeout(None).unwrap();
                                    if params["reject"] == true {
                                        let response = json!({"id":request["id"],"error":{"code":"ASSET_FAILED","message":"Fixture import rejected"}});
                                        if writeln!(reader.get_mut(), "{response}").is_err() { return; }
                                        continue;
                                    }
                                    json!({"ids":["imported-image"],"tag":params["tag"]})
                                },
                                "embed_browser" => {
                                    calls.send((method.into(), params.clone())).unwrap();
                                    while !release.load(Ordering::Acquire) {
                                        std::thread::sleep(Duration::from_millis(5));
                                    }
                                    json!({"fullscreenId":params["id"]})
                                },
                                "ui.browser_result" => {
                                    calls.send((method.into(), params)).unwrap();
                                    release.store(true, Ordering::Release);
                                    json!({"completed":true})
                                },
                                "set_tool" => {
                                    calls.send((method.into(), params)).unwrap();
                                    json!({"handled":true})
                                },
                                _ => json!({"handled":true}),
                            };
                            if writeln!(reader.get_mut(), "{}", json!({"id":request["id"],"result":response})).is_err() { break; }
                        }
                    }));
                }
            });
            Self {
                directory,
                socket,
                released,
                stopped,
                calls: receiver,
                sockets,
                workers,
                acceptor: Some(acceptor),
            }
        }
    }

    impl Drop for DelayedAssetEngine {
        fn drop(&mut self) {
            self.stopped.store(true, Ordering::Release);
            self.released.store(true, Ordering::Release);
            for socket in self.sockets.lock().unwrap().iter() {
                let _ = socket.shutdown(std::net::Shutdown::Both);
            }
            let _ = UnixStream::connect(&self.socket);
            self.acceptor.take().unwrap().join().unwrap();
            for worker in self.workers.lock().unwrap().drain(..) {
                worker.join().unwrap();
            }
            std::fs::remove_dir_all(&self.directory).unwrap();
        }
    }

    #[test]
    fn incompatible_engine_cannot_receive_native_edits_or_independent_requests() {
        let engine = DelayedAssetEngine::with_identity(Value::Null);
        let (client, events) = Client::start(engine.socket.clone());
        client.send("set_tool", json!({"tool":"rectangle"}));
        client.send("asset_import", json!({"path":"not-dispatched.png"}));
        let (sender, observed) = mpsc::channel();
        let relay = std::thread::spawn(move || {
            while let Ok(event) = events.recv_blocking() {
                if sender.send(event).is_err() {
                    break;
                }
            }
        });
        let mut rejected = std::collections::HashSet::new();
        while rejected.len() < 2 {
            match observed.recv_timeout(Duration::from_secs(3)).unwrap() {
                Event::CommandError { method, error, .. } => {
                    assert!(error.contains("ENGINE_OUTDATED"), "{error}");
                    rejected.insert(method);
                }
                Event::State(_) => panic!("A stale engine must not be subscribed"),
                _ => {}
            }
        }
        assert!(rejected.contains("set_tool") && rejected.contains("asset_import"));
        assert!(engine.calls.try_recv().is_err());
        client.close();
        relay.join().unwrap();
    }

    #[test]
    fn native_browser_reply_unblocks_its_original_fullscreen_request() {
        let engine = DelayedAssetEngine::start();
        let (client, events) = Client::start(engine.socket.clone());
        let (sender, observed) = mpsc::channel();
        let relay = std::thread::spawn(move || {
            while let Ok(event) = events.recv_blocking() {
                if sender.send(event).is_err() {
                    break;
                }
            }
        });
        client.send("set_active_embed", json!({"id":"generated"}));
        client.send("select", json!({"ids":["generated"]}));
        client.send(
            "embed_browser",
            json!({"id":"generated","operation":"fullscreen","input":{"enabled":true}}),
        );
        assert_eq!(
            engine.calls.recv_timeout(Duration::from_secs(3)).unwrap(),
            (
                "embed_browser".into(),
                json!({"id":"generated","operation":"fullscreen","input":{"enabled":true}})
            )
        );
        let completion = json!({"requestId":"request","hostToken":"private-host-token","result":{"fullscreenId":"generated"}});
        client.send("ui.browser_result", completion.clone());
        assert_eq!(
            engine
                .calls
                .recv_timeout(Duration::from_secs(3))
                .expect("The browser completion must bypass the command awaiting its result"),
            ("ui.browser_result".into(), completion)
        );
        let mut completed = false;
        let mut fullscreen = false;
        while !completed || !fullscreen {
            let event = observed.recv_timeout(Duration::from_secs(3)).unwrap();
            match event {
                Event::Result { method, value, .. } if method == "ui.browser_result" => {
                    assert_eq!(value, json!({"completed":true}));
                    completed = true;
                }
                Event::Result { method, value, .. } if method == "embed_browser" => {
                    assert_eq!(value, json!({"fullscreenId":"generated"}));
                    fullscreen = true;
                }
                Event::CommandError { method, error, .. } => panic!("{method}: {error}"),
                _ => {}
            }
        }
        client.close();
        relay.join().unwrap();
        assert!(engine.calls.try_recv().is_err());
    }

    #[test]
    fn delayed_asset_import_keeps_native_input_responsive_and_closes_without_replay() {
        let engine = DelayedAssetEngine::start();
        let (client, events) = Client::start(engine.socket.clone());
        let (sender, observed) = mpsc::channel();
        let relay = std::thread::spawn(move || {
            while let Ok(event) = events.recv_blocking() {
                if sender.send(event).is_err() {
                    break;
                }
            }
        });
        let next = |method: &str| loop {
            let event = observed
                .recv_timeout(Duration::from_secs(3))
                .expect("Native command was blocked by asset import");
            if matches!(&event, Event::Result { method: actual, .. } | Event::CommandError { method: actual, .. } if actual == method)
            {
                break event;
            }
        };
        client.send_with_context("asset_import", json!({"tag":1}), 41);
        assert_eq!(
            engine.calls.recv_timeout(Duration::from_secs(3)).unwrap(),
            ("import".into(), json!({"tag":1}))
        );
        client.send("ui.pointer", json!({"phase":"down","x":20,"y":30}));
        client.send("get_state", json!({}));
        assert!(matches!(next("ui.pointer"), Event::Result { .. }));
        assert!(matches!(next("get_state"), Event::Result { .. }));
        engine.released.store(true, Ordering::Release);
        assert!(
            matches!(next("asset_import"), Event::Result { context: Some(41), value, .. } if value["ids"] == json!(["imported-image"]) && value["tag"] == 1)
        );
        client.send_with_context("asset_import", json!({"reject":true}), 42);
        assert_eq!(
            engine.calls.recv_timeout(Duration::from_secs(3)).unwrap().0,
            "import"
        );
        assert!(
            matches!(next("asset_import"), Event::CommandError { context: Some(42), error, .. } if error.contains("Fixture import rejected"))
        );
        engine.released.store(false, Ordering::Release);
        client.send_with_context("asset_import", json!({"tag":2}), 43);
        assert_eq!(
            engine.calls.recv_timeout(Duration::from_secs(3)).unwrap(),
            ("import".into(), json!({"tag":2}))
        );
        client.close();
        assert_eq!(
            engine.calls.recv_timeout(Duration::from_secs(3)).unwrap(),
            ("closed".into(), json!({"tag":2}))
        );
        relay.join().unwrap();
        assert!(engine.calls.try_recv().is_err());
    }

    #[test]
    fn sampled_moves_keep_every_value_and_stop_at_size_modifiers_and_commands() {
        let (sender, receiver) = mpsc::channel();
        let movement = |x, shift| Command {
            method: "ui.pointer".into(),
            params: json!({"phase":"move","x":x,"y":20,"pressure":x as f64/100.,"timeStamp":x,"shift":shift}),
            context: None,
            coalescing: Some(Coalescing::Samples),
        };
        for x in 1..=70 {
            sender.send(movement(x, false)).unwrap();
        }
        sender.send(movement(71, true)).unwrap();
        sender.send(movement(72, true)).unwrap();
        sender
            .send(Command {
                method: "save".into(),
                params: json!({}),
                context: Some(11),
                coalescing: None,
            })
            .unwrap();
        sender.send(movement(73, true)).unwrap();
        sender
            .send(Command {
                method: "ui.pointer".into(),
                params: json!({"phase":"up","x":73,"y":20}),
                context: None,
                coalescing: None,
            })
            .unwrap();
        drop(sender);
        let mut pending = None;
        let mut commands = Vec::new();
        while let Some(command) = next_command(&receiver, &mut pending) {
            commands.push(command);
        }
        assert_eq!(
            commands
                .iter()
                .map(|c| c.method.as_str())
                .collect::<Vec<_>>(),
            [
                "ui.pointer_moves",
                "ui.pointer_moves",
                "ui.pointer_moves",
                "save",
                "ui.pointer",
                "ui.pointer"
            ]
        );
        assert_eq!(
            commands[..3]
                .iter()
                .map(|c| c.params["moves"].as_array().unwrap().len())
                .collect::<Vec<_>>(),
            [64, 6, 2]
        );
        let samples: Vec<_> = commands[..3]
            .iter()
            .flat_map(|c| c.params["moves"].as_array().unwrap())
            .collect();
        for (index, sample) in samples.into_iter().enumerate() {
            let x = index + 1;
            assert_eq!(
                *sample,
                json!({"x":x,"y":20,"pressure":x as f64/100.,"timeStamp":x,"shift":x>70})
            );
        }
        assert_eq!(commands[3].context, Some(11));
        assert_eq!(commands[4].params["x"], 73);
        assert_eq!(commands[5].params["phase"], "up");
    }

    #[test]
    fn pointer_coalescing_retains_barriers_modifiers_and_lossless_samples() {
        let (sender, receiver) = mpsc::channel();
        let movement = |x, shift, coalesce_pointer: bool| Command {
            method: "ui.pointer".into(),
            params: json!({"phase":"move","x":x,"shift":shift}),
            context: None,
            coalescing: coalesce_pointer.then_some(Coalescing::Pointer),
        };
        sender.send(movement(1, false, true)).unwrap();
        sender.send(movement(2, false, true)).unwrap();
        sender
            .send(Command {
                method: "save".into(),
                params: json!({}),
                context: Some(11),
                coalescing: None,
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

    #[test]
    fn pointer_coalescing_keeps_contact_device_coordinate_and_button_boundaries() {
        let (sender, receiver) = mpsc::channel();
        let streams = [
            json!({"pointerId":1,"pointerType":"pen","coordinateSpace":"viewport","button":0}),
            json!({"pointerId":2,"pointerType":"pen","coordinateSpace":"viewport","button":0}),
            json!({"pointerId":2,"pointerType":"mouse","coordinateSpace":"viewport","button":0}),
            json!({"pointerId":2,"pointerType":"mouse","coordinateSpace":"scene","button":0}),
            json!({"pointerId":2,"pointerType":"mouse","coordinateSpace":"scene","button":1}),
        ];
        for stream in &streams {
            for (x, pressure) in [(10, 0.25), (20, 0.75)] {
                let mut params = stream.clone();
                params.as_object_mut().unwrap().extend(
                    json!({"phase":"move","x":x,"y":30,"pressure":pressure})
                        .as_object()
                        .unwrap()
                        .clone(),
                );
                sender
                    .send(Command {
                        method: "ui.pointer".into(),
                        params,
                        context: None,
                        coalescing: Some(Coalescing::Pointer),
                    })
                    .unwrap();
            }
        }
        drop(sender);
        let mut pending = None;
        for stream in &streams {
            let command = next_command(&receiver, &mut pending).unwrap();
            assert_eq!(command.method, "ui.pointer");
            assert_eq!(command.params["x"], 20);
            assert_eq!(command.params["pressure"], 0.75);
            for (key, expected) in stream.as_object().unwrap() {
                assert_eq!(&command.params[key], expected);
            }
        }
        assert!(next_command(&receiver, &mut pending).is_none());
    }

    #[test]
    fn raw_contact_batches_preserve_alternating_samples_and_command_barriers() {
        let (sender, receiver) = mpsc::channel();
        let samples = [
            json!({"pointerId":1,"pointerType":"touch","coordinateSpace":"viewport","x":100,"y":150,"button":0,"shift":false,"timeStamp":10}),
            json!({"pointerId":2,"pointerType":"touch","coordinateSpace":"viewport","x":300,"y":150,"button":0,"shift":true,"timeStamp":11}),
            json!({"pointerId":3,"pointerType":"pen","coordinateSpace":"viewport","x":200,"y":200,"button":0,"pressure":0.25,"timeStamp":12}),
            json!({"pointerId":1,"pointerType":"touch","coordinateSpace":"viewport","x":150,"y":200,"button":0,"ctrl":true,"timeStamp":13}),
        ];
        for index in 0..66 {
            let mut params = samples[index % samples.len()].clone();
            params["phase"] = json!("move");
            sender
                .send(Command {
                    method: "ui.pointer".into(),
                    params,
                    context: None,
                    coalescing: Some(Coalescing::Samples),
                })
                .unwrap();
        }
        for (method, params) in [
            (
                "ui.pointer",
                json!({"phase":"up","pointerId":2,"pointerType":"touch","x":300,"y":150}),
            ),
            ("set_tool", json!({"tool":"selection"})),
            (
                "ui.pointer",
                json!({"phase":"cancel","pointerId":3,"pointerType":"pen","x":200,"y":200}),
            ),
        ] {
            sender
                .send(Command {
                    method: method.into(),
                    params,
                    context: None,
                    coalescing: None,
                })
                .unwrap();
        }
        let mut last = samples[0].clone();
        last["phase"] = json!("move");
        sender
            .send(Command {
                method: "ui.pointer".into(),
                params: last.clone(),
                context: None,
                coalescing: Some(Coalescing::Samples),
            })
            .unwrap();
        drop(sender);
        let mut pending = None;
        for (offset, count) in [(0, 64), (64, 2)] {
            let command = next_command(&receiver, &mut pending).unwrap();
            assert_eq!(command.method, "ui.pointer_moves");
            let actual = command.params["moves"].as_array().unwrap();
            assert_eq!(actual.len(), count);
            for (index, sample) in actual.iter().enumerate() {
                assert_eq!(sample, &samples[(offset + index) % samples.len()]);
            }
        }
        assert_eq!(
            next_command(&receiver, &mut pending).unwrap().params["phase"],
            "up"
        );
        assert_eq!(
            next_command(&receiver, &mut pending).unwrap().method,
            "set_tool"
        );
        assert_eq!(
            next_command(&receiver, &mut pending).unwrap().params["phase"],
            "cancel"
        );
        assert_eq!(next_command(&receiver, &mut pending).unwrap().params, last);
        assert!(next_command(&receiver, &mut pending).is_none());
    }

    #[test]
    fn only_full_absolute_viewports_replace_each_other_and_keep_latest_ack_context() {
        let (sender, commands) = mpsc::channel();
        let (events, _) = async_channel::unbounded();
        let client = Client {
            sender: sender.clone(),
            socket: PathBuf::new(),
            identity: Arc::new(Mutex::new(None)),
            events: events.clone(),
            lifetime: Arc::new(ClientLifetime {
                connections: Arc::new(Connections::default()),
                events,
                wake: sender,
            }),
        };
        let viewport =
            |zoom| json!({"width":800,"height":600,"zoom":zoom,"scrollX":10,"scrollY":20});
        client.send_viewport(json!({"zoom":0.5}), 1);
        client.send_viewport(viewport(1), 2);
        client.send_viewport(viewport(2), 3);
        client.send_pointer_move(json!({"phase":"move","x":10,"y":20}));
        client.send_viewport(viewport(3), 4);
        client.send("save", json!({}));
        client.send_viewport(viewport(4), 5);
        let mut pending = None;
        let mut result = Vec::new();
        for _ in 0..6 {
            let command = next_command(&commands, &mut pending).unwrap();
            result.push((
                command.method,
                command.params["zoom"].clone(),
                command.context,
            ));
        }
        assert_eq!(
            result,
            vec![
                ("set_viewport".into(), json!(0.5), Some(1)),
                ("set_viewport".into(), json!(2), Some(3)),
                ("ui.pointer".into(), Value::Null, None),
                ("set_viewport".into(), json!(3), Some(4)),
                ("save".into(), Value::Null, None),
                ("set_viewport".into(), json!(4), Some(5)),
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
            "ui":{"zoom":1,"selectionOutlines":[{"id":"a"},{"id":"b","coords":[0,0,100,80,50,40]},{"id":"c"}]},"layers":[layer("a"),layer("b"),layer("c")],"filePath":"/tmp/drawing.excalidraw",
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
            "ui":{"zoom":2},"selectionOutlines":{"upsert":[{"id":"b","coords":[25,0,125,80,75,40]}],"removed":["a"],"order":["c","b"]},"layers":{"upsert":[{"id":"b","version":"v2","x":25,"y":0,"width":100,"height":80,"svg":"<svg>changed</svg>"}],"removed":["a"],"order":["c","b"]},
            "filePath":"/tmp/drawing.excalidraw","dirty":true,"persistenceError":"Disk full","canUndo":false,"canRedo":true
        }})
    }

    #[test]
    fn element_inventory_changes_exclude_ui_and_other_document_metadata() {
        let mut mirror = StateMirror::default();
        mirror.receive(initial()).unwrap();
        assert!(mirror.elements_changed);
        let mut ui = patch();
        ui["patch"]["document"]["elements"] = json!({"upsert":[],"removed":[]});
        ui["patch"]["layers"] = json!({"upsert":[],"removed":[]});
        mirror.receive(ui).unwrap();
        assert!(!mirror.elements_changed);
        let mut elements = patch();
        elements["patch"]["baseRevision"] = json!(5);
        elements["patch"]["revision"] = json!(6);
        mirror.receive(elements).unwrap();
        assert!(mirror.elements_changed);
    }

    #[test]
    fn incremental_merge_preserves_order_extensions_files_and_shared_svg() {
        let mut mirror = StateMirror::default();
        let unchanged = mirror.receive(initial()).unwrap().layers[2].svg.clone();
        let state = mirror.receive(patch()).unwrap();
        assert_eq!(state.revision, 5);
        assert_eq!(
            state.ui["selectionOutlines"],
            json!([{"id":"c"},{"id":"b","coords":[25,0,125,80,75,40]}])
        );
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
    fn ui_updates_preserve_drawings_and_later_edits_do_not_change_delivered_snapshots() {
        let mut mirror = StateMirror::default();
        let before = mirror.receive(initial()).unwrap().clone();
        assert!(Arc::ptr_eq(
            &before.ui,
            &mirror.snapshot.as_ref().unwrap().ui
        ));
        let mut ui = patch();
        ui["patch"]["document"] = json!({
            "elements":{"upsert":[],"removed":[]},"files":{"upsert":{},"removed":[]}
        });
        ui["patch"]["layers"] = json!({"upsert":[],"removed":[]});
        let moved = mirror.receive(ui).unwrap().clone();
        assert_eq!(moved.document, before.document);
        assert!(Arc::ptr_eq(&moved.document, &before.document));
        assert_eq!(moved.ui["zoom"], 2);
        assert_eq!(before.ui["zoom"], 1);
        assert_eq!(
            before.ui["selectionOutlines"],
            initial()["result"]["ui"]["selectionOutlines"]
        );
        assert_eq!(
            moved.ui["selectionOutlines"],
            json!([{"id":"c"},{"id":"b","coords":[25,0,125,80,75,40]}])
        );
        assert_eq!(moved.layers.len(), before.layers.len());
        let mut edit = patch();
        edit["patch"]["baseRevision"] = json!(5);
        edit["patch"]["revision"] = json!(6);
        let changed = mirror.receive(edit).unwrap();
        assert_eq!(
            changed.document["elements"],
            json!([{"id":"c"},{"id":"b","x":25}])
        );
        assert_eq!(
            moved.document["elements"],
            json!([{"id":"a"},{"id":"b"},{"id":"c"}])
        );
        assert_eq!(moved.document["files"], json!({"old":{"id":"old"}}));
        assert_eq!(moved.document["oldExtension"], true);
        assert!(!Arc::ptr_eq(&changed.document, &moved.document));
    }

    #[test]
    fn embed_layout_patches_retain_content_and_reject_missing_new_content() {
        let content =
            json!({"status":"ready","content":{"type":"document","html":"x".repeat(512*1024)}});
        let mut first = initial();
        first["result"]["ui"]["embeds"] = json!([
            {"id":"old","x":0,"resolution":content},
            {"id":"page","x":10,"resolution":content}
        ]);
        let mut mirror = StateMirror::default();
        let before = mirror.receive(first.clone()).unwrap().clone();
        let mut change = patch();
        change["patch"]["embeds"] = json!({"upsert":[
            {"id":"page","x":30},
            {"id":"new","x":50,"resolution":{"content":{"html":"new page"}}}
        ],"removed":["old"],"order":["new","page"]});
        let state = mirror.receive(change.clone()).unwrap().clone();
        assert_eq!(
            state.ui["embeds"],
            json!([
                {"id":"new","x":50,"resolution":{"content":{"html":"new page"}}},
                {"id":"page","x":30,"resolution":content}
            ])
        );
        assert_eq!(before.ui["embeds"], first["result"]["ui"]["embeds"]);
        change["patch"]["baseRevision"] = json!(5);
        change["patch"]["revision"] = json!(6);
        change["patch"]["embeds"] = json!({"upsert":[{"id":"page","x":30,"resolution":{"content":{"html":"updated"}}}],"removed":[]});
        assert_eq!(
            mirror.receive(change).unwrap().ui["embeds"][1]["resolution"]["content"]["html"],
            "updated"
        );
        assert_eq!(state.ui["embeds"][1]["resolution"], content);
        for missing in [
            json!({"id":"unknown","x":1}),
            json!({"id":"unknown","x":1,"resolution":null}),
        ] {
            let mut mirror = StateMirror::default();
            mirror.receive(first.clone()).unwrap();
            let mut invalid = patch();
            invalid["patch"]["embeds"] = json!({"upsert":[missing],"removed":[]});
            assert!(mirror.receive(invalid).is_err());
        }
        // Older engines keep full embeds in ui without the negotiated patch.
        let mut legacy = patch();
        legacy["patch"]["ui"]["embeds"] = json!([{"id":"legacy","resolution":content}]);
        let mut mirror = StateMirror::default();
        mirror.receive(first).unwrap();
        assert_eq!(
            mirror.receive(legacy).unwrap().ui["embeds"][0]["id"],
            "legacy"
        );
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
                    pid: 1,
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

    #[test]
    #[ignore = "Manual full-UI update benchmark; requires CUTBOARD_NATIVE_BENCHMARK_FIXTURE"]
    fn benchmark_unchanged_drawing_updates() {
        use std::{hint::black_box, time::Instant};
        let fixture = std::fs::read_to_string(
            std::env::var_os("CUTBOARD_NATIVE_BENCHMARK_FIXTURE")
                .expect("Missing benchmark fixture"),
        )
        .unwrap();
        let cases: Vec<Value> = serde_json::from_str(&fixture).unwrap();
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let mut mirror = StateMirror::default();
            mirror.receive(json!({"state":case["snapshot"]})).unwrap();
            let mut renderer = crate::render::Renderer::new();
            let mut editing_renderer = crate::render::Renderer::new();
            let state = mirror.snapshot.as_ref().unwrap();
            let baseline = state.document.clone();
            let engine_pid = state.engine_pid;
            let initial_revision = state.revision;
            let ui = state.ui.clone();
            let _ = prepare(state.clone(), false, &mut renderer, &mut editing_renderer).unwrap();
            let mut merge_ms = Vec::new();
            let mut copy_ms = Vec::new();
            let mut prepare_ms = Vec::new();
            for index in 0..80 {
                let revision = initial_revision + index;
                let update = json!({"patch":{
                    "enginePid":engine_pid,"baseRevision":revision,"revision":revision+1,
                    "document":{"elements":{"upsert":[],"removed":[]},"files":{"upsert":{},"removed":[]}},
                    "ui":ui,"layers":{"upsert":[],"removed":[]},"dirty":false,
                    "canUndo":true,"canRedo":false
                }});
                let start = Instant::now();
                let state = mirror.receive(update).unwrap();
                let merged = Instant::now();
                let snapshot = state.clone();
                let copied = Instant::now();
                let prepared =
                    prepare(snapshot, false, &mut renderer, &mut editing_renderer).unwrap();
                let finished = Instant::now();
                if index >= 20 {
                    merge_ms.push((merged - start).as_secs_f64() * 1000.);
                    copy_ms.push((copied - merged).as_secs_f64() * 1000.);
                    prepare_ms.push((finished - copied).as_secs_f64() * 1000.);
                }
                black_box(prepared);
            }
            assert_eq!(mirror.snapshot.as_ref().unwrap().document, baseline);
            let statistics = |mut values: Vec<f64>| {
                values.sort_by(f64::total_cmp);
                json!({"medianMs":values[values.len()/2],"p95Ms":values[values.len()*95/100]})
            };
            println!(
                "NATIVE_UPDATE_BENCH {}",
                json!({"case":name,"samples":60,"uiFormat":"full",
                "merge":statistics(merge_ms),"copy":statistics(copy_ms),"prepare":statistics(prepare_ms)})
            );
        }
    }
}
