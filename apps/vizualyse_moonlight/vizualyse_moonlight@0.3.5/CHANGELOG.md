# Changelog

## 0.3.5

- Corrects and synchronizes release metadata after the 0.3.2-0.3.4 changes.
- Sets the app package, staged tree and RHMI application metadata to 0.3.5.
- Continues to require native Moonlight tool 0.3.4, which contains the Node.js 8 compatibility fix.
- No additional user-facing functionality changes in this release.

## 0.3.4

- Fixes Tailscale SOCKS5 relay startup for the BMW's older Node.js runtime by avoiding `Promise.prototype.finally()`.
- Retains the Tailscale TCP/UDP fallback and passenger-display playback opt-in.
- Requires native Moonlight tool 0.3.4.

## 0.3.3

- Adds the opt-in setting for passenger-only displays to continue playback while the vehicle is moving.
- Parked-only playback remains the default; enabling playback while moving requires explicit disclaimer acceptance.
- Disabling the option while moving stops the active stream.
- Requires native Moonlight tool 0.3.3.

## 0.3.2

- Adds Tailscale fallback when a direct connection to the Sunshine host fails.
- Uses the configured local SOCKS5 proxy for TCP and UDP GameStream traffic; no WireGuard fallback is included.
- Requires native Moonlight tool 0.3.2.

## 0.3.1

- The touch screen stays while driving (platform app/touch_mode 1.1.0):
  Touch screen stays on while moving; a stream still stops when the car
  moves. Needs Moonlight 0.3.1.

## 0.3.0

- The touch screen first: opening the app opens Moonlight's touch screen by
  itself (while parked): the phone page's QR code, the stream with Stop,
  Quit game and Resume last, Picture on, on / off, and an Info tab. Its List
  button (top right), BACK or the car starting to move bring this list
  back; the list's new first row, Touch screen, opens it again (platform
  app/touch_mode). A stream on the centre console hides it until it ends.
- The page's texts are plain ASCII (they had dashes and a dot the HMI may
  not have); "only while parked" says the speed in mph.
- Needs vizualyse-moonlight 0.3.0.

## 0.2.1

- No change to the page: its shared files (the QR code, the car's speed) now
  come from the platform's modules, byte for byte as before.

## 0.2.0

- Picture on: a drop-down for where the picture goes (centre console,
  cluster, HUD); a stream moves there.
- Only while parked: the app reads the car's speed (Vehicle2) every second
  and sends it to the tool, which stops a stream above 3 km/h. The app keeps
  the tool's socket while it runs, not only while its page shows.
- The info line says whether the GPU decodes.
- Requires vizualyse-moonlight 0.2.0.

## 0.1.0

- The page: status and info (host, game, fps, controllers), the phone link
  as a QR code and as text, Moonlight on / off, Stop (the game keeps running
  on the PC), Quit game (closes it on the PC) and Resume last (the last host
  and game again).
- Requires vizualyse-moonlight 0.1.0.
