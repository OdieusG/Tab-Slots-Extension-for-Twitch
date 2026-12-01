<p align="center"><img src="docs/icon128.png" width="96" alt=""></p>

# Tab Slots

**Never lose a Twitch watch streak.** A Chrome / Edge extension that saves your Twitch watch streaks, claims channel-point bonuses, lurks on the streamers you choose, and opens pages in set tabs at set times of day.

![Tab Slots](docs/screenshots/screenshot-1.png)

## What it does

- **Saves streaks:** one click on **Go** plays the missed streams Twitch lists under "Save your Streak", one at a time, until each is saved.
- **Live streaks:** spots followed channels that are live with a "Watch Streak" that hasn't counted yet, and watches them until it does.
- **Warns you** before an at-risk streak runs out.
- **Auto-claims** the channel-points bonus.
- **Lurk list:** keeps chosen streamers open (muted) while they're live.
- **Per-streamer options:** quality, tab sound, or "never auto-watch".
- **Polite with windows:** never more than 2 of its own windows; never replaces a tab you're using; pauses while you're streaming.
- **Scheduled tabs:** open chosen pages in specific tabs at set times.
- **Private:** no servers, no tracking. See the [privacy policy](PRIVACY.md).

## Install

**From a store:** (links once published)

**From this repository:**
1. Download the latest release zip from [Releases](../../releases) and unzip it, or clone this repo.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder.
4. In the popup: ⚙ Settings → 🔑 Twitch connection → **Connect Twitch account** → **Authorize**.

## Folders

| Folder | What's in it |
|---|---|
| `extension/` | The extension itself (load this folder) |
| `docs/` | The project web page and privacy policy (GitHub Pages) |
| `store/` | Store listing text and permission justifications |

## Changes

See [CHANGELOG.md](CHANGELOG.md).

---
Not affiliated with or endorsed by Twitch.
