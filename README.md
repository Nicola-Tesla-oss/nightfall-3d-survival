# NIGHTFALL — Multi-iPad 3D Survival

Kooperatives **Multi-iPad 3D-Survival-Spiel im Browser** (inspiriert von *The Forest*) mit **Smartphone-Twin-Stick-Controllern**, live umschaltbarem **1–4-Spieler-First-Person-WebGL-Splitscreen**, **taktischer 3D-Vogelperspektive**, **prozedural generierten Low-Poly-glTF-2.0-Modellen (`.glb`)** und **reiner Web-Audio-API-Synthese** — komplett ohne externe CDNs.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Nicola-Tesla-oss/nightfall-3d-survival)

**1-Klick-Render-Deploy-Link:** https://render.com/deploy?repo=https://github.com/Nicola-Tesla-oss/nightfall-3d-survival

---

## Features

- **Multi-iPad-Architektur in geteilter 3D-Welt**:
  - Jedes iPad erhält beim Öffnen von `/` eine eigene `Display-ID` (z. B. `IPAD-A7F3`) sowie seinen eigenen QR-Code (`/controller?display=<DISPLAY_ID>`).
  - Alle iPads teilen sich standardmäßig dieselbe 3D-Welt (`room=forest`) oder lassen sich über `?room=<NAME>` in getrennte Sessions aufteilen.
  - Beispiel-Setup: iPad 1 als **Vogelperspektive** auf dem Tisch + iPad 2 & iPad 3 im **1–4P-First-Person-Splitscreen** für je bis zu 4 Smartphones.
- **Live umschaltbare Kameramodi pro iPad**:
  1. **Vogelperspektive**: Taktische 3D-Übersicht mit 1-Finger-Touch-Pan, 2-Finger-Pinch-Zoom, Zentrieren & Auto-Folgen.
  2. **1–4P-First-Person-Splitscreen (WebGL-Scissor)**:
     - **1P**: Vollbild First-Person inkl. Axt & Fackel.
     - **2P**: Responsiv (nebeneinander im Querformat, übereinander im Hochformat).
     - **3P**: 3× First-Person + **taktische Live-3D-Übersicht im 4. Quadranten**.
     - **4P**: Vollständiger 2×2-First-Person-Splitscreen.
  - Integrierte **Demo-Bots** (`+ Bot` / `− Bot`) & **Solo-Tastatur-Testmodus** (`WASD`, `Shift`, `Q/E`/Pfeile, `Leertaste`/`F`, `T`, `R`, `1/2/3`).
- **Dynamischer Smartphone-Twin-Stick-Controller (`/controller`)**:
  - **Floating-Multitouch-Sticks**: Linker Stick mit **Auto-Sprint** am Außenrand, rechter Stick zum freien Umsehen/Zielen.
  - **Kontextabhängiger Haupt-Aktionsbutton** (Tap & Gedrückthalten): wechselt automatisch zwischen *Fällen*, *Abbauen*, *Sammeln*, *Plündern*, *Heilen* (Wiederbelebung) und *Schlagen*.
  - **Fackel**, **Essen**, **Bau-Menü** (*Lagerfeuer*, *Palisade*, *Holzhütte*), **Live-Telemetrie** & **Haptik-Vibration**.
- **Lokale 3D-Engine & Prozedurale `.glb`-Modelle**:
  - Three.js (`three.module.min.js`, `three.core.min.js`) und `GLTFLoader` lokal über `/vendor/three/…` & Importmap (kein externes CDN).
  - `npm run generate-models` erzeugt 10 echte glTF-2.0-`.glb`-Dateien in `public/models/` (`pine_tree`, `rock`, `bush`, `survivor`, `cannibal`, `campfire`, `barricade`, `cabin`, `crate`, `plane_wreck`) — inkl. automatischem prozeduralem Three.js-Fallback im Client.
- **Authoritative Survival-Simulation**:
  - Geteilte deterministische Terrain-Höhenfunktion (`shared/terrain.js`) auf Server & Client.
  - Tag / Dämmerung / Nacht / Morgengrauen-Zyklus, Ressourcen, Basisbau, Wärme / Hunger / Ausdauer, nächtliche Gegner mit leuchtenden Augen und kooperative Wiederbelebung.
