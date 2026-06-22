import streamDeck, { LogLevel } from "@elgato/streamdeck";
import { CycleAction } from "./actions/cycle.js";

// Verbose logging so we can actually see what's happening in the plugin log.
// Find logs at:
//   Windows: %appdata%\Elgato\StreamDeck\logs\Plugins\com.kevinmccomas.streamdeck-sync.0.log
//   macOS:   ~/Library/Logs/ElgatoStreamDeck/Plugins/com.kevinmccomas.streamdeck-sync.0.log
streamDeck.logger.setLevel(LogLevel.DEBUG);
streamDeck.logger.info("[sync] plugin booting (v0.2.0)");

streamDeck.actions.registerAction(new CycleAction());

streamDeck.connect().then(() => {
  streamDeck.logger.info("[sync] connected to Stream Deck");
  const devs = Array.from(streamDeck.devices).map((d) => `${d.name}(${d.id}, type=${d.type})`);
  streamDeck.logger.info(`[sync] devices on connect: [${devs.join(", ")}]`);
});
