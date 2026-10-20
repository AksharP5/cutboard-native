use anyhow::{Result, bail};
use serde::Deserialize;
use serde_json::Value;
use std::{path::Path, sync::OnceLock};

pub const REQUIRED_JSON: &str = env!("CUTBOARD_ENGINE_IDENTITY");

#[derive(Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct Identity {
    protocol: u32,
    fingerprint: String,
}

pub(crate) fn required() -> &'static Identity {
    static REQUIRED: OnceLock<Identity> = OnceLock::new();
    REQUIRED.get_or_init(|| {
        serde_json::from_str(REQUIRED_JSON)
            .expect("The native build must contain its engine identity")
    })
}

pub fn verify(ping: &Value, socket: &Path) -> Result<()> {
    let required = required();
    let actual = serde_json::from_value::<Identity>(ping["engineIdentity"].clone()).ok();
    let origin =
        serde_json::from_value::<crate::runtime::ExecutionOrigin>(ping["executionOrigin"].clone())
            .ok();
    if actual.as_ref() != Some(required)
        || origin.as_ref() != Some(crate::runtime::locate()?.origin())
    {
        bail!(
            "ENGINE_OUTDATED: The native app and drawing engine at {} use different runtime builds or locations (PID {}, file {}). Finish and save edits in the existing window or agent session before stopping that engine. Reopen the drawing with the matching app after finishing that session. Existing sessions have not been changed.",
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
        let mut ping = json!({"enginePid":42,"filePath":"/tmp/drawing.excalidraw","engineIdentity":identity,"executionOrigin":crate::runtime::locate().unwrap().origin()});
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

    #[test]
    fn native_requires_the_exact_canonical_execution_origin_even_for_identical_builds() {
        let origin = serde_json::to_value(crate::runtime::locate().unwrap().origin()).unwrap();
        let mut ping = json!({"enginePid":42,"filePath":"/tmp/drawing.excalidraw","engineIdentity":serde_json::from_str::<Value>(REQUIRED_JSON).unwrap(),"executionOrigin":origin});
        verify(&ping, Path::new("/tmp/engine.sock")).unwrap();
        for origin in [
            Value::Null,
            json!({"kind":"checkout","root":"/another/checkout"}),
            json!({"kind":"checkout","root":format!("{}/.",origin["root"].as_str().unwrap())}),
            json!({"kind":"release","root":origin["root"],"releaseId":"a".repeat(64)}),
        ] {
            ping["executionOrigin"] = origin;
            assert!(
                verify(&ping, Path::new("/tmp/engine.sock"))
                    .unwrap_err()
                    .to_string()
                    .contains("ENGINE_OUTDATED")
            );
        }
    }
}
