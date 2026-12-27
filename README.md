# Ad Portas: fight an AI general in Carthage: Bellum Punicum

Fight a battle in **Carthage: Bellum Punicum** while an AI such as Claude or Codex commands the other army, live. It is not a script: the AI reads
the field, makes its own plan and gives its own orders, down to single units. You can talk to each other during the fight.

> **Does not work with game version 0.58.20 yet.** That update (27 December 2026) changed the names inside the game code that the mod relies on,
> so it no longer loads and the AI cannot connect. Installing it again does not help. The last version it works with is 0.58.19.

## You need

- Windows, and the game on Steam (made with playtest version 0.58.19)
- An AI that can run commands on your PC: **Claude Code** (desktop app or terminal) or **Codex**. Normal chat websites cannot do it.
- [Node.js](https://nodejs.org) 18 or newer. The installer offers to get it if it is missing.

## Install

1. Download the AdPortas zip from the [latest release](https://github.com/gogogadget1122/AdPortas/releases/latest). Unzip it somewhere, for example into Documents. Do not run it from inside the zip.
2. Close the game and double-click **`Install.bat`**. If Windows warns about an unknown publisher, choose *More info*, then *Run anyway*.
   It finds the game, asks before it downloads the mod loader (BepInEx, 39 MB, from its official site), and adds the mod.
3. Start the game once from Steam. This first start takes a few minutes and needs the internet.

## Play

1. Open this folder in Claude Code or Codex, and allow it to use the folder if it asks.
   The first time, see [Claude Code](#claude-code-no-setup-needed) or [Codex](#codex-turn-the-lock-on) below.
2. Type: **up for a fight?** You can also ask for a certain general: **fight me as Hannibal**.
3. When the AI says it is ready, open **Battles** in the game, pick a battle and a side, deploy, and press Start Battle.
4. Stay on **1x** speed once the armies are close. Pausing is always fine, and you can skip the march.

Press **T** in a battle to talk to your opponent, Enter to send. Afterwards you get a replay page of the whole battle in `recordings`.
To stop, tell the AI in its own chat: **stop the match**.

## Claude Code: no setup needed

Open this folder itself (choose it as the project folder in the desktop app, or start `claude` inside the folder), and trust it if Claude Code asks.
The lock then turns on by itself, and the AI can read what you type in the game.

## Codex: turn the lock on

Codex may not ask you about the lock and just skip it. The AI can then still fight, but it cannot read what you type in the game. Do this once:

1. Open this folder itself as the project (**Open folder** in the app, or start `codex` inside the folder), and trust it if Codex asks.
   A normal new chat runs in a folder of its own, and telling it to go to this folder is not enough.
2. Approve both `node guard.js` hooks: in the app under **Settings > Hooks**, in the terminal by typing `/hooks`.
   If they are not listed, Codex does not trust the folder yet.
3. Start a new chat in this project.

If an update changes the hooks, approve them again.

## Good to know

- **Fair play:** the AI only sees what its army sees. Hidden units stay hidden, and it learns nothing about your deployment.
- **The rest of the game is unchanged.** Without an AI connected, the game's own AI plays as always. Use it in single battles, not in the campaign.
- **Safety:** the mod only listens on your own PC. While it commands, a lock (`guard.js`) limits the AI to battle commands, so nothing typed in the
  game can make it do anything else.
- **Private:** `recordings` holds your battles and everything said in them. To give the mod to a friend, send the original zip, not your folder.
- **Usage:** the AI thinks through the whole fight, so a long battle uses a good part of your AI plan's limit.

## If something is wrong

| Problem | Try |
|---|---|
| The installer cannot find the game | In Steam: right-click the game > Manage > Browse local files, and paste that folder's address |
| "The game or the mod is not answering" | Start the game. If it runs, run `Install.bat` again, since a game update may have removed the mod |
| "node is not recognized" | Install Node.js, then close and reopen your AI app |
| Your antivirus removed `winhttp.dll` | That file starts the mod loader. Allow it, or uninstall the mod |
| It stopped working after a game update | The update may need a new version of the mod |

**Uninstall:** close the game and double-click `Uninstall.bat`.

## For the curious

| File | What it is |
|---|---|
| `AGENTS.md`, `TACTICS.md`, `PERSONALITIES.md` | What the AI reads: how to command, what past battles taught, and the generals it can play |
| `general.js`, `lib/` | The AI's eyes and hands |
| `guard.js`, `.claude/`, `.codex/` | The lock |
| `mod/` | The mod with its source code, and the installer |

## Credits

Made by me, with help from Claude. The idea, the design decisions and the testing in real battles are mine. Claude helped write the code.

This is a fan project. It is not made or endorsed by the makers of the game.

## License

[MIT](LICENSE): use it, change it and share it, as long as you keep the license text. It covers this mod only, not the game or BepInEx.
