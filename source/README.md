# Stream Deck Sync (v0.2)

Use a dial on one Stream Deck to page through a profile on another Stream Deck.

## Important SDK constraint (read this first)

The Stream Deck SDK **does not allow plugins to navigate pages inside your existing user-created profiles**. Only profiles distributed by a plugin can be switched / paged programmatically.

So this plugin ships a handful of empty "slot" profiles. To use it:

1. Install the `.streamDeckPlugin`.
2. In Stream Deck software, find the plugin's slot profile that matches your follower deck (e.g. `Sync_Slot_A_MK2` for a Stream Deck MK.2).
3. Customize that slot like any other profile — drag your buttons in, add pages, etc.
4. Drag the **Sync Dial** action onto a dial of your controller deck.
5. In the dial's settings: pick the follower deck, pick the slot you customized, and set the page count to match.

Dial rotate = next/prev page on the follower. Dial press = jump back to page 1.

## Available slots (in manifest)

| Slot name | Device type |
| --- | --- |
| `Sync_Slot_A_MK2`, `Sync_Slot_B_MK2`, `Sync_Slot_C_MK2` | Stream Deck MK.2 |
| `Sync_Slot_A_Mini` | Stream Deck Mini |
| `Sync_Slot_A_XL` | Stream Deck XL |
| `Sync_Slot_A_Plus` | Stream Deck + |
| `Sync_Slot_A_Neo` | Stream Deck Neo |

Need more? Edit `manifest.json` Profiles array and rebuild. The PI's `SLOTS` array in `ui/cycle.html` is hand-maintained to match — keep them in sync.

## Build / install

```bash
npm install
npm run build
npm run link      # symlinks into Stream Deck's Plugins dir + restarts SD
npm run watch     # auto-rebuild + restart while iterating
npm run package   # produce dist/com.kevinmccomas.streamdeck-sync.streamDeckPlugin
```

## Debugging "the plugin didn't load"

If the controller doesn't show up / settings PI says "controller not detected":

1. Open the plugin log:
   - **Windows:** `%appdata%\Elgato\StreamDeck\logs\Plugins\com.kevinmccomas.streamdeck-sync.0.log`
   - **macOS:** `~/Library/Logs/ElgatoStreamDeck/Plugins/com.kevinmccomas.streamdeck-sync.0.log`
2. Look for `[sync] plugin booting (v0.2.0)`. If absent, the plugin didn't launch (manifest/Node issue).
3. Look for `[sync] devices on connect: [...]`. That confirms what the plugin sees.

The PI also has an "Available profile slots" expander showing every connected device and the manifest's slot list — useful for sanity-checking device-type matches.

## Known unknowns

- I haven't been able to verify the Galleon 100 SD's integrated dial enumerates as a Stream Deck encoder vs. an iCUE-only device. If the action won't drop onto the dial in Stream Deck software, that's the answer: Corsair is exposing it differently and a different bridge would be needed.
- Plugin-declared profiles in `manifest.json` *should* appear in Stream Deck software's profile list automatically after install. If they don't show up, we'll need to seed them with hand-rolled `.streamDeckProfile` archives — confirm in your test before going down that road.

## Layout

```
src/plugin.ts             # entry, registers, logs boot + devices
src/actions/cycle.ts      # CycleAction (rotate/down/touch + switchToProfile)
com.kevinmccomas.streamdeck-sync.sdPlugin/
├── manifest.json         # action + plugin-owned profile slots
├── ui/cycle.html         # Property Inspector (slot picker + status)
├── imgs/                 # placeholder icons
└── bin/plugin.js         # build output
```
