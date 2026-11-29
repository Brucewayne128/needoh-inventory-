# NeeDoh Inventory

A fan-made web app for iPhone Safari. Browse every NeeDoh, keep an inventory, a wish list and custom lists, and text anyone a live, read-only link to a single list. Light and dark mode.

Items can have a price and be available, pending or sold out. People looking at a shared list can press "I want it", which notifies the list's owner and opens a chat. Each person has one chat with the owner, whichever list they ask from, and the owner can tap an item in it to mark it pending or sold. When the owner edits a shared list, people who asked for notifications get one, and the list shows exactly what changed since they last looked. The private Sold tab records who bought what, and whether it was paid for and picked up.

## Run it on this computer

    npm install
    npm run dev          # http://localhost:8799
    npm test             # in a second window, while dev is running

In Windows PowerShell, type `npm.cmd` instead of `npm`.

## Put it online (free Cloudflare account)

    npx wrangler login
    npx wrangler deploy

The second command prints the app's web address. Run it again after any change.

## Change the NeeDohs

Edit `needoh-lineup.xlsx`, then run `python scripts/build_catalog.py` (needs `openpyxl` and `pillow`) and deploy. Renaming a type or style makes it a new item; lists that had the old one keep showing the old name.

## How it works

- `public/` is the app. `viewer.html` is the page friends see.
- `src/index.js` is the server: a Cloudflare Worker with one Durable Object that stores every list and pushes live updates.
- `public/ops.js` holds the editing rules, used by both.
- There are no passwords. Each person has a private code (in Settings) that can edit their lists. Share links are separate, random, and can only read one list and chat about it.
- `src/webpush.js` sends phone notifications. The server makes its own signing key and keeps it in its storage.
- No API keys or other secrets are used. Never add one to this repo.
