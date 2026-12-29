#!/usr/bin/env python3
"""Compare browser_audio with what a page plays. Linux, with PulseAudio and its command line tools."""

import array
import base64
import io
import math
import subprocess
import wave

from agents import Steps, with_page


def page():
    data = io.BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(array.array("h", (round(1600 * math.sin(i * math.tau / 40)) for i in range(16000))).tobytes())
    return """<!doctype html><button>Play</button>
<audio loop src="data:audio/wav;base64,%s"></audio>
<script>
const button = document.querySelector("button"), audio = document.querySelector("audio")
button.onclick = async () => {
  if (audio.paused) { await audio.play(); button.textContent = "Stop" }
  else { audio.pause(); button.textContent = "Play" }
}
</script>""" % base64.b64encode(data.getvalue()).decode()


def play(desktop, start):
    # No system audio devices. Both the page and the recorder use this private server.
    socket = desktop.folder / "pulse-test"
    desktop.env.update(PULSE_SERVER=f"unix:{socket}", PULSE_SINK="silent", PIPEWIRE_REMOTE="none", GST_AUDIO_SINK="pulsesink")
    server = desktop.start("pulseaudio", "-n", "--daemonize=no", "--exit-idle-time=-1",
                           "-L", "module-null-sink sink_name=silent", "-L", f"module-native-protocol-unix socket={socket}")
    desktop.wait_for(lambda: socket.exists() or server.poll() is not None, "PulseAudio")
    sinks = desktop.run("pactl", "list", "short", "sinks", check=True).stdout.splitlines()
    assert len(sinks) == 1 and "silent" in sinks[0] and "module-null-sink" in sinks[0], sinks

    def check(_session, agent):
        def verify(playing, muted):
            def matches():
                state = agent.ask("browser_audio")
                return state["playing"] == ([agent.page] if playing else []) and state["muted"] == muted

            desktop.wait_for(matches, f"playing={playing}, muted={muted}", seconds=8)
            path = desktop.folder / "monitor.raw"
            command = ["parec", "--device=silent.monitor", "--raw", "--format=s16le", "--channels=1", "--rate=16000", "--latency-msec=20"]
            with path.open("wb") as output, subprocess.Popen(command, env=desktop.env, stdout=output) as recorder:
                try:
                    desktop.wait_for(lambda: path.stat().st_size >= 16000, "half a second of samples", seconds=8)
                finally:
                    recorder.terminate()
            # Discard the first quarter second while the audio pipeline catches up.
            samples = array.array("h", path.read_bytes()[8000:16000])
            level = math.sqrt(sum(x * x for x in samples) / len(samples))
            print(f"playing={playing}, muted={muted}, RMS={level:.1f}")
            if playing and not muted:
                assert level > 500, level
            else:
                assert level < 1, level

        agent.ask("set_active_embed", id=agent.page)
        agent.click("Play")
        verify(True, False)
        agent.ask("browser_audio", muted=True)
        verify(True, True)
        agent.ask("browser_audio", muted=False)
        verify(True, False)
        agent.click("Stop")
        verify(False, False)

    with_page(check, html=page())(desktop, start)


if __name__ == "__main__":
    steps = Steps(__doc__)
    steps.run("sound and mute", play)
    steps.end()
