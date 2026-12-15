# Emeric Bucaille — portfolio site (V1)

V1 of Emeric's personal portfolio site, using the **Trailhead** landing page from the v12 prototype (option A).

Live: https://2buc.github.io/emeric-site/

## Layout

| Path | What it is |
|---|---|
| `index.html` | The whole site: Trailhead landing plus the Experience, Work, The race and Contact tabs |
| `game/footprints/` | The 3D dusk trail (Three.js). It is embedded twice: as the landing backdrop (`?landing=1`, loaded after the page has finished loading) and in "The race" tab (`?embed=1`) |
| `fonts/` | Self-hosted woff2 fonts (Oswald, Inter, Inter Tight, JetBrains Mono) |
| `.nojekyll` | Tells GitHub Pages to serve the files as they are |

Static HTML/JS/CSS only, no build step. Hosted free on GitHub Pages from the `main` branch root.

Placeholders stay labelled "Placeholder" on purpose (CV PDF, earlier roles, case metrics, contact details).

## Preview locally

```bash
python3 -m http.server 8765
# open http://127.0.0.1:8765/
```
