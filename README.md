# Chads du Combat: Part Deux (browser build)

**Play:** open this repository's GitHub Pages site and press the music button on the title if you
want sound from the start.

This is the arena of the game, running in your browser on WebAssembly: the title screen, Bot
Battle, Multiplayer and Replay. The world, the bots, the camera, the HUD and the sound mixer are
Mosaic modules compiled to WebAssembly by the r003 Mosaic compiler (`BUILD.json` lists every file
with its sha256). Pages linked from the game's header show the bot brain compiling in the browser,
a compiler check and a determinism proof against the Windows build.

- **Controls:** shown under the game. Esc opens the menu; Tab shows match stats.
- **LAN play:** Multiplayer → Host Game shows an invite code; a player on the same network pastes
  it on Join Game and sends back an answer code. Two tabs of one browser find each other without
  codes. Play over the internet is not supported.
- **Windows hosts:** joining a Windows host needs the game opened over plain http on your own
  network. Browsers block it from this https site.
- **Expedition and campaign** are in the Windows game only.

## Music

- **Title music:** "The Good Fight" - Music by Christovix Games
  ([OpenGameArt](https://opengameart.org/content/the-good-fight)), licensed under
  [CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/), used unmodified.
- **Match music:** original music by the game's authors, all rights reserved.

## License

All rights reserved, except for the title music above: see `LICENSE.txt`. Nothing else here is licensed
for copying, modification, redistribution or reuse.
