# Changelog

## 2.6.17
- Security tidy-up: channel names you add are limited to real Twitch names (letters, digits, _), and three status messages are now escaped before display

## 2.6.16
- Window limit: never more than 2 Tab Slots windows (players, the lurk window, ones you picked). At the limit nothing new opens; it waits and retries every minute (live streaks first, then VODs, then lurking)
- Closing a stream you picked no longer cancels the rest of the auto-watch queue

## 2.6.15
- No more leftover windows: clicking or scrolling in a Tab Slots window no longer makes it 'yours' (only picking it in the popup or unmuting the tab yourself does)
- Every window Tab Slots opens is tracked; any it's no longer using is closed within a minute
- A lurk streamer whose streak was just saved goes back into the lurk window instead of keeping a window of its own

## 2.6.14
- One player at a time: Go's VOD window and the auto-watch window no longer run together (one always covered the other, so neither counted). Live streaks go first; VODs wait, then carry on

## 2.6.13
- Lurk tabs are never closed for a streak: auto-watch moves the playing lurk tab into its own window, and once it's done the tab stays open and keeps lurking while the next stream opens in a new window

## 2.6.12
- Go re-reads Twitch first when its at-risk list is over 10 minutes old, and drops a stream Twitch no longer lists
- Streak-expiry warnings: a notification and a red ⏰ time when an at-risk streak is close to running out (Settings → Notifications)
- ⚙ per streamer (Streamers tab): quality, tab sound, or never auto-watch
- Pause while you're live on Twitch: auto-watch, lurk and notifications wait until your stream ends

## 2.6.11
- Settings → Playback → Mute tabs: All Tab Slots windows (default), Lurk tabs only, or Don't mute any; applies to open tabs straight away

## 2.6.10
- Every window Tab Slots loads (Go, auto-watch, lurk) starts tab-muted again; picking one in the popup unmutes it

## 2.6.9
- Your tab is preserved: once you click, type or scroll in a Tab Slots player (or open it from the popup), it's yours; the next stream opens in a new window instead of replacing it
- Auto-watch only ever reuses its own tab, never another tab in that window

## 2.6.8
- Auto-watch skips (or stops) a followed channel whose streak Twitch already shows as counted, based on a full Followed Channels read from the last 20 minutes

## 2.6.7
- No more muting your own streams: when a Tab Slots player has to start muted, Twitch's saved mute/volume is put straight back
- Only lurk tabs are muted, and as a tab (Chrome's tab mute); Go and auto-watch windows play with sound

## 2.6.6
- Icon size setting shows a live preview of the icons next to the pulldown

## 2.6.5
- Settings → Display → Icon size: Small (default), Medium, Large, Extra large; set per computer

## 2.6.4
- Much bigger ★ 👁 buttons and ▶ 🔥 marks (the buttons hadn't actually grown in 2.6.3)

## 2.6.3
- Bigger, clearer ★ ▶ 👁 🔥 marks; active star/lurk buttons are highlighted
- Twitch connection folded into a collapsible section in Settings (opens by itself only when you're not connected)

## 2.6.2
- Streaks before lurking: a lurk streamer still showing Watch Streak is watched in the auto-watch window first, then moves to the lurk window
- Lurk window opens small (640×400) and never takes the front from a streak being saved

## 2.6.1
- Built-in Twitch app: leave Client ID blank and just click Connect

## 2.6.0
- Release: tabs, notifications, quiet hours, toolbar count, expiry warning, quality, diagnostics
- Safe storage: slots stored locally, lists protected from wipes, lists backup + history
- Streamers: All followed channels with sorting, ★/👁 toggles; permanent not-followed log

## 2.5.13
- Sort now applies to All followed channels too (followed date, A–Z, live first, last stream)

## 2.5.12
- Streamers tab reordered: All followed channels first (open), then your lists, then add-by-name and backup

## 2.5.11
- All followed channels shows Twitch's own total, which account it's for, and when the Find box is filtering it

## 2.5.10
- 💾 Lists backup in the Streamers tab: save/load a lists file (merge or replace) and roll back through the last 30 list changes

## 2.5.9
- 📋 All followed channels in the Streamers tab, with ★ and 👁 toggles to rebuild your lists

## 2.5.8
- Fix: slots are now stored locally and included in backups/snapshots; synced in small pieces so they can't hit Chrome's sync size limit
- Lists sync by when they were changed, so an out-of-date computer can't wipe them; snapshots show their contents and can restore slots-only or lists-only
- Channel fields take just the name (twitch.tv/ is filled in; pasted links are trimmed); slots accept a bare channel name

## 2.5.7
- Popup tabs: Streaks | Streamers | Slots | Settings
- Desktop notifications (can be switched off), quiet hours, streak count on the toolbar icon
- Twitch sign-in expiry warning, player quality option, 📋 Copy diagnostics

## 2.5.6
- Version folders: pin a computer to an archived version (versions\\tab-slots-X.Y.Z); 📌 shows in the header

## 2.5.5
- Update banner now shows what changed (this list)

## 2.5.4
- Streamer lists moved out of Settings into a new 👥 Streamers section
- Reset hidden / Show again bring everyone back right away

## 2.5.3
- Permanent log of streamers you visited but don't follow, with ⬇ CSV export

## 2.5.2
- Skip and Stop also handle live streams
- Go picks up live Watch Streaks on the first press

## 2.5.1
- Version shown in the header; NEW badge and banner after an update

## 2.5.0
- Version numbers: MAJOR.MINOR.REVISION
- Auto-backup keeps private snapshots (no downloads)
- ⇪ Push update and auto-reload from shared files
- Main computer, synced visits and claim history
