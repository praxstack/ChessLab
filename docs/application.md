# Running ChessLab

ChessLab is a local web application for bot play and review. The browser uses React and chess.js. One Node server validates games, runs installed chess engines and human-move models, and stores accounts, games and learning progress in SQLite.

## Install and start

Requirements are Node.js 24 or newer, npm, and a native Stockfish executable. Node's built-in SQLite is used; no separate database service is needed.

```sh
brew install stockfish
npm ci
cp .env.example .env
command -v stockfish
```

Set `STOCKFISH_PATH` in `.env` to the executable found by the last command. The example uses `/opt/homebrew/bin/stockfish`, the usual Apple Silicon Homebrew location. On another platform, install Stockfish from its official distribution or your package manager and set the actual path.

```sh
npm run dev
```

Open <http://127.0.0.1:8770>. Development mode serves the interface through Vite and uses the same server for API requests. `npm run dev` and `npm start` load `.env` when it exists. Environment variables supplied by the shell take precedence.

```sh
npm run build
npm start
```

Production mode serves `web/dist`. This is a local run command, not a public deployment. `npm run build` always makes this server app. The browser-only app, which keeps data in the browser instead of the server, is a separate build: `npm run build:app` writes it to `web/dist-app/`, and `npm start` never serves it. Stop the server with Ctrl-C before switching between development and production on the same port.

| Setting | Default in `.env.example` | Purpose |
| --- | --- | --- |
| `STOCKFISH_PATH` | `/opt/homebrew/bin/stockfish` | Native engine executable on the server |
| `HOST` | `127.0.0.1` | Listen on loopback |
| `PORT` | `8770` | HTTP port |
| `CHESSLAB_DB` | `./data/chesslab.sqlite` | SQLite file, resolved from the working directory |
| `COOKIE_SECURE` | `0` | Local HTTP cookie setting; HTTPS deployment needs `1` |
| `ANTHROPIC_API_KEY` | unset | Optional. Turns on "Explain why", which asks Claude to explain the engine evidence |

The hosted private beta adds `APP_ORIGIN`, `TRUST_PROXY`, `BETA_INVITE_CODES` and the `COACH_AI_*` limits. See [deploying the private beta](deploy-beta.md).

Run commands from the repository root. Keep `.env` and `data/` out of Git. The repository ignores both.

## Play and review

Choose a bot portrait or the **Engines** tab. In **Game options**, select the opponent engine, target strength, color, clock and assistance, then press **Play**. An account is required to save a game. Usernames use 3 to 32 letters, digits, underscores or hyphens; passwords use 10 to 128 characters. Accounts work on this server only. There is no email provider, password recovery or cloud sync.

Click a piece and destination, drag a piece, or enter SAN such as `Nf3` or UCI such as `g1f3` below the board. Promotion opens a piece choice. The server validates moves and rejects stale revisions. If the engine fails, your saved move remains available and the interface offers a retry when it is the coach's turn.

Open **Review** or select a move in the history. The transport controls and left/right arrow keys step through positions. Review evaluates the position before the selected move and the played move. **Compare before move** shows the candidate arrows on their starting position. Scores use White's perspective. Search time, depth and engine identity accompany results.

**Try a variation** starts a separate legal line. Play either side, branch again, and write a question attached to that branch. Candidate continuations can also become variations. **Save study** saves the full histories and questions. **Return to game** restores the selected branch's original game anchor. The actual game moves remain separate. Save conflicts preserve the local draft and report that another tab changed the study.

Use **Import** to paste a completed PGN or choose a file up to 50 KB. Invalid imports leave the current game intact. Imported games are review-only. **Export PGN** exports the actual game. Saved variations and questions remain in the study database; PGN export does not include them.

**My games** opens saved games and studies. Starting a new game or opening another game first saves pending study edits. Browser board and review preferences persist in local storage. Supported controls include orientation, coordinates, legal markers, last-move highlights, move sounds, arrows, playback pace, analysis time and candidate count.

## Engine inventory and difficulty

The server now has Stockfish 19, Stockfish 18, Stockfish 18 Lite WASM Multithreaded, Stockfish 16, Lc0 0.32.1 and its network, Maia3 (5M, 23M and 79M weights), and Maia2 (rapid and blitz weights). The engine menu lists runtime configurations that pass an actual identity and ready handshake. Readiness checks run sequentially to reduce memory pressure; successful results are cached for five minutes, while moves still validate the selected engine on every request. chess.js validates legal moves; it is not another opponent engine. See the [installation receipt](../references/engine-installation.json) for versions, sources, sizes, hashes and legal-move smoke results.

