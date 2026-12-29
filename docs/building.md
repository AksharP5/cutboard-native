# Building Cutboard

Cutboard is written in Blood and draws its own pixels. SDL 3.4 supplies windows, input, the clipboard and dialogs. The packages include SDL and [AccessKit](https://github.com/AccessKit/accesskit-c), which connects the controls to the operating system’s accessibility service. Neither library needs a separate installation.

Everything a release is made of is pinned in [`packaging/release.env`](../packaging/release.env): the version, the application id, and each SDL and AccessKit download with its SHA-256. The scripts refuse a file with another hash.

## For development

Install [Blood](https://github.com/anomalyco/blood) 0.0.22 and SDL 3.4 with its headers (`sdl3` on Arch, `brew install sdl3` on macOS), then:

```sh
export PATH="$HOME/.blood/bin:$PATH"
blood test app/platform
blood build cutboard.main -o build/cutboard
```

For dictionary-based word selection, Cutboard uses the system ICU library on demand. The word selection test in `app/cutboard` needs it. On Linux this is `libicuuc.so` (versions 64 through 84), supplied by the distro’s ICU runtime package. The app still runs without it.

For screen reader support in a development build, put the matching AccessKit C library next to the executable. The file is `libaccesskit.so` on Linux, `libaccesskit.dylib` on macOS and `accesskit.dll` on Windows. A build without the library still runs.

`platform.demo.main` is a small drawing pad that uses every window, input and clipboard feature and prints each event it gets. Build it the same way. `--for MS` makes it quit by itself and `--shot FILE` first saves what the window shows as a PAM image. With an SDL driver that has no screen it runs anywhere:

```sh
blood build platform.demo.main -o build/demo
SDL_VIDEODRIVER=offscreen build/demo --for 1000 --shot build/demo.pam
```

On macOS use `SDL_VIDEODRIVER=dummy`: the offscreen driver needs EGL, which macOS does not have.

## Releases

| System | Script | Runs on | Result in `dist/` |
| --- | --- | --- | --- |
| Linux x86-64, arm64 | `scripts/build/linux.sh [x86_64\|aarch64]` | Linux | `cutboard-VERSION-linux-ARCH.tar.gz` |
| Windows x86-64 | `scripts/build/windows.sh`, then `link.ps1` | Linux or macOS, then Windows | `cutboard-VERSION-windows-x86_64.zip` |
| macOS arm64 | `scripts/build/macos.sh` | An Apple silicon Mac | `cutboard-VERSION-macos-arm64.dmg` |

The scripts build `cutboard.main`. Set `ENTRY=platform.demo.main` to build the platform demo. Downloads are kept in `build/cache`, and `build` can be deleted whenever you like.

Blood builds for the instruction sets of the last ten years: x86-64-v3 (AVX2, Intel Haswell and AMD Excavator onwards), Armv8.2 with dot products (Raspberry Pi 5, Graviton 2) and the Apple M1. On an older processor the program stops at the first instruction it does not have. `BLOOD_CPU` lowers the level.

Fonts and other files read at run time are listed in `ASSETS` in `release.env`. They go to `assets/` beside the program, and on macOS to `Contents/Resources/assets`. Packaging stops if any listed file is missing or empty. The `licenses/` folder holds the project's licence, SDL's, Blood's and every `app/*/LICENSES.txt`.

### Linux

Needs Blood, clang, unzip and podman or docker.

```sh
scripts/build/linux.sh x86_64
scripts/build/linux.sh aarch64
```

Blood and clang compile on your machine. The pinned Debian 12 container builds SDL and AccessKit, using AccessKit’s Cargo.lock for both CPU architectures. The script checks that the executable and the shared library run with glibc 2.36. SDL gets one change, `packaging/linux/sdl-file-drop.patch`: without it, files dragged from GTK programs such as GNOME Files never arrive. SDL loads Wayland, X11, EGL and D-Bus libraries when it starts and uses those it finds.

The archive runs in place with `./cutboard`. `./install.sh` adds the menu entry, the icon, the `.excalidraw` and `.excalidrawlib` file types and a `cutboard` command under `~/.local`, or under the folder you name. `~/.local/lib/cutboard/uninstall.sh` takes them away again and leaves drawings alone.

`scripts/build/check-linux.sh` tests the installed archive, including the AT-SPI interface on a private X display and session bus. On Ubuntu the desktop test needs `at-spi2-core dbus-daemon libglib2.0-bin python3-pyatspi xvfb xauth xdotool`.

### Windows

Blood on Windows is still experimental, so only linking happens there and the work has two halves. On Linux or macOS, with Blood, clang, `llvm-rc`, `zip` and `unzip`:

```sh
scripts/build/windows.sh
```

This leaves `build/windows-x64/kit.zip`. Copy it to a Windows 10 or 11 machine that has Visual Studio 2022, or its Build Tools, with **Desktop development with C++**. Without them, in PowerShell:

```powershell
curl.exe -LO https://aka.ms/vs/17/release/vs_BuildTools.exe
Start-Process -Wait .\vs_BuildTools.exe '--quiet --wait --norestart --add Microsoft.VisualStudio.Component.VC.Tools.x86.x64 --add Microsoft.VisualStudio.Component.Windows11SDK.22621'
```

Then:

```powershell
Expand-Archive kit.zip kit
powershell -ExecutionPolicy Bypass -File kit\link.ps1
```

The release is `kit\cutboard-VERSION-windows-x86_64.zip`. It holds the same program twice: `cutboard.exe` never opens a console, and `cutboard.com` is the one a terminal finds when you type `cutboard`, so it can print there. The C runtime is linked in, so no redistributable is needed.

The folder runs in place. `install.cmd` installs it for the current user without administrator rights: Start menu, file types, `cutboard` in new terminals, and an entry in Settings > Apps that removes it. The program is not signed, so SmartScreen warns the first time: **More info**, **Run anyway**.

If another app already opens drawings or libraries, the installer keeps that choice. Use **Open with** in Explorer to choose Cutboard.

To update, close Cutboard, extract the whole archive and run `install.cmd` again. If you already extracted it into the installation folder, the installer registers that copy in place.

### macOS

Needs macOS 15 or newer on Apple silicon, Blood and the Xcode Command Line Tools (`xcode-select --install`). If the build stops because the Xcode licence is not accepted, either accept it or put `DEVELOPER_DIR=/Library/Developer/CommandLineTools` in front of the command.

```sh
scripts/build/macos.sh
```

The disk image holds `Cutboard.app` with SDL inside and a link to Applications. Opening it once from Applications registers the file types. The app is signed ad hoc and not notarised: a copy you built yourself opens, but one downloaded in a browser is stopped until you allow it in System Settings > Privacy & Security, or run `xattr -dr com.apple.quarantine /Applications/Cutboard.app`.

For a `cutboard` command, put this in a file of that name on your `PATH` and make it executable:

```sh
#!/bin/sh
exec /Applications/Cutboard.app/Contents/MacOS/cutboard "$@"
```

## Checking a release

After building a Linux archive for the current machine, run the same check as CI. CI builds and tests the packages on both x86-64 and ARM64 runners.

```sh
scripts/build/check-linux.sh
```

The check installs the archive in a temporary home, draws a labelled rectangle through the installed command, reopens the drawing to export a PNG, checks text selection and caret movement through AT-SPI and checks that uninstalling leaves the drawing intact. To test the window on a private Wayland desktop, use `python3 scripts/e2e/draw.py PROGRAM --only 'draw everything'`.

### On a real desktop

`scripts/e2e/systems.py` uses the program on a real Windows or macOS desktop the way a person does, with nothing but Python: it moves the mouse, types, answers the system's file dialogs, copies to and from other programs, and keeps screenshots.

```sh
python scripts/e2e/systems.py PROGRAM --shots shots [--only NAME]
```

| Step | What it does |
| --- | --- |
| `draws` | Every tool, text outside ASCII, saving with the system's dialog, undo and redo, closing, opening again |
| `accessibility` | Select Rectangle through Windows UI Automation or macOS Accessibility, draw with it and check the resulting shape |
| `clipboard` | Text and a picture from another program, and back |
| `word_selection` | Select the last word of a Chinese phrase by keyboard and read it through both the clipboard and the system accessibility API |
| `keeps_work` | The question about unsaved work, and what comes back after the program is killed |
| `agents` | An MCP client and the command line change the drawing in the open window |
| `web_page` | A page in the drawing: a click activates it, and it gets the keyboard. An agent looks at it, shows it on the whole window, silences it and loads it again |
| `looks` | A long stroke of the pen, dark mode, the sidebar, and a picture saved from the export dialog |
| `file_manager` | Drawings and a library opened as the Explorer and the Finder do, with the program closed and open. On macOS also the menu bar and Cmd+Q. The program has to be installed |

It takes over the mouse, the keyboard and the clipboard, so run it only on a computer that nobody is using. CI runs it on its Windows and macOS runners after each build and keeps the screenshots for a week. For a step that failed, it also keeps the events that reached the program and the drawings.
