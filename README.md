# SyncDeck (v1.0)

Use a dial on one Stream Deck to page through a profile on another Stream Deck.

## How it works

The Stream Deck SDK **does not allow plugins to navigate pages inside your existing user-created profiles**. Only profiles distributed by a plugin can be switched programmatically.

SyncDeck ships a setup tool (`setup.exe` on Windows) that reads your existing SD profiles, generates matching "slot" profiles for your specific devices, and installs everything automatically.

## Quick start

1. Download and run `setup.exe` — it detects your connected decks and installs matched slot profiles.
2. In Stream Deck software, find a slot profile (e.g. `MyProfile_Plus`) and customize it like any other profile.
3. Drag the **Sync Dial** action onto a dial on your controller deck.
4. In the dial's settings: pick the follower deck, pick the slot you customized, set the page count to match.

Dial rotate = next/prev page on the follower. Dial press = jump back to page 1.

## Supported devices

| Device | Type # | Has dials? |
|---|---|---|
| Stream Deck (any generation) | 0 | — |
| Stream Deck Mini | 1 | — |
| Stream Deck XL | 2 | — |
| Stream Deck Mobile | 3 | — |
| Corsair G-Keys | 4 | — |
| Stream Deck Pedal | 5 | — |
| Corsair Voyager | 6 | — |
| Stream Deck + | 7 | ✅ |
| Stream Deck Neo | 9 | — |
| Stream Deck Studio | 10 | ✅ |
| Galleon 100 SD | 12 | ✅ |
| Stream Deck + XL | 13 | ✅ |

> **Unknown device?** If setup.exe warns about an unrecognized model string, please [open an issue](https://github.com/XileHorizon/SyncDeck/issues) with the model string shown. It'll be added in the next release.

## Build / install (developers)

```bash
npm install
npm run build
npm run link      # symlinks into Stream Deck's Plugins dir + restarts SD
npm run watch     # auto-rebuild + restart while iterating
npm run package   # produce dist/com.kevinmccomas.streamdeck-sync.streamDeckPlugin
```

To rebuild setup.exe (requires Go):

```bash
cd setup-tool
go build -o ../setup.exe .
```

## Debugging

If the plugin doesn't load or settings say "controller not detected":

1. Open the plugin log:
   - **Windows:** `%appdata%\Elgato\StreamDeck\logs\Plugins\com.kevinmccomas.streamdeck-sync.0.log`
   - **macOS:** `~/Library/Logs/ElgatoStreamDeck/Plugins/com.kevinmccomas.streamdeck-sync.0.log`
2. Look for `[sync] plugin booting`. If absent, the plugin didn't launch (manifest/Node issue).
3. Look for `[sync] devices on connect: [...]` — confirms what devices the plugin sees.

The PI also has an "Available profile slots" expander showing every connected device and the manifest's slot list — useful for sanity-checking.

## Known limitations

- The SDK limits programmatic switching to plugin-owned profiles only. You must use a SyncDeck slot as the target, not your own existing profiles.
- Plugin-owned profiles must match the device they're installed on. setup.exe handles this automatically.

## Layout

```
src/plugin.ts                                        # entry, registers, logs boot + devices
src/actions/cycle.ts                                 # CycleAction (rotate/down/touch + switchToProfile)
setup-tool/main.go                                   # Windows setup tool (Go)
com.kevinmccomas.streamdeck-sync.sdPlugin/
├── manifest.json                                    # action + plugin-owned profile slots
├── ui/cycle.html                                    # Property Inspector (slot picker + status)
├── imgs/                                            # plugin icons
└── bin/plugin.js                                    # build output
```
