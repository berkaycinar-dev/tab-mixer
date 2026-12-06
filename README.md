<p align="center">
  <img src="public/icon/128.png" width="96" alt="Tab Mixer icon" />
</p>

<h1 align="center">Tab Mixer</h1>

<p align="center">
  <b>English</b> | <a href="README.tr.md">Türkçe</a>
</p>

<p align="center">
  A per-tab volume mixer for Chrome, Brave and Firefox.<br />
  Each tab's volume can be lowered separately, boosted up to 600%, muted, or the tab can be closed.
</p>

<p align="center">
  <img src="docs/screenshots/popup-light.png" width="360" alt="Popup in light theme" />
  &nbsp;
  <img src="docs/screenshots/popup-dark.png" width="360" alt="Popup in dark theme" />
</p>

> The extension interface is in Turkish.

## Features

- **List of audible tabs:** tabs that are playing sound or have played sound in this session, with the ones currently playing at the top. Clicking a row switches to that tab.
- **Per-tab volume (0% to 600%):** with the slider or the mouse wheel (±5%). Clicking the percentage resets it to 100%. Values above 100% are shown in orange.
- **🔇 Mute** and **✕ close tab** directly from the popup.
- **⏸ Play / pause:** Shown on tabs with a video or audio element. Pauses all playing media in the tab (iframes included); pressing again resumes only the media Tab Mixer paused. Pausing or playing on the page itself is reflected on the button.
- **📌 Remember site:** the volume of a pinned site is stored permanently. New tabs and reloads on that site start at the same level.
- **Toolbar badge:** when the level is not 100%, the percentage appears on the icon (orange: boosted, purple: lowered).
- **Keyboard shortcuts:** the active tab's volume can be changed without opening the popup.
- **Pagination:** with more than 4 tabs the list is split into pages. If a tab on another page is playing sound, a dot appears on that page number.
- Light and dark theme (follows the system setting).

<p align="center">
  <img src="docs/screenshots/pagination-light.png" width="360" alt="Paginated tab list" />
</p>

> The tabs in the screenshots are sample data.

### Keyboard shortcuts

Applied to the active tab.

| Shortcut | Action |
|---|---|
| `Alt+Shift+↑` / `Alt+Shift+↓` | Volume up / down by 10% |
| `Alt+Shift+0` | Reset to 100% |
| `Alt+Shift+M` | Mute / unmute |
| *(unassigned)* | Pause / resume media |

To change them: Chrome `chrome://extensions/shortcuts`, Brave `brave://extensions/shortcuts`, Firefox `about:addons` → ⚙ → *Manage Extension Shortcuts*. If another extension already uses the same shortcut, the browser may not assign it; it can then be assigned by hand on that page. Chrome allows at most 4 suggested shortcuts per extension, so the pause / resume shortcut comes unassigned; assign it on the same page.

## Installation

The extension is not in the stores yet; it is built and loaded from source.

```bash
git clone https://github.com/berkaycinar-dev/tab-mixer.git
cd tab-mixer
npm install
npm run build          # .output/chrome-brave-mv3 → Chrome, Brave (and other Chromium browsers)
npm run build:firefox  # .output/firefox-mv3      → Firefox
```

- **Chrome / Brave:** `chrome://extensions` (Brave: `brave://extensions`) → enable *Developer mode* → *Load unpacked* → select the `.output/chrome-brave-mv3` folder.
- **Firefox:** `about:debugging#/runtime/this-firefox` → *Load Temporary Add-on* → `.output/firefox-mv3/manifest.json`. Firefox keeps an unsigned extension only until the browser is closed.

> After a rebuild, the extension has to be **reloaded** (↻) from the browser's extensions page. Otherwise the popup runs the new version while the background stays on the old one.

## How it works

Browsers do not offer a per-tab volume API, so Tab Mixer adjusts the sound from inside the page:

- **Web Audio:** the page's `AudioContext` outputs are routed through a single master `GainNode` per context.
- **`<audio>` / `<video>`:** the `volume` property is wrapped. The site keeps seeing its own value; the actual volume is `site level × tab level`.
- **Above 100%:** eligible media elements are routed into Web Audio and boosted.
- **Play / pause:** the engine reports the playback state of media elements in each frame to the background and controls them with `pause()` / `play()` on command.

The engine runs in the page context (`MAIN` world). It talks to the background through an isolated bridge content script and also covers iframes.

### Permissions and privacy

| Permission | Why |
|---|---|
| `tabs` | Tab list, title/icon, muting, switching to and closing tabs |
| `scripting` + `<all_urls>` | Injecting the audio engine into pages (including tabs already open at install time) |
| `storage` | Tab levels (for the session) and 📌 site entries (permanent) |

Tab Mixer collects no data and sends no requests to outside services. Entries are kept only in the browser's local extension storage.

### Known limitations

- Boosting above 100% only works for media that can be routed into Web Audio: same-origin sources, `blob:`/MSE (e.g. YouTube) or CORS-enabled sources. DRM-protected and cross-origin media without CORS is capped at 100%.
- On restricted pages such as the extension store, `chrome://` and `about:`, the volume cannot be changed; muting still works.
- Play / pause only works on `<audio>` / `<video>` elements. The button is hidden on pages that only use Web Audio (e.g. some games), on restricted pages and for muted elements (e.g. background videos). Elements that start on their own inside Shadow DOM may not be caught.
- A level saved with 📌 applies to other already open tabs of the same site only after they are reloaded.

## Development

```bash
npm run dev            # Opens Chrome with the extension loaded, reloads on changes
npm run dev:firefox    # Firefox
npm run compile        # TypeScript check
npm run zip            # Store / distribution zips (.output/*.zip)
npm run zip:firefox
```

[WXT](https://wxt.dev) + [Preact](https://preactjs.com) + TypeScript, Manifest V3.

```
src/
├── entrypoints/
│   ├── background.ts             # State, messages, shortcuts, badge
│   ├── popup/                    # Popup UI (Preact)
│   ├── volume-main.content.ts    # Audio engine in the page context
│   └── volume-bridge.content.ts  # Background ↔ engine bridge
└── lib/
    ├── engine.ts                 # Web Audio / media element gain engine
    ├── messages.ts               # Message types
    └── state.ts                  # Tab and site storage
scripts/gen-icons.mjs             # Generates public/icon/*.png (no dependencies)
docs/screenshots/                 # README images
```
