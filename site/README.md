# Thinking Glasses website

A one-page site for hackathon judges: what Thinking Glasses does, a web simulation of
the Lens they can drag around and play with, how the pieces connect, and what has
been run for real.

Plain HTML, CSS and JavaScript. No build step, no CDN: three.js and the Overpass
typeface are in this folder.

## Open it locally

Double-clicking `index.html` works in most browsers. For the closest match to a real
host, serve the folder over HTTP, for example:

```
cd site
npx serve .            # or: python -m http.server 8000
```

and open the address it prints.

## Host it

Upload the contents of this folder, as they are, to any static host (GitHub Pages,
Netlify, Cloudflare Pages, an S3 bucket, a plain web server). Everything uses relative
paths, so it also works from a sub-folder. Needed:

```
index.html
styles.css
js/          session.js (the scripted agent), city.js (the 3D scene), app.js (the page)
vendor/      three.min.js and OrbitControls.js (three.js r169, MIT), LICENSE-three.txt
assets/      logo.svg (also the favicon), fonts/ (Overpass, SIL OFL), shots/ (Lens Studio captures)
```

`.shots/` holds screenshots taken while checking the page and is not needed (it is
git-ignored).

## What the preview is

`js/session.js` is a script modelled on the Lens's own Replay feed
(`Assets/Scripts/ThinkingGlassesReplayFeed.ts`): the same waitlist task, question and
ending, emitting events shaped like `bridge/PROTOCOL.md`. `js/city.js` redraws the
city in three.js from the Lens's own street plan, building shapes, palette and themes
(`Assets/Scripts/Meshes/`, `ThinkingGlassesStreetsLayout.ts`, `ThinkingGlassesTheme.ts`).
Nothing in the page talks to an agent or to the bridge.

Without WebGL the preview shows two Lens Studio screenshots instead. With "reduce
motion" set, figures move without walking and effects show as static markers.

## Notes for editing

- `three.min.js` and `OrbitControls.js` are classic-script versions of three.js r169's
  ES module builds (exports assigned to `window.THREE`), so the page also runs from
  `file://`, where browsers block ES modules.
- The screenshots in `assets/shots/` are cropped and compressed copies of
  `devpost/screenshots/`.
