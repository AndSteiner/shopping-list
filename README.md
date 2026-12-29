# 🛒 Shopping list

A small, installable web app for our shared shopping list. You log in with your
normal **Home Assistant** user; the list itself lives in **PocketBase** on the home
server (collection `shopping_items`). Home Assistant sits in between, so nobody
needs a PocketBase login, and changes appear live on every phone.

## Features

- Several lists: tap the list name at the top to switch, or to make a new one (IKEA, Black Friday …); ✎ renames or deletes a list
- Add items with inline autocomplete from things you've bought before — also names from other lists, the basket or another phone, but not what is already on this list (Enter takes the suggestion, backspace drops it)
- Tap an item to put it in the basket, tap again to put it back
- Re-adding something already in the basket moves it back instead of duplicating it
- Drag ⋮⋮ to reorder, ✎ to rename or delete
- "Clear" empties the basket
- Live sync over Home Assistant's WebSocket API, with auto-reconnect: a stale connection (after the phone slept) is detected and renewed, and saves are retried
- Installs to the home screen and follows light/dark mode

## Setup

1. **Turn on GitHub Pages:** in this repo, go to Settings → Pages → Source: *Deploy from a branch* →
   branch `main`, folder `/ (root)`. The app will be at
   `https://<username>.github.io/<repo-name>/`.
2. **Open it on each phone** and enter your Home Assistant URL (your Nabu Casa
   address, e.g. `https://xxxxxxxx.ui.nabu.casa`).
3. **Log in** with your own Home Assistant user. Each person logs in once per device.
4. **Add to the home screen:** in Safari, Share → *Add to Home Screen*. In Chrome, ⋮ → *Install app*.

### In a Home Assistant dashboard

HA's login page can't be shown inside a dashboard card, so for the kitchen iPad a
copy of the app lives on Home Assistant itself, in `www/shopping-list/` (served at
`/local/shopping-list/index.html`) and is shown with an iframe card. Opened from
there inside a dashboard, it uses the dashboard's own login: no login, no Log out.
Copy the changed files there after every change (index.html, app.js, style.css,
version.js, icon.svg).

If you'd rather not use the HA login page, expand *Use a long-lived access token*
on the setup screen and paste a token (HA profile → Security → Long-lived access tokens).

## How it works

Plain HTML/CSS/JS with no build step. It uses
[home-assistant-js-websocket](https://github.com/home-assistant/home-assistant-js-websocket)
for login (HA's standard OAuth flow) and the connection, then:

- `script.indkob_hent` returns the items and the extra lists from PocketBase (via `rest_command.maddagbog_get`)
- `script.indkob_gem` takes a list of changes (`add` / `update` / `delete`, each with an optional `collection`: `shopping_items` or `shopping_lists`) and writes them to PocketBase
- after every change the script bumps `counter.indkobsliste_version`; each open app
  watches that counter (`subscribe_entities`) and fetches the list again
- `script.laes_indkobsliste` reads the open items on the main list aloud on the kitchen speaker

PocketBase collections:

- `shopping_lists`: `name` (text), `sort` (number) — the extra lists
- `shopping_items`: `summary` (text), `done` (bool), `sort` (number), `list` (relation to `shopping_lists`, cascade delete). An empty `list` means the main list.

The schema is in `pocketbase/collections.json`.

Login tokens are stored only in the browser on each device.

## Version

The version number (MAJOR.MINOR.PATCH, e.g. `1.2.0`) is in `version.js` and shows in the app's menu (⋯). Bump PATCH for a bug fix, MINOR for a new or changed feature, MAJOR for a big breaking change. Bump it with every change — it also renames the offline cache, so phones pick up the new files.
