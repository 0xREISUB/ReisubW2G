<div align="center">

# ReisubW2G

**Same movie, same second.**

Paste a movie page link. The server finds the video, prepares it in the best quality and plays it for
everyone in the room at the same moment. Pause and everyone pauses; play and everyone plays.

**English** · [Türkçe](README.tr.md)

</div>

![A room with three people watching: the video plays with English subtitles and the chat is open on the right](docs/screenshots/room.jpg)

## What it does

You give it a page, not a file. A headless Chrome opens the page, starts the player and catches the
real stream (HLS `.m3u8` or MP4) from the network traffic. The server then preloads the highest
resolution into a **400 MB buffer per room** and relays it to everyone, so a slow source host or a
link tied to one session doesn't stall the whole room.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/quality.jpg" alt="The quality wheel open over the player, with Auto, 1080p and downscaled 720p, 480p, 360p rows" /></td>
    <td width="50%"><img src="docs/screenshots/subtitle-style.jpg" alt="The subtitle appearance panel with a live preview, color swatches, font, outline and background options" /></td>
  </tr>
  <tr>
    <td><b>Your own quality.</b> Spin the wheel to browse, click a row to apply it. Single-resolution sources get 720p down to 144p, downscaled on the server with ffmpeg on demand.</td>
    <td><b>Subtitles your way.</b> Two subtitle tracks at once, plus color, outline or shadow, background box, font, weight and height, with a live preview. Saved per device.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/capture.jpg" alt="The Add video dialog: a live view of the server's browser and the list of found video candidates" /></td>
    <td><img src="docs/screenshots/people.jpg" alt="The People tab listing each member with their quality, buffer, sync offset and ping" /></td>
  </tr>
  <tr>
    <td><b>Finds the video for you.</b> Watch the server's browser live, click through ads or play buttons yourself, and pick from the scored candidates.</td>
    <td><b>Everyone in view.</b> See who is buffering, their quality, sync offset and ping. Playback waits until everyone has a few seconds ready.</td>
  </tr>
</table>

<p align="center"><img src="docs/screenshots/mobile.jpg" width="300" alt="The room on a phone: player with subtitles on top, chat below" /></p>

## Features

- **Source capture.** Playwright opens the page, tries play buttons inside nested iframes with real
  (isTrusted) clicks and closes pop-ups. It collects `.m3u8`, `.mp4/.webm` and `.vtt/.srt/.ass`
  requests along with their headers (Referer, Cookie, User-Agent), which the proxy reuses.
- **Hidden sources.** Playlists built in memory (`blob:`/`data:`), extensionless m3u8s recognized by
  their body, and segments disguised as PNG/JPEG (the fake header is stripped).
- **Scored candidates.** Master playlists, long runtimes and high resolutions win; short clips (ads)
  and files under 5 MB drop out. The host can always pick by hand, or open a player iframe directly.
- **Server buffer.** The highest variant and the default audio track are fetched ahead of the room's
  position. When the buffer is full, old pieces are dropped as you watch. Other qualities are fetched
  on request and shared through the same cache.
- **Real sync.** Play, pause and seek apply to everyone. Play waits until everyone has buffered
  (8 s by default); if someone stalls, the room waits for them. Small drifts are corrected with
  playback rate, large ones with a seek.
- **Live streams.** Nobody waits for anyone: each viewer follows the stream as closely as their
  connection allows, and pausing or rewinding only affects them. If a connection can't keep up, quality
  drops step by step (down to a server-made 144p); if someone still falls far behind, they jump to the
  latest moment. The server records the stream from the moment it opens, so **Go live** and rewinding
  work for everyone; how far back depends on the buffer size.
- **Audio and subtitles.** Dubbed audio tracks and subtitles (segmented WebVTT in HLS, external
  SRT/VTT/ASS) are listed. The host's choice is the room default; anyone can switch to their own.
  Subtitles can also be shifted, resized or uploaded from your computer.
- **OpenSubtitles.** Search from the Audio & subtitles menu with your own free API key. The key stays
  in your browser and requests go straight to OpenSubtitles, so downloads count against your own
  quota. A subtitle you add is shared with the whole room. For direct MP4 files, exact hash matches
  come first.
