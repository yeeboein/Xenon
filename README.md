<img src="assets/xenon.svg" width="96" alt="Xen, the Xenon mascot">

# Xenon

A desktop GUI for the `claude` command line on Arch Linux, written in Rust with
Tauri. Xenon runs the CLI and draws everything it does in a graphical app.

## Install

You need the `claude` command installed and on your `PATH`.

```bash
git clone https://github.com/yeeboein/Xenon.git
```

```bash
cd Xenon/packaging && makepkg -si
```

Then start **Xenon** from your app launcher, or run `xenon`.

To run from a checkout instead (needs Rust and `webkit2gtk-4.1`):

```bash
cargo run --release
```

The first build takes a few minutes. If the window stays blank (some NVIDIA
drivers) or memory use is high (virtual machines without a graphics card), start
it with `WEBKIT_DISABLE_DMABUF_RENDERER=1`.

## What it does

- Chat with streaming replies, thinking, tool activity and diffs
- **View Claude**: watch it work, with code typed out as it is written, commands
  and their output, and screenshots; replay it afterwards
- Sign in from the app, and ask it how to do things in Xenon
- Open a folder or file, clone a GitHub repo or start from scratch; local or cloud;
  switch branch, model and effort under the message box
- **Send now** hands a queued message to a task that is still running
- Plugin store, and plugins you ask it to make for you
- Skills: make one with Claude, paste the code, get them from GitHub or a folder
- Search inside every saved chat
- Cloud sessions in the sidebar, move a chat to the cloud, and a Master prompt button
- Code editor, side-by-side diffs, accept or reject changes, tests with problems, git history
- Tags, groups, voice input, read aloud, maths and diagrams, backups
- Sandbox, private folders, project rules, a record of every command, risk warnings
- Themes, fonts, text size, see-through window, mascot outfits, a desktop pet, weekly recap
- Shows pictures in replies; pick from the current models or type any model name
- Your own session groups, and an update button when a new version is out
- Permission prompts, questions and plan approval as buttons
- Permission modes, model and effort pickers, slash commands, stop
- Several sessions at once, history with search, rename and trash
- Image and file attachments, by picker, paste or drag and drop
- Changes, Files and Terminal panels, and git worktrees
- Plugins and marketplaces, local and remote MCP servers, skills, instructions
- Computer use: screenshots, mouse and keyboard
- Cloud sessions (start or teleport) in the built-in terminal
- Session groups (by date, project, status or your own) and side-by-side columns
- Usage page: plan limits, context window, estimated cost and token history
- Optional live command line view while a task runs
- Command palette (`Ctrl+K`) with search inside past chats and saved prompts
- Queue follow-ups while a task runs; edit and retry any message as a new branch
- Undo the file changes of a task (git folders), comment on diff lines, commit, push and open pull requests
- `@` file picker, pinned sessions, Markdown export, two models side by side
- Live preview of `localhost` pages with screenshot to chat
- Allow or deny from notifications, usage warnings, held scheduled tasks
- Computer use: allowed-apps list, pause on mouse movement, replay
- Waybar module, screen region to prompt, ask from fuzzel or rofi
- Accent colors that also recolor the mascot, icons and computer-use border
- Scheduled tasks, tray icon, notifications, `Ctrl+Alt+Space` quick entry
- Dark and light themes, or follow the KDE colours
- Quote-reply, archive and multi-select, and a warning before sending secrets
- CI status, several terminals, a list of running servers, replay export to video
- Tasks that run on file changes or `git pull`, chain together and keep their results
- `xenon .`, Dolphin's "Open in Xenon", KRunner, a panel widget and a pop-up question box

## Downloads

Every push to `main` builds an Arch package and an AppImage, published as the
[latest release](https://github.com/yeeboein/Xenon/releases/tag/latest). **Update Xenon**
uses that package when it matches the newest code, and builds from source when not.

## Computer use

Turn it on in **Settings**, then start a new session. While the computer is being
used, a blue border surrounds each screen with a **Stop** button
(`Ctrl+Alt+Esc` also works). On Wayland the launcher runs Xenon through XWayland
so the border can be placed; without XWayland you get a notification instead.

| Desktop | Packages |
| --- | --- |
| X11 | `xdotool maim` |
| Wayland (Hyprland, Sway) | `grim wtype ydotool` |
| Wayland (KDE, GNOME) | `spectacle` or `gnome-screenshot`, plus `ydotool` |

`ydotool` also needs its `ydotoold` service running. Install `imagemagick` to
downscale large screenshots. Whoever controls your mouse and keyboard can do
anything you can, so leave this off unless you are watching.

## Linux extras

Open a folder with `xenon .`, or right-click it in Dolphin. In KRunner, type
`claude` and your question while Xenon is running. Add the **Xenon** widget to a
Plasma panel to see when Claude is working.

Global hotkeys do not reach apps on most Wayland compositors, so bind these
commands yourself:

```bash
xenon --quick
```

```bash
xenon --region
```

```bash
xenon-ask
```

For Waybar:

```json
"custom/xenon": { "exec": "xenon-waybar", "return-type": "json", "interval": 2, "on-click": "xenon" }
```

## Not included

Chat history from the claude.ai website is not part of Xenon. Cloud chats can be
read in Xenon, but you reply to them in the terminal panel. There is no Flatpak:
inside its sandbox Xenon could not run the `claude` command properly.

## Development

```bash
cargo test
```

The backend is in `src/`, the interface in `ui/`.
