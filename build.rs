use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let output = Command::new("bun")
        .args(["engine/runtime-identity.ts", "--cargo"])
        .output()
        .expect("Bun is required to identify the native app's document engine");
    assert!(
        output.status.success(),
        "Could not identify the document engine: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let metadata = String::from_utf8(output.stdout).expect("Engine build metadata must be UTF8");
    assert!(metadata.lines().all(|line| line.starts_with("cargo:")));
    print!("{metadata}");
}