- **Ambient light.** The video's colors softly glow around the player; strength is adjustable.
- **Two languages.** English and Turkish, picked from your browser language or switched in Settings.
- **Notifications.** Everything the server does (browser, captured requests, preloading, buffer
  health, errors, members) shows up as toasts and in the Activity log, with an optional desktop
  notification and a detailed stats panel.

## Run it

```bash
npm install
npm start            # http://localhost:3000
```

Needs Node 20+ and Google Chrome (otherwise Playwright Chromium or `CHROME_PATH`).
`ffmpeg` is optional; it is used to create lower qualities for single-resolution sources.

| Variable | Default | Description |
|---|---|---|
| `PORT` | 3000 | HTTP/WebSocket port |
| `ACCESS_KEY` | – | Password for the whole site. Invite links carry it, so guests get in with one click. **Set it on a public server.** |
| `CACHE_MB` | 400 | Server buffer per room |
| `CHROME_PATH` | – | A specific Chrome/Chromium binary |
| `CAPTURE_MODE` | `auto` | `auto`: a real Chrome window on an Xvfb virtual display when available, else headless · `xvfb` · `headless` · `headful` |
| `HEADFUL` | – | `1` shows the capture browser on your screen |
| `TRANSCODE_JOBS` | 2 | Concurrent ffmpeg downscale jobs |

## Sites that ask for verification

The server's browser is automated, so Cloudflare Turnstile and similar checks keep it out, and they
are never bypassed. For those sites, use the browser extension in `extension/` (Chrome, Edge, Brave,
Firefox 128+ and Zen, from the same folder):

1. In the room: **Add video → Send it from your own browser → Download the extension**.
2. Chrome: `chrome://extensions` → Developer mode → Load unpacked → the unzipped folder.
   Firefox/Zen: `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `manifest.json`
   (removed when the browser closes; a permanent install needs the add-on signed on addons.mozilla.org).
3. **Copy extension link** and paste it into the extension popup (once per room).
4. Open the page in your own Chrome, pass the check yourself, start the video, then press
   **Send to room** in the extension.

The extension sends the media links it saw (with their headers) to the room; the video is still
served to everyone through the server. Your Cloudflare cookies are never sent.

## Architecture

```
src/server.js     Express + WebSocket, proxy endpoints
src/room.js       Room state, sync, wait-for-everyone, notifications
src/capture.js    Playwright source capture, remote view, extension candidates
src/source.js     HLS/MP4 proxy, cache, preloading, subtitles
src/ladder.js     Lower qualities for single-resolution sources (ffmpeg)
src/cache.js      Byte-limited cache that evicts by playback position
src/playlist.js   m3u8 parsing and rewriting
src/subtitles.js  VTT/SRT/ASS conversion, language detection
src/auth.js       ACCESS_KEY, invite links, extension header
extension/        Browser extension (MV3, Chrome and Firefox)
public/           Web client (hls.js, custom controls, subtitle renderer, i18n)
```

## Development

```bash
npm run testmedia      # multi-quality HLS with 2 audio + 2 subtitle tracks, single-quality HLS, MP4
npm run testsite       # fake movie sites on http://localhost:8090 (Referer required)
node scripts/smoke-test.js http://localhost:8090/watch/hls   # end-to-end test
```

The screenshots above come from a generated demo (a sunset drawn by ffmpeg, with English and
Turkish subtitles) and a scripted three-person room:

```bash
npm run demomedia      # testmedia/demo, served at http://localhost:8090/watch/demo
npm run screenshots    # docs/screenshots/*.jpg (LANG=tr for the Turkish UI, in docs/screenshots/tr/)
```

## Limits

- DRM-protected content (Widevine etc.) is not supported and won't be. No DASH (`.mpd`) yet.
- Signed links can expire; load the link again if they do.
- CAPTCHAs and Cloudflare Turnstile are never solved or bypassed; use the extension for those sites.
- Without `ACCESS_KEY` there is no authentication. Always set it on a server.
- Only use it for content you have the right to watch.
