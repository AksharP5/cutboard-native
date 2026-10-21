use std::{fs::File, io::Write, os::fd::FromRawFd};

pub(super) struct Signal(File);

impl Signal {
    pub fn from_args(args: &[String]) -> anyhow::Result<Option<Self>> {
        let Some(position) = args.iter().position(|arg| arg == "--ready-fd") else {
            return Ok(None);
        };
        anyhow::ensure!(
            args.get(position + 1).is_some_and(|fd| fd == "3"),
            "Invalid native readiness descriptor"
        );
        // The launcher owns this inherited descriptor. Do not pass it to helpers.
        anyhow::ensure!(
            unsafe { libc::fcntl(3, libc::F_SETFD, libc::FD_CLOEXEC) } != -1,
            "Native readiness pipe is unavailable"
        );
        Ok(Some(Self(unsafe { File::from_raw_fd(3) })))
    }

    pub fn ready(mut self) {
        if let Err(error) = self.0.write_all(b"ready\n") {
            eprintln!("Cannot acknowledge native window readiness: {error}");
        }
    }
}
