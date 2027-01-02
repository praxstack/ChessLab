# AskTheMove for Mac

The browser app (`web/`, built with `npm run build:app`) in its own Mac window. Electron serves the
built files from an `app://askthemove` origin, so IndexedDB, the Stockfish Web Worker and WebAssembly
work exactly as on the web, with the same content-security policy (`web/dist-app/headers.json`).
Games and settings stay in the app's own storage on the Mac. Web links open in the default browser.

## Build the DMG on GitHub (no Mac needed)

Open [Mac app](https://github.com/praxstack/ChessLab/actions/workflows/mac-app.yml) and choose **Run workflow**. GitHub builds the DMG
on its own Mac and keeps it under **Artifacts** for 7 days. Tick **release** to also get a draft release for the version in
`desktop/package.json`; publish it from the Releases page. Raise the version first if that one is already released.

## Build the DMG on your own Mac

```sh
# from the repository folder
npm ci && npm run build:app
cd desktop
npm ci
npm run dist:mac        # writes desktop/release/AskTheMove-<version>.dmg (universal: Apple silicon + Intel)
```

It needs macOS 13 or later. The app is ad-hoc signed, not notarized, so macOS blocks the first open:
go to System Settings > Privacy & Security and choose Open Anyway. That is needed once.

## Run it without packaging

```sh
npm run build:app        # at the repo root
cd desktop && npm start
```

## Coach with an invite code

The coach Worker answers the Mac app only when `app://askthemove` is in its `APP_ORIGINS`
(`deploy/coach-worker/wrangler.toml`). Redeploy the Worker after changing it, and build the app with
`VITE_COACH_URL` set. Without that, the coach works with the learner's own Claude key.

## Tests

`npm test` checks the `app://` file server: paths stay inside the app folder, unknown pages fall back
to `index.html`, and the hosted security headers carry over.
