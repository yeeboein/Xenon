<img src="assets/xenon.svg" width="96" alt="Xen, the Xenon mascot">

# Xenon

A desktop GUI for the `claude` command line on Arch Linux. Xenon runs the CLI
and draws everything it does in a graphical app.

## Install

You need the `claude` command installed and on your `PATH`.

```bash
git clone https://github.com/yeeboein/Xenon.git
```

```bash
cd Xenon/packaging && makepkg -si
```

Then start **Xenon** from your app launcher, or run `xenon`.

To run from a checkout instead:

```bash
npm install && npm start
```

## What it does

- Chat with streaming replies, thinking, tool activity and diffs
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
- Scheduled tasks, tray icon, notifications, `Ctrl+Alt+Space` quick entry
- Dark and light themes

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

## Not included

Chat history from the web app, live previews of generated pages, and voice
input are not part of Xenon. Cloud sessions appear in the terminal panel rather
than the chat view.

## Development

```bash
npm test
```
