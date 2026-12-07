# 🛒 Shopping list

A small, installable web app for our shared shopping list. There's no separate
backend: the list lives in **Home Assistant** (`todo.shopping_list`), so
everyone who logs in sees the same list and changes appear live on every phone.
Items added by voice or from the HA app show up here too.

## Features

- Add items (with suggestions from things you've bought before)
- Tap an item to put it in the basket, tap again to put it back
- Re-adding something already in the basket moves it back instead of duplicating it
- Drag ⋮⋮ to reorder, ✎ to rename or delete
- "Clear" empties the basket
- Live sync over Home Assistant's WebSocket API, with auto-reconnect
- Works with any HA to-do list (pick it under ⋯)
- Installs to the home screen and follows light/dark mode

## Setup

1. **Turn on GitHub Pages:** in this repo, go to Settings → Pages → Source: *Deploy from a branch* →
   branch `main`, folder `/ (root)`. The app will be at
   `https://<username>.github.io/<repo-name>/`.
2. **Open it on each phone** and enter your Home Assistant URL (your Nabu Casa
   address, e.g. `https://xxxxxxxx.ui.nabu.casa`).
3. **Log in** with your own Home Assistant user. Each person logs in once per device.
4. **Add to the home screen:** in Safari, Share → *Add to Home Screen*. In Chrome, ⋮ → *Install app*.

If you'd rather not use the HA login page, expand *Use a long-lived access token*
on the setup screen and paste a token (HA profile → Security → Long-lived access tokens).

## How it works

Plain HTML/CSS/JS with no build step. It uses
[home-assistant-js-websocket](https://github.com/home-assistant/home-assistant-js-websocket)
for login (HA's standard OAuth flow) and the connection, then:

- `todo/item/subscribe` gets the list and pushes live updates
- `todo.add_item`, `todo.update_item`, `todo.remove_item` and `todo.remove_completed_items` handle changes
- `todo/item/move` saves the new order

Login tokens are stored only in the browser on each device.
