import {
  BUILD_RECIPES,
  PHASE_LABELS,
  PLAYER_COLORS,
  sanitizeDisplayId,
  sanitizePlayerName,
  sanitizeRoomId,
} from '/shared/constants.js';

const STICK_MAX_RADIUS = 54;
const AUTO_SPRINT_THRESHOLD = 0.78;

function vibrate(pattern) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Graceful no-op on browsers without Vibration API (e.g. iOS Safari)
  }
}

class NightfallControllerApp {
  constructor() {
    const params = new URLSearchParams(window.location.search);
    this.displayId = sanitizeDisplayId(params.get('display') || 'IPAD-1');
    this.roomId = sanitizeRoomId(params.get('room') || 'forest');

    this.selectedColor = PLAYER_COLORS[Math.floor(Math.random() * PLAYER_COLORS.length)];
    this.socket = null;
    this.playerId = null;
    this.latestPlayer = null;

    // Independent multitouch stick state
    this.leftStick = {
      pointerId: null,
      originX: 0,
      originY: 0,
      dx: 0,
      dy: 0,
      sprint: false,
    };
    this.rightStick = {
      pointerId: null,
      originX: 0,
      originY: 0,
      dx: 0,
      dy: 0,
    };
    this.actionHeld = false;
    this._toastTimer = null;
    this._inputSendTimer = null;

    this._initJoinScreen();
    this._bindSticks();
    this._bindActions();
  }