- **Reine Web-Audio-API-Synthese**:
  - Waldwind (Tag/Nacht), Vögel, Grillen, Feuerknistern, Holzhacken, stürzende Bäume, Steinabbau, Kampf, Fackel, Gegner-Heulen sowie Dämmerungs- und Morgensignale — ohne externe Audiodateien.

---

## Schnellstart (Lokal / LAN)

Voraussetzung: **Node.js >= 20**

```bash
npm ci
npm run generate-models
npm start
```

Öffne danach im Browser (bzw. auf den iPads im selben WLAN):

- **iPad-Display:** `http://localhost:3000` (oder `http://<LAN-IP>:3000`)
- **Controller direkt:** `http://<LAN-IP>:3000/controller?display=IPAD-1`
- **Healthcheck:** `GET /api/health`
- **QR-Endpoint:** `GET /api/qr?display=IPAD-1&room=forest`

Bei Aufruf über `localhost` erkennt `/api/qr` automatisch deine lokale LAN-IP, sodass Smartphones im WLAN den QR-Code direkt scannen können. Hinter einem Reverse Proxy (Render, Nginx, Caddy etc.) werden `trust proxy` (`X-Forwarded-Proto` / `X-Forwarded-Host`) sowie eine optional gesetzte Umgebungsvariable `PUBLIC_URL` automatisch berücksichtigt.

---

## Verifikation

```bash
npm run generate-models
npm run verify
```

Das Verifikationsskript prüft alle 10 glTF-2.0-`.glb`-Dateien (inkl. Three.js-`GLTFLoader`-Parsing), `/api/health`, `/api/qr` (inkl. Reverse-Proxy-Header & `PUBLIC_URL`), lokale `/vendor/three/`-Assets ohne externe CDNs sowie einen vollständigen Multi-iPad + Multi-Smartphone Socket.io-Simulationstest (geteilte Welt, Bewegung auf Terrain-Höhe, Aktionen, Basisbau, Wiederbelebung & Raum-Isolation).

---

## Deployment

### 1. Render (1-Klick-Blueprint via `render.yaml`)

Nutze den direkten Deploy-Link:

https://render.com/deploy?repo=https://github.com/Nicola-Tesla-oss/nightfall-3d-survival

`render.yaml` konfiguriert automatisch:
- `buildCommand: npm ci && npm run generate-models`
- `startCommand: npm start`
- `healthCheckPath: /api/health`

### 2. Docker

```bash
docker build -t nightfall-3d-survival .
docker run -p 3000:3000 -e PUBLIC_URL=https://deine-domain.tld nightfall-3d-survival
```

---

## Projektstruktur

```text
├── server/
│   ├── index.js           # Express, Socket.io, /api/health, /api/qr, /vendor/three
│   ├── gameRoom.js        # Authoritative Survival-Simulation & Demo-Bot-KI
│   └── network.js         # LAN-IP-Erkennung & Reverse-Proxy / PUBLIC_URL-Resolver
├── shared/
│   ├── constants.js       # Gemeinsame Konstanten, Baupläne, Phasen & Sanitizer
│   └── terrain.js         # Geteilte Terrain-Höhen- & Normalenfunktion (Server + Client)
├── scripts/
│   ├── generate-models.mjs # Erzeugt alle 10 Low-Poly glTF-2.0-.glb-Modelle
│   └── verify.mjs          # Automatisiertes End-to-End-Verifikationsskript
├── public/
│   ├── index.html          # iPad 3D-Display (Vogelperspektive & 1–4P WebGL-Splitscreen)
│   ├── controller.html     # Smartphone Twin-Stick-Controller
│   ├── css/                # Display- & Controller-Stylesheets
│   ├── js/                 # Three.js Renderer, GLTFLoader+Fallback, Web-Audio, Controller
│   └── models/             # 10 generierte Low-Poly-.glb-Dateien
├── Dockerfile
└── render.yaml
```
