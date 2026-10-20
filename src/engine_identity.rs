use anyhow::{Result, bail};
use serde::Deserialize;
use serde_json::Value;
use std::{path::Path, sync::OnceLock};

pub const REQUIRED_JSON: &str = env!("CUTBOARD_ENGINE_IDENTITY");

#[derive(Debug, Deserialize, PartialEq, Eq)]
struct Identity {
    protocol: u32,
    fingerprint: String,
}

pub fn verify(ping: &Value, socket: &Path) -> Result<()> {
    static REQUIRED: OnceLock<Identity> = OnceLock::new();
    let required = REQUIRED.get_or_init(|| {
        serde_json::from_str(REQUIRED_JSON)
            .expect("The native build must contain its engine identity")
    });
    let actual = serde_json::from_value::<Identity>(ping["engineIdentity"].clone()).ok();
    if actual.as_ref() != Some(required) {
        bail!(
            "ENGINE_OUTDATED: The native app and drawing engine at {} use different builds (PID {}, file {}). Finish and save edits in the existing window or agent session before stopping that engine. Rebuild the app with bun run build, then reopen the drawing. Existing sessions have not been changed.",
            socket.display(),
            ping["enginePid"],
            ping["filePath"]
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn native_requires_its_compiled_engine_before_attaching() {
        let identity: Value = serde_json::from_str(REQUIRED_JSON).unwrap();
        let mut ping =
            json!({"enginePid":42,"filePath":"/tmp/drawing.excalidraw","engineIdentity":identity});
        let socket = Path::new("/tmp/engine.sock");
        verify(&ping, socket).unwrap();
        for incompatible in [
            Value::Null,
            json!({"protocol":0,"fingerprint":"old"}),
            json!({"protocol":ping["engineIdentity"]["protocol"],"fingerprint":"different"}),
        ] {
            ping["engineIdentity"] = incompatible;
            let error = verify(&ping, socket).unwrap_err().to_string();
            assert!(
                error.contains("ENGINE_OUTDATED")
                    && error.contains("PID 42")
                    && error.contains("/tmp/engine.sock")
            );
        }
    }
}
