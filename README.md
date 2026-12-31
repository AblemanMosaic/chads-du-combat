# Chads du Combat: Part Deux

**Play:** open this repository's GitHub Pages site and press the music button on the title if you
want sound from the start. It plays on a computer, and on a phone or tablet with on-screen controls.

**Windows version:** on the [download page](https://github.com/AblemanMosaic/chads-du-combat/releases/latest),
a zip with nothing to install. It adds the Expedition.

This is the arena of the game, running in your browser on WebAssembly: the title screen, Bot
Battle, Multiplayer and Replay. The world, the bots, the camera, the HUD and the sound mixer are
Mosaic modules compiled to WebAssembly by the Mosaic compiler (`BUILD.json` lists every file
with its sha256). Pages linked from the game's header show the bot brain compiling in the browser,
a compiler check and a determinism proof against the Windows build.

- **Controls:** press "How to play" in the header. Esc opens the menu; Tab shows match stats. On a phone,
  turn it on its side: left thumb moves, right thumb looks, and the rest are buttons.
- **Multiplayer:** Multiplayer → Host Game makes an invite for each player. Press Copy link and
  send it by any chat or mail; the player opens it, then sends their answer link back, and the host
  opens that in the hosting browser. This works over the internet or on one network, with no
  account and no game server: browsers link directly, using Cloudflare's public STUN server only to
  learn each player's public address (see `LICENSE.txt`, Network). Strict networks (some mobile
  carriers, offices, campuses) may not connect. Multiplayer → Test connection shows whether your
  side is ready for internet play. Two tabs of one browser find each other by themselves.
- **Updates:** the header shows the build you are running (for example `build r212`). The page
  checks for a newer build on every visit and switches to it at once.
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