On this Apple Silicon Mac, Stockfish 19 remains the Homebrew installation. The other engines and model runtime live under ignored `data/engines/`. Install or reproduce them with:

```sh
python3 scripts/install_engines.py
```

The installer supports Apple Silicon macOS, and x86-64 Linux for the Stockfish versions only (Lc0 and Maia are macOS only). It downloads official releases or pinned upstream source/model revisions and creates an isolated Python environment. Executables, model weights and accounts are excluded from Git. A different server needs its own installation; cloning the repository does not install models automatically.

Target strength is a challenge setting from 250 to 3200 (from 100 for first-moves bots), not measured human Elo. Raw engine selection uses the app's own 22-level strength ladder, from 250 to 3200 (`shared/strength-ladder.js`). Each level is defined by the controls the server applies: below 1100 a share of moves is sampled from the legal moves, and from 1150 each level adds one Stockfish skill step with a longer think. Stockfish uses native skill and bounded search. Below 1100, a disclosed local novice policy can replace its successful engine choice with a legal sampled move; aggressive and solid style labels bias that policy. Its receipt retains the engine's original choice. Maia uses the upstream rating conditioning; Maia2 groups ratings below 1100 and at least 2000 into outer bins. Maia3's accepted conditioning range is not proof of a validated training range. Lc0 uses bounded native search, not a calibrated rating control. Styles outside the novice policy affect scripted context, not a reproduced proprietary personality.

On each turn the server checks account ownership, revision, turn and legality, then saves the human move. It passes full game history to the selected engine, validates the returned move and saves the reply. An engine failure preserves the game and provides a retry; it never silently substitutes another engine. Maia processes currently start cold for each request, taking roughly three to seven seconds on this Mac. Opponent work is bounded to one cold process at a time with a short bounded queue (Stockfish review separately admits two searches). Review and assistance use Stockfish 19. Analysis independently selects Stockfish 18, 18 Lite, 19 or 16, with up to five lines and eight threads. Maximum review permits 90 seconds per position; abandoning a request cancels queued work and native searches.

Old saved games retain their five Stockfish presets: skill 0/4/8/14/20 and search 80/150/250/400/700 ms. New games use the expanded setup. Difficulty changes apply to a new game; review settings do not change an existing opponent.

## Bot setup, clocks and assistance

43 original bot characters are grouped into six categories: Starter, Developing, Club, Expert, Summit and Adaptive. Their names and descriptions are invented for this app, their portraits are drawn by `scripts/generate_bot_avatars.mjs`, and each rating is a level on the strength ladder. A saved game or rematch that names a bot from an earlier roster opens with its stored name, and a rematch plays the current bot nearest its rating. The engine selector lets you choose what actually runs behind a profile. Adaptive profiles move the target along the ladder with the current material balance: about 80 points per pawn of difference, capped at 350 before landing on the nearest level, and at least one level whenever material is unequal. This is a simple disclosed practice rule, not a learned rating estimator.

Choose White, Black or random, an untimed game or one of the timed presets with increments. Server time decides flag fall across reloads and delayed replies. Clocks keep running when you navigate away or review; they do not pause the game. An expired clock resolves the game, and a late engine reply cannot overwrite it.

**Hint** shows a legal engine suggestion and counts as help. **Undo** restores your prior turn and its saved clocks, while preserving assistance usage. Undo is refused if it would invalidate saved variations. The settings independently enable contextual bot chat, evaluation, threat arrows, suggestion arrows, move feedback and engine lines. Bot chat is scripted; it is not free-form conversation. **Rematch** creates a separate saved game with the same setup.

A win against a roster bot earns a gold medal without help, silver after one to three hints or undos, and bronze after more help, opening engine review during play, or with automatic assistance enabled. Chat does not lower the medal. The stored field is still called `crowns` for compatibility with saved results. The best result is saved for each bot on that account. These are local results, with no ranked ladder or anti-cheat claims.

## Scope and history

The app is an independent product. It has a multi-engine roster and the bot-play controls above; it does not aim to reproduce another site's roster, personalities, coach, classification system or curriculum. Installing multiple engines does not create those systems. Earlier work (September 2026) pursued reference parity with Chess.com; the original-asset policy of 8 October 2026 superseded that goal for the hosted beta.