  _initJoinScreen() {
    document.getElementById('join-display-id').textContent = this.displayId;
    document.getElementById('join-room-id').textContent = this.roomId;

    const savedName = localStorage.getItem('nightfall_player_name') || '';
    const nameInput = document.getElementById('player-name-input');
    if (savedName) nameInput.value = savedName;

    const swatchesEl = document.getElementById('color-swatches');
    swatchesEl.innerHTML = '';
    for (const hex of PLAYER_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `swatch-btn${hex === this.selectedColor ? ' selected' : ''}`;
      btn.style.backgroundColor = hex;
      btn.setAttribute('aria-label', `Farbe ${hex}`);
      btn.addEventListener('click', () => {
        this.selectedColor = hex;
        swatchesEl.querySelectorAll('.swatch-btn').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        vibrate(12);
      });
      swatchesEl.appendChild(btn);
    }

    document.getElementById('join-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = sanitizePlayerName(nameInput.value, 'Überlebender');
      localStorage.setItem('nightfall_player_name', name);
      vibrate([18, 20, 28]);
      this._connectAndJoin(name);
    });
  }

  _connectAndJoin(name) {
    const submitBtn = document.getElementById('btn-join-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Verbinde…';

    this.socket = window.io();

    this.socket.on('connect', () => {
      this.socket.emit(
        'controller:join',
        {
          displayId: this.displayId,
          room: this.roomId,
          name,
          color: this.selectedColor,
        },
        (res) => {
          if (!res?.ok) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Erneut versuchen';
            return;
          }
          this.playerId = res.playerId;
          this.latestPlayer = res.player;
          const joinEl = document.getElementById('join-screen');
          const deckEl = document.getElementById('controller-deck');
          joinEl.classList.add('hidden');
          joinEl.hidden = true;
          deckEl.classList.remove('hidden');
          deckEl.hidden = false;
          document.getElementById('tele-dot').style.background = res.player.color;
          document.getElementById('tele-name').textContent = res.player.name;
          this._renderTelemetry({
            dayNumber: 1,
            phase: 'day',
            player: res.player,
            downedAllies: [],
            events: [],
          });
          this._startInputLoop();
        }
      );
    });

    this.socket.on('controller:telemetry', (data) => {
      this._renderTelemetry(data);
    });

    this.socket.on('disconnect', () => {
      this._showToast('Verbindung unterbrochen — verbinde neu…');
    });
  }

  _startInputLoop() {
    if (this._inputSendTimer) clearInterval(this._inputSendTimer);
    this._inputSendTimer = setInterval(() => {
      if (!this.socket?.connected || !this.playerId) return;
      this.socket.emit('player:input', {
        moveX: Number(this.leftStick.dx.toFixed(3)),
        moveY: Number((-this.leftStick.dy).toFixed(3)), // screen up = +forward
        lookX: Number(this.rightStick.dx.toFixed(3)),
        lookY: Number(this.rightStick.dy.toFixed(3)),
        sprint: this.leftStick.sprint,
        actionHeld: this.actionHeld,
      });
    }, 45);
  }

  /* ==========================================================================
   * FLOATING MULTITOUCH TWIN STICKS (VISIBLE AT REST, FLOAT TO THUMB ON TOUCH)
   * ========================================================================== */
  _bindSticks() {
    const clampOrigin = (val, size, pad = 74) => {
      if (size <= pad * 2) return size / 2;
      return Math.max(pad, Math.min(size - pad, val));
    };

    // LEFT FLOATING STICK: Movement + Outer-Rim Auto-Sprint
    const leftZone = document.getElementById('zone-left');
    const leftBase = document.getElementById('stick-left-base');
    const leftKnob = document.getElementById('stick-left-knob');

    leftZone.addEventListener('pointerdown', (e) => {
      if (this.leftStick.pointerId !== null) return;
      e.preventDefault();
      leftZone.setPointerCapture(e.pointerId);
      const rect = leftZone.getBoundingClientRect();
      this.leftStick.pointerId = e.pointerId;
      this.leftStick.originX = clampOrigin(e.clientX - rect.left, rect.width);
      this.leftStick.originY = clampOrigin(e.clientY - rect.top, rect.height);
      this.leftStick.dx = 0;
      this.leftStick.dy = 0;
      this.leftStick.sprint = false;

      leftBase.classList.add('active');
      leftBase.classList.remove('sprinting');
      leftBase.style.left = `${this.leftStick.originX}px`;
      leftBase.style.top = `${this.leftStick.originY}px`;
      leftKnob.style.transform = 'translate(0px, 0px)';
    });

    leftZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.leftStick.pointerId) return;
      e.preventDefault();
      const rect = leftZone.getBoundingClientRect();
      const rawX = e.clientX - rect.left - this.leftStick.originX;
      const rawY = e.clientY - rect.top - this.leftStick.originY;
      const dist = Math.hypot(rawX, rawY);
      const clamped = Math.min(STICK_MAX_RADIUS, dist);
      const angle = Math.atan2(rawY, rawX);
      const kx = Math.cos(angle) * clamped;
      const ky = Math.sin(angle) * clamped;

      this.leftStick.dx = kx / STICK_MAX_RADIUS;
      this.leftStick.dy = ky / STICK_MAX_RADIUS;
      const normMag = clamped / STICK_MAX_RADIUS;
      const nowSprint = normMag >= AUTO_SPRINT_THRESHOLD;
      if (nowSprint && !this.leftStick.sprint) {
        vibrate(14);
      }
      this.leftStick.sprint = nowSprint;

      leftKnob.style.transform = `translate(${kx}px, ${ky}px)`;
      leftBase.classList.toggle('sprinting', nowSprint);
    });

    const endLeft = (e) => {
      if (e.pointerId !== this.leftStick.pointerId) return;
      this.leftStick.pointerId = null;
      this.leftStick.dx = 0;
      this.leftStick.dy = 0;
      this.leftStick.sprint = false;
      leftBase.classList.remove('active', 'sprinting');
      leftBase.style.left = '';
      leftBase.style.top = '';
      leftKnob.style.transform = 'translate(0px, 0px)';
    };
    leftZone.addEventListener('pointerup', endLeft);
    leftZone.addEventListener('pointercancel', endLeft);

    // RIGHT FLOATING STICK: Free Camera Look / Aim
    const rightZone = document.getElementById('zone-right');
    const rightBase = document.getElementById('stick-right-base');
    const rightKnob = document.getElementById('stick-right-knob');

    rightZone.addEventListener('pointerdown', (e) => {
      if (this.rightStick.pointerId !== null) return;
      e.preventDefault();
      rightZone.setPointerCapture(e.pointerId);
      const rect = rightZone.getBoundingClientRect();
      this.rightStick.pointerId = e.pointerId;
      this.rightStick.originX = clampOrigin(e.clientX - rect.left, rect.width);
      this.rightStick.originY = clampOrigin(e.clientY - rect.top, rect.height);
      this.rightStick.dx = 0;
      this.rightStick.dy = 0;

      rightBase.classList.add('active');
      rightBase.style.left = `${this.rightStick.originX}px`;
      rightBase.style.top = `${this.rightStick.originY}px`;
      rightKnob.style.transform = 'translate(0px, 0px)';
    });

    rightZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.rightStick.pointerId) return;
      e.preventDefault();
      const rect = rightZone.getBoundingClientRect();
      const rawX = e.clientX - rect.left - this.rightStick.originX;
      const rawY = e.clientY - rect.top - this.rightStick.originY;
      const dist = Math.hypot(rawX, rawY);
      const clamped = Math.min(STICK_MAX_RADIUS, dist);
      const angle = Math.atan2(rawY, rawX);
      const kx = Math.cos(angle) * clamped;
      const ky = Math.sin(angle) * clamped;

      this.rightStick.dx = kx / STICK_MAX_RADIUS;
      this.rightStick.dy = ky / STICK_MAX_RADIUS;
      rightKnob.style.transform = `translate(${kx}px, ${ky}px)`;
    });

    const endRight = (e) => {
      if (e.pointerId !== this.rightStick.pointerId) return;
      this.rightStick.pointerId = null;
      this.rightStick.dx = 0;
      this.rightStick.dy = 0;
      rightBase.classList.remove('active');
      rightBase.style.left = '';
      rightBase.style.top = '';
      rightKnob.style.transform = 'translate(0px, 0px)';
    };
    rightZone.addEventListener('pointerup', endRight);
    rightZone.addEventListener('pointercancel', endRight);
  }

  /* ==========================================================================
   * CONTEXT ACTION (TAP & HOLD), TORCH, EAT, BUILD MENU
   * ========================================================================== */
  _bindActions() {
    const mainBtn = document.getElementById('btn-main-action');

    mainBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      mainBtn.setPointerCapture(e.pointerId);
      this.actionHeld = true;
      mainBtn.classList.add('held');
      vibrate(18);
      this.socket?.emit('player:action');
    });

    const releaseMain = (e) => {
      e.stopPropagation();
      this.actionHeld = false;
      mainBtn.classList.remove('held');
    };
    mainBtn.addEventListener('pointerup', releaseMain);
    mainBtn.addEventListener('pointercancel', releaseMain);

    document.getElementById('btn-torch').addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    document.getElementById('btn-torch').addEventListener('click', (e) => {
      e.stopPropagation();
      vibrate(20);
      this.socket?.emit('player:torch', {}, (res) => {
        if (res && !res.ok && res.reason) {
          this._showToast(res.reason);
        }
      });
    });

    document.getElementById('btn-eat').addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    document.getElementById('btn-eat').addEventListener('click', (e) => {
      e.stopPropagation();
      this.socket?.emit('player:eat', {}, (res) => {
        if (res?.ok) {
          vibrate([15, 25, 15]);
          this._showToast('Beeren gegessen (+Hunger, +HP)');
        } else if (res?.reason) {
          this._showToast(res.reason);
        }
      });
    });

    const buildModal = document.getElementById('build-modal');
    const setBuildModalOpen = (open) => {
      buildModal.classList.toggle('hidden', !open);
      buildModal.hidden = !open;
    };
    document.getElementById('btn-build-open').addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    document.getElementById('btn-build-open').addEventListener('click', (e) => {
      e.stopPropagation();
      this._renderBuildCards();
      setBuildModalOpen(true);
      vibrate(15);
    });

    document.getElementById('btn-build-close').addEventListener('click', () => {
      setBuildModalOpen(false);
    });
    buildModal.addEventListener('click', (e) => {
      if (e.target === buildModal) setBuildModalOpen(false);
    });
  }

  _renderBuildCards() {
    const grid = document.getElementById('build-grid');
    const inv = this.latestPlayer?.inventory || { wood: 0, stone: 0 };
    grid.innerHTML = '';

    for (const recipe of Object.values(BUILD_RECIPES)) {
      const canAfford = inv.wood >= recipe.cost.wood && inv.stone >= recipe.cost.stone;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `build-card${canAfford ? ' affordable' : ''}`;
      card.disabled = !canAfford;
      card.innerHTML = `
        <strong>${recipe.name}</strong>
        <p>${recipe.description}</p>
        <span class="build-cost">${recipe.cost.wood} Holz${recipe.cost.stone > 0 ? ` • ${recipe.cost.stone} Stein` : ''}</span>
      `;
      card.addEventListener('click', () => {
        this.socket?.emit('player:build', { type: recipe.id }, (res) => {
          if (res?.ok) {
            vibrate([25, 25, 45]);
            const modal = document.getElementById('build-modal');
            modal.classList.add('hidden');
            modal.hidden = true;
            this._showToast(`${recipe.name} gebaut!`);
          } else {
            vibrate([45, 30, 45]);
            this._showToast(res?.reason || 'Bauen nicht möglich');
          }
        });
      });
      grid.appendChild(card);
    }
  }

  /* ==========================================================================
   * LIVE TELEMETRY & HAPTIC EVENTS
   * ========================================================================== */
  _renderTelemetry(data) {
    const p = data.player;
    if (!p) return;
    this.latestPlayer = p;

    const phaseText = PHASE_LABELS[data.phase] || data.phase;
    document.getElementById('tele-phase').textContent =
      `Tag ${data.dayNumber} • ${phaseText}${data.enemyCount > 0 ? ` • ${data.enemyCount} Gegner` : ''}`;

    document.getElementById('val-hp').textContent = p.hp;
    document.getElementById('bar-hp').style.width = `${p.hp}%`;
    document.getElementById('val-warmth').textContent = p.warmth;
    document.getElementById('bar-warmth').style.width = `${p.warmth}%`;
    document.getElementById('val-hunger').textContent = p.hunger;
    document.getElementById('bar-hunger').style.width = `${p.hunger}%`;
    document.getElementById('val-stamina').textContent = p.stamina;
    document.getElementById('bar-stamina').style.width = `${p.stamina}%`;

    document.getElementById('inv-wood').textContent = p.inventory.wood;
    document.getElementById('inv-stone').textContent = p.inventory.stone;
    document.getElementById('inv-berries').textContent = p.inventory.berries;

    // Secondary buttons live labels
    const torchBtn = document.getElementById('btn-torch');
    torchBtn.classList.toggle('active', Boolean(p.torchOn));
    document.getElementById('torch-sub').textContent = p.torchOn ? `An (${p.torchFuel}%)` : `Aus (${p.torchFuel}%)`;
    document.getElementById('eat-sub').textContent = `${p.inventory.berries} Beeren`;

    // Context-sensitive Main Action button
    const ctx = p.contextAction || { label: 'Schlagen', tone: 'crimson', targetLabel: null, progress: 0 };
    const mainBtn = document.getElementById('btn-main-action');
    mainBtn.className = `main-action-btn tone-${ctx.tone || 'crimson'}${this.actionHeld ? ' held' : ''}`;
    document.getElementById('action-label').textContent = ctx.label;
    document.getElementById('action-target').textContent = ctx.targetLabel || 'Halten';
    document.getElementById('action-progress-bar').style.height = `${Math.round((ctx.progress || 0) * 100)}%`;

    // Downed State & Teammate SOS
    const downedOverlay = document.getElementById('downed-overlay');
    if (p.status === 'downed') {
      downedOverlay.classList.remove('hidden');
      downedOverlay.hidden = false;
      const revPct = Math.round((p.reviveProgress || 0) * 100);
      document.getElementById('downed-message').textContent =
        revPct > 0
          ? `Teamkollege heilt dich… ${revPct}%`
          : `Not-Respawn in ${p.downedTimer}s — Teamkollege kann dich heilen.`;
      document.getElementById('downed-progress-fill').style.width = `${revPct}%`;
    } else {
      downedOverlay.classList.add('hidden');
      downedOverlay.hidden = true;
    }

    const otherDowned = (data.downedAllies || []).filter((a) => a.id !== p.id);
    const sosEl = document.getElementById('sos-alert');
    if (otherDowned.length > 0 && p.status === 'alive') {
      sosEl.classList.remove('hidden');
      sosEl.hidden = false;
      sosEl.textContent = `SOS: ${otherDowned[0].name} ist am Boden! (${otherDowned[0].timer}s)`;
    } else {
      sosEl.classList.add('hidden');
      sosEl.hidden = true;
    }

    // Refresh open build modal affordability live
    if (!document.getElementById('build-modal').classList.contains('hidden')) {
      this._renderBuildCards();
    }

    // Haptic feedback & event toasts
    for (const ev of data.events || []) {
      this._handleEventHaptics(ev);
    }
  }

  _handleEventHaptics(ev) {
    switch (ev.type) {
      case 'wood_chop':
      case 'stone_mine':
      case 'forage':
        vibrate(20);
        break;
      case 'tree_fall':
        vibrate([35, 25, 65]);
        this._showToast('Baum gefällt! (+4 Holz)');
        break;
      case 'crate_loot':
        vibrate([20, 20, 40]);
        this._showToast('Frachtkiste geplündert!');
        break;
      case 'combat_hit':
        vibrate([28, 18, 35]);
        break;
      case 'enemy_killed':
        vibrate([45, 25, 55]);
        this._showToast('Angreifer besiegt!');
        break;
      case 'player_hurt':
        if (ev.playerId === this.playerId) {
          vibrate([75, 35, 75]);
        }
        break;
      case 'player_downed':
        if (ev.playerId === this.playerId) {
          vibrate([120, 50, 120, 50, 180]);
        } else {
          vibrate([60, 40, 60]);
          this._showToast(`SOS: ${ev.name} braucht Hilfe!`);
        }
        break;
      case 'revive_complete':
        vibrate([25, 25, 50]);
        this._showToast(`${ev.targetName} wurde gerettet!`);
        break;
      case 'phase_change':
        if (ev.phase === 'night') {
          vibrate([90, 45, 110]);
          this._showToast('Die Nacht ist da — bleib am Feuer!');
        } else if (ev.phase === 'dawn') {
          vibrate([25, 30, 35]);
          this._showToast('Der Morgen graut — Nacht überlebt!');
        }
        break;
      default:
        break;
    }
  }

  _showToast(msg) {
    const el = document.getElementById('ctrl-toast');
    el.textContent = msg;
    el.classList.add('visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      el.classList.remove('visible');
    }, 2600);
  }
}

new NightfallControllerApp();
