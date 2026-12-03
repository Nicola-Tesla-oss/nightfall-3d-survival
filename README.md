# NIGHTFALL v2.0 — PC First-Person 3D Multiplayer Survival

Atmosphärisches **PC-First-Person-3D-Survival-Spiel im Browser** (inspiriert von *The Forest*) mit echtem **Pointer Lock**, **1-Klick-PC-Multiplayer** (über Raumcode / Einladungslink), **dichtem Nadelwald samt Waldsee, Fluss & 4 erkundbaren Orten**, **dynamischem Wetter**, **3 taktischen Monstertypen inkl. Blutmond-Wellen**, **Bogen / Speer / Axt / Timing-Parieren** und einem **3D-Ghost-Bausystem mit automatischem Wand-Einrasten** — komplett ohne externe CDNs.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Nicola-Tesla-oss/nightfall-3d-survival)

**1-Klick-Render-Deploy-Link:** https://render.com/deploy?repo=https://github.com/Nicola-Tesla-oss/nightfall-3d-survival

---

## Highlights (v2.0 Overhaul)

- **Sofortiger 1-Klick-PC-Join & Pointer Lock**:
  - Name eingeben (optional Raumcode teilen oder per Einladungslink Freunde dazuholen) und mit einem Klick in echtem **First-Person Pointer Lock** starten.
- **Dichte, lebendige 3D-Open-World**:
  - **185 fällbare Nadelbäume**, **52 Felsen**, **42 Beerensträucher** + GPU-instanziertes Unterholz (**1.450 Grasbüschel**, **420 Farne**, **95 moosige Baumstämme** & **160 Ufersteine**).
  - **Waldsee & gewundener Bach** mit schimmernder 3D-Wasserfläche, Uferkieseln und nächtlichen Glühwürmchen.
  - **4 erkundbare Orte (POIs)** mit Vorratskisten: **Flugzeugwrack**, **Verlassenes Zeltlager**, **Düstere Höhle** (bewacht!) und **Alter Wachturm** (begehbar).
  - **Dynamisches Wetter**: Klar, Dichter Nebel, 3D-Regen und Gewitter mit Blitzen & Donner.
- **Härtere, taktische Monster & Blutmond**:
  - **Schattenspäher** (extrem schnell, flankiert aus dem Schatten, gelbe Augen), **Kannibale** (Rudel-Jäger mit roten Augen) und **Wald-Mutant / Brute** (massiver Belagerer, zertrümmert Palisaden).
  - **Blutmond** alle 3 Nächte mit blutrotem Himmel, Kriegshorn und schwerer Belagerungswelle.
- **Anspruchsvoller PC-Kampf (Maus & Tastatur)**:
  - **4 Waffen-Slots (`1–4` / Mausrad)**: Überlebensaxt, Holzspeer (hohe Reichweite), **Jagdbogen** (spannen & echte 3D-Pfeile mit Kopfschuss-Krit!) und Fackel (entzündet Gegner).
  - **Rechtsklick-Blocken & Timing-Parieren**: Perfektes Blocken kurz vor dem Treffer verhindert 100 % Schaden, taumelt den Angreifer und ermöglicht einen garantierten **Krit-Konter**.
  - **Ausweich-Sprint (`C` / `Strg`)** mit kurzen Unverwundbarkeits-Frames und **Springen (`Leertaste`)** inkl. begehbarer Wachturm-Rampen.
- **Überlebens-Baumenü (`B`) + echte 3D-Ghost-Vorschau**:
  - **7 Bauwerke + Pfeil-Handwerk**: *Lagerfeuer*, *Fackelständer*, *Palisadenwand* (rastet automatisch aneinander ein!), *Palisadentor* (mit `E` öffnen/schließen), *Stachelfalle*, *Wachturm* (begehbare Schützenplattform!) und *Holzhütte*.
  - Drehen mit **`R` / Mausrad**, grüne/blaue/rote Live-Gültigkeitsvorschau direkt auf dem Terrain.
- **Stilisierte Flat-Shaded-Low-Poly-Grafik (Dusk / Abenddämmerung)**:
  - Hart facettierte matte Low-Poly-Geometrie (`flatShading: true`), Dämmerungs-Himmelsshader (Indigo → Lavendel → Pfirsich/Korallenorange + stilisierte Wolkenstreifen), gestaffelter Höhen-/Distanznebel mit schneebedeckter Bergkette & Wald-Silhouetten, ruhig spiegelndes Wasser, starker Warm-Kalt-Lichtkontrast (flackernde Lagerfeuer, Hängekessel-Dreibein & Laternen vs. kühle bläulich-violette Schatten) sowie **ACES Filmic Tone Mapping + selektiver Bloom** (nur auf Feuer, Funken, Laternen & Monsteraugen).
- **18 prozedurale glTF-2.0-`.glb`-Modelle & reine Web-Audio-API-Synthese**:
  - Lokale Three.js-Engine (`/vendor/three/`), automatische prozedurale Fallbacks und 100 % synthetisierter Sound (Wind, Regen, Donner, Feuer, Holzhacken, Bogen, Parieren, Mutanten-Brüllen, Blutmond-Horn).
- **Standalone Offline-HTML (`nightfall-standalone.html`)**:
  - Das komplette 3D-Spiel (inkl. Three.js, Post-Processing, aller 18 prozeduralen Low-Poly-Modelle, Web-Audio-Sound und In-Browser-Survival-Simulation) als **einzelne, eigenständige `.html`-Datei** — einfach herunterladen und direkt per Doppelklick im Browser spielen, ganz ohne Server oder Internetverbindung.

---

## Steuerung (Maus & Tastatur)

| Taste | Aktion |
|---|---|
| `W A S D` | Bewegen |
| `Shift` | Sprinten |
| `Leertaste` | Springen |
| `C` / `Strg` | Ausweichen (Dodge-Dash) |
| `Maus` | Umsehen / Zielen (Pointer Lock) |
| `Linksklick` | Angreifen / Hacken / Bogen spannen & schießen / Bauwerk platzieren |
| `Rechtsklick` | Blocken & Timing-Parieren / Baumodus abbrechen |
| `1` `2` `3` `4` / `Mausrad` | Waffe wählen (Axt · Speer · Bogen · Fackel) |
| `B` | Überlebens-Baumenü & Handwerk öffnen |
| `R` / `Mausrad` (im Baumodus) | 3D-Bauvorschau drehen |
| `E` | Interagieren (Plündern, Sammeln, Tor öffnen, Teamkollegen heilen) |
| `Q` | Beeren essen |
| `F` | Fackel schnell an-/ausschalten |
| `M` | Minimap vergrößern |
| `ESC` | Pausenmenü (Einladungslink, Sensitivität, Wetter-/Phasen-Tests) |

---

## Direkt als Standalone-HTML spielen (ohne Server)

Lade [`nightfall-standalone.html`](nightfall-standalone.html) herunter und öffne sie direkt per Doppelklick in Chrome, Edge, Firefox oder Safari.  
Um die Standalone-Datei nach Änderungen neu zu bauen:

```bash
npm run build-standalone
```

## Als Multiplayer-Website lokal starten & verifizieren

```bash
npm ci
npm run generate-models
npm run build-standalone
npm run verify
npm start
```

Danach im PC-Browser öffnen: `http://localhost:3000`