Proprietary engines are not bundled; the [engine availability record](../references/engine-availability.md) records the observed upstream limits. The app does not label unavailable engines as installed.

## Artwork and licences

The pieces are the cburnett set by Colin M.L. Burnett, copied unmodified from the lichess `lila` repository (commit `53f8fc8`) into `web/public/pieces/cburnett/` and used under GPL-2.0-or-later. `provenance.json` beside them records the source, licence evidence and SHA-256 hashes. The navigation icons are from Lucide (`lucide-static` 1.47.0, ISC). Licence texts are in `web/public/licenses/`, and **Settings → Credits** names each source.

The board defaults to the Slate & sand theme; Walnut & ivory, Blue and Gray remain selectable. Older stored settings that named the previous piece set or the green and brown themes are mapped to the current set and to Slate and Walnut. The palette tokens are generated from the earlier stylesheet by `scripts/retheme_palette.py`.

## Practice collection

The current catalog contains six original introductory lessons and six puzzles. It is a small starter collection. Lesson answers and puzzle move sequences are checked on the server. Incorrect answers earn no completion. A puzzle reveals only the next opponent reply after a correct move, and completion is stored with the account.

## Back up your data

Accounts, sessions, games, studies and learning progress live in the SQLite database. The default is `data/chesslab.sqlite`. SQLite can also create `chesslab.sqlite-wal` and `chesslab.sqlite-shm` beside it. Copying only the main file while the server is running can miss recent writes.

For a simple complete backup, stop every ChessLab process using that database, then copy the entire `data/` directory to a private backup location. Preserve any companion files that remain. If `CHESSLAB_DB` points elsewhere, back up that database and its companion files instead. Restore while the server is stopped, using the same path or an updated `CHESSLAB_DB`. The backup contains account data and should not be published.

Deleting `data/` discards accounts and saved work. Code rollback does not require deleting the database. The pre-application archive commit is `993a24e`; it is a source rollback reference, not a data backup.

## Checks and troubleshooting

```sh
just test
just app-check
just e2e
```

`just test` includes the setup helper, server tests and frontend state tests. `just app-check` runs application checks and builds the browser assets. `just e2e` tests the built app with an isolated temporary database and browser. It uses an existing Playwright package, configurable through `CHESSLAB_PLAYWRIGHT_ROOT`; it does not install a browser for you. These checks are separate from the research site's `just report-test`.

If the engine is unavailable, verify `STOCKFISH_PATH` and run the executable directly. A missing or failing engine produces an error; the application does not substitute a fabricated move or explanation. If port 8770 is already in use, stop the other server or set a different `PORT` and open that address. If production mode reports a missing build, run `npm run build`.

`just check` also checks agent skill hashes. The latest check stops at a missing installed Pstack `unslop` source; an earlier check also recorded `gstack-cso` source drift. These are setup verification failures. Do not silently regenerate its stored hash to make the check pass. Review the changed installed entrypoint before updating the manifest.

## Current limits

Human multiplayer and billing remain deferred. The earlier owner-private Sites setup reached this Mac through a protected HTTPS tunnel and works only while the native service and tunnel run. The hosted beta in [deploying the private beta](deploy-beta.md) does not use that tunnel or its settings. The hosted account database is separate from local development data. Target strengths and reference bot ratings are uncalibrated, not measured human Elo ratings. The coach uses deterministic evidence wording and engine estimates. When the server has an Anthropic API key, "Explain why" adds a Claude explanation limited to that position's engine evidence. The server checks every move it cites and falls back to the engine summary otherwise. It does not provide unrestricted language-model conversation. Questions are saved learner notes.

A candidate continuation demonstrates a legal line at a bounded search. It does not prove that every reply is forced, and additional search can change a score or move classification. The app's move labels are its own rule, not any other site's classification algorithm or accuracy metric. The current labels use estimated mover loss: 50 centipawns for inaccuracy, 150 for mistake and 300 for blunder. Short searches and mate scores require separate interpretation. The interface sends position histories to the local server; it downloads no engine binary, neural weights or model to the browser.

This server supports a local baseline, with bounded engine work and SQLite persistence. Public use requires separate decisions and work for HTTPS, backups, password recovery, abuse handling and capacity. [Deploying the private beta](deploy-beta.md) covers HTTPS, invites and backups for a small invited group; password recovery and capacity remain open. No learning effectiveness, demand, scale or public availability has been established by local application tests.
