/**
 * Borgor Hold'em Poker UI Controller
 * Manages wallet sync, Web Audio SFX, Zynga-style animations, timers, pre-actions,
 * all-in runouts, confetti, hand history, and table lifecycle.
 */
(function () {
  'use strict';

  const {
    SUIT_SYMBOLS,
    evaluate7Cards,
    getHandStrength,
    PokerTableState
  } = window.PokerEngine;

  const {
    createDefaultBotLineup,
    decideBotAction
  } = window.PokerBots;

  const STAKE_TIERS = [
    { id: 'micro', name: 'Micro Lounge', sb: 10, bb: 20, minBuyIn: 400, maxBuyIn: 2000 },
    { id: 'club', name: 'Downtown Club', sb: 50, bb: 100, minBuyIn: 2000, maxBuyIn: 10000 },
    { id: 'high', name: 'High Roller Suite', sb: 250, bb: 500, minBuyIn: 10000, maxBuyIn: 50000 },
    { id: 'vip', name: 'VIP Whale Pit', sb: 1000, bb: 2000, minBuyIn: 40000, maxBuyIn: 200000 }
  ];

  const HAND_RANKINGS_DATA = [
    { name: 'Royal Flush', desc: 'A-K-Q-J-10 of the same suit', ex: 'A♠ K♠ Q♠ J♠ 10♠' },
    { name: 'Straight Flush', desc: 'Five consecutive cards, same suit', ex: '9♥ 8♥ 7♥ 6♥ 5♥' },
    { name: 'Four of a Kind', desc: 'Four cards of matching rank', ex: 'Q♠ Q♥ Q♦ Q♣ A♠' },
    { name: 'Full House', desc: 'Three of a kind plus a pair', ex: 'K♠ K♥ K♦ 9♣ 9♦' },
    { name: 'Flush', desc: 'Any five cards of the same suit', ex: 'A♦ J♦ 8♦ 5♦ 2♦' },
    { name: 'Straight', desc: 'Five consecutive ranks, mixed suits', ex: '10♠ 9♦ 8♣ 7♥ 6♠' },
    { name: 'Three of a Kind', desc: 'Three cards of the same rank', ex: 'J♠ J♥ J♦ A♣ 7♠' },
    { name: 'Two Pair', desc: 'Two distinct pairs + kicker', ex: 'A♠ A♥ 10♦ 10♣ K♠' },
    { name: 'One Pair', desc: 'Two cards of the same rank', ex: 'Q♥ Q♣ A♠ 9♦ 4♣' },
    { name: 'High Card', desc: 'Highest single card plays', ex: 'A♠ K♦ 9♣ 6♥ 2♠' }
  ];

  /* ================= PERSISTENT COOKIE & WALLET SYNC ================= */
  function setCookie(name, value, days = 365) {
    const expires = new Date(Date.now() + days * 86400000).toUTCString();
    document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax`;
  }

  function getCookie(name) {
    const prefix = encodeURIComponent(name) + '=';
    const parts = document.cookie.split(';');
    for (let i = 0; i < parts.length; i++) {
      const c = parts[i].trim();
      if (c.indexOf(prefix) === 0) return decodeURIComponent(c.substring(prefix.length));
    }
    return null;
  }

  const WalletSync = {
    getBalance() {
      const lsSlot = localStorage.getItem('borgor_slots_balance');
      const lsJtrash = localStorage.getItem('jtrash_wallet_balance');
      const ckSlot = getCookie('borgor_slots_balance');
      const ckJtrash = getCookie('jtrash_wallet_balance');
      const raw = lsSlot ?? ckSlot ?? lsJtrash ?? ckJtrash ?? '10000';
      const parsed = parseInt(raw, 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 10000;
    },
    setBalance(amount) {
      const clean = Math.max(0, Math.floor(amount));
      localStorage.setItem('borgor_slots_balance', String(clean));
      localStorage.setItem('jtrash_wallet_balance', String(clean));
      setCookie('borgor_slots_balance', String(clean), 365);
      setCookie('jtrash_wallet_balance', String(clean), 365);
      return clean;
    },
    add(amount) {
      return this.setBalance(this.getBalance() + amount);
    },
    deduct(amount) {
      const cur = this.getBalance();
      if (cur < amount) return false;
      this.setBalance(cur - amount);
      return true;
    },
    getUserName() {
      return getCookie('jtrash_username') || localStorage.getItem('jtrash_username') || 'You';
    },
    getAyudaRemainingMs() {
      const COOLDOWN = 60 * 60 * 1000;
      const last = parseInt(
        localStorage.getItem('arcade_last_ayuda_timestamp') ||
        localStorage.getItem('jtrash_last_ayuda_timestamp') ||
        '0',
        10
      );
      return Math.max(0, COOLDOWN - (Date.now() - last));
    },
    claimAyuda() {
      const rem = this.getAyudaRemainingMs();
      if (rem > 0) return { success: false, remainingMs: rem };
      const now = String(Date.now());
      localStorage.setItem('arcade_last_ayuda_timestamp', now);
      localStorage.setItem('jtrash_last_ayuda_timestamp', now);
      const bal = this.add(2000);
      return { success: true, balance: bal };
    },
    getActiveTableStack() {
      const v = parseInt(localStorage.getItem('poker_active_table_stack') || '0', 10);
      return Number.isFinite(v) && v > 0 ? v : 0;
    },
    setActiveTableStack(amount) {
      const clean = Math.max(0, Math.floor(amount));
      if (clean > 0) {
        localStorage.setItem('poker_active_table_stack', String(clean));
      } else {
        localStorage.removeItem('poker_active_table_stack');
      }
    }
  };

  /* ================= PROCEDURAL WEB AUDIO SFX ================= */
  class PokerAudio {
    constructor() {
      this.ctx = null;
      this.muted = localStorage.getItem('poker_muted') === '1';
    }
    _ensureCtx() {
      if (this.muted) return null;
      if (!this.ctx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        this.ctx = new Ctx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }
    toggleMute() {
      this.muted = !this.muted;
      localStorage.setItem('poker_muted', this.muted ? '1' : '0');
      return this.muted;
    }
    _tone(freq, dur, type = 'sine', gainVal = 0.08, delay = 0) {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      g.gain.setValueAtTime(gainVal, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }
    shuffle() {
      for (let i = 0; i < 6; i++) {
        this._tone(180 + i * 28, 0.045, 'triangle', 0.04, i * 0.04);
      }
    }
    deal() {
      this._tone(520, 0.06, 'triangle', 0.05);
      this._tone(240, 0.04, 'sine', 0.03, 0.015);
    }
    flip() {
      this._tone(660, 0.07, 'sine', 0.05);
      this._tone(880, 0.05, 'triangle', 0.04, 0.02);
    }
    chip() {
      this._tone(1680, 0.045, 'sine', 0.06);
      this._tone(2350, 0.04, 'triangle', 0.04, 0.02);
    }
    check() {
      this._tone(210, 0.05, 'sine', 0.07);
      this._tone(230, 0.05, 'sine', 0.07, 0.09);
    }
    fold() {
      this._tone(300, 0.08, 'sine', 0.045);
      this._tone(180, 0.10, 'sine', 0.03, 0.04);
    }
    allIn() {
      this._tone(440, 0.12, 'triangle', 0.07);
      this._tone(554, 0.12, 'triangle', 0.07, 0.08);
      this._tone(659, 0.18, 'triangle', 0.08, 0.16);
    }
    tick() {
      this._tone(960, 0.04, 'square', 0.025);
    }
    win() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
        this._tone(f, 0.22, 'triangle', 0.08, idx * 0.075);
      });
    }
  }

  /* ================= CONFETTI ENGINE ================= */
  function launchConfetti() {
    const canvas = document.getElementById('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#fde047', '#10b981', '#38bdf8', '#f472b6', '#fb923c'];
    const particles = Array.from({ length: 70 }, () => ({
      x: canvas.width * (0.25 + Math.random() * 0.5),
      y: canvas.height * 0.42,
      vx: (Math.random() - 0.5) * 11,
      vy: -Math.random() * 10 - 3,
      size: 5 + Math.random() * 5,
      color: colors[Math.floor(Math.random() * colors.length)],
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.2,
      life: 1
    }));

    function frame() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let alive = false;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.28;
        p.rot += p.vrot;
        p.life -= 0.015;
        if (p.life > 0 && p.y < canvas.height + 20) {
          alive = true;
          ctx.save();
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
          ctx.restore();
        }
      }
      if (alive) requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    requestAnimationFrame(frame);
  }

  /* ================= UI STATE & CONTROLLER ================= */
  const audio = new PokerAudio();

  const state = {
    selectedTier: STAKE_TIERS[0],
    buyInAmount: 1000,
    isSeated: false,
    fastMode: localStorage.getItem('poker_fast_mode') === '1',
    fourColor: localStorage.getItem('poker_four_color') === '1',
    autoTopUpBots: true,
    table: null,
    botTimerId: null,
    nextHandTimerId: null,
    heroTurnTimerId: null,
    heroTurnDeadline: 0,
    lastTickSecond: -1,
    preAction: null, // 'check_fold' | 'auto_check' | 'call_any' | null
    prevBoardCount: 0,
    prevHeroCardCount: 0,
    handHistory: []
  };

  // Reconcile any leftover table stack from an abrupt reload
  const leftoverStack = WalletSync.getActiveTableStack();
  if (leftoverStack > 0) {
    WalletSync.add(leftoverStack);
    WalletSync.setActiveTableStack(0);
  }

  const el = {
    app: document.getElementById('poker-app'),
    walletBal: document.getElementById('wallet-balance-val'),
    stakesBadge: document.getElementById('stakes-badge'),
    btnAyuda: document.getElementById('btn-ayuda'),
    btnSpeed: document.getElementById('btn-speed'),
    btn4Color: document.getElementById('btn-4color'),
    btnMute: document.getElementById('btn-mute'),
    btnRankings: document.getElementById('btn-rankings'),
    btnHistory: document.getElementById('btn-history'),
    btnLeave: document.getElementById('btn-leave-table'),
    btnBackArcade: document.getElementById('btn-back-arcade'),
    potAmount: document.getElementById('pot-amount'),
    sidePotsRow: document.getElementById('side-pots-row'),
    communityRow: document.getElementById('community-row'),
    statusBanner: document.getElementById('table-status-banner'),
    strengthPct: document.getElementById('strength-pct'),
    strengthFill: document.getElementById('strength-bar-fill'),
    strengthLabel: document.getElementById('strength-label'),
    strengthDraw: document.getElementById('strength-draw'),
    raiseControls: document.getElementById('raise-controls'),
    raiseSlider: document.getElementById('raise-slider'),
    raiseReadout: document.getElementById('raise-readout'),
    btnPresetMin: document.getElementById('btn-preset-min'),
    btnPresetHalf: document.getElementById('btn-preset-half'),
    btnPresetPot: document.getElementById('btn-preset-pot'),
    btnPresetAllIn: document.getElementById('btn-preset-allin'),
    btnStepMinus: document.getElementById('btn-step-minus'),
    btnStepPlus: document.getElementById('btn-step-plus'),
    btnFold: document.getElementById('btn-fold'),
    btnCall: document.getElementById('btn-call'),
    btnRaise: document.getElementById('btn-raise'),
    btnNextHand: document.getElementById('btn-next-hand'),
    btnRebuyAction: document.getElementById('btn-rebuy-action'),
    preActionsRow: document.getElementById('pre-actions-row'),
    preCheckFold: document.getElementById('pre-check-fold'),
    preAutoCheck: document.getElementById('pre-auto-check'),
    preCallAny: document.getElementById('pre-call-any'),
    modalBuyIn: document.getElementById('modal-buyin'),
    btnCloseBuyIn: document.getElementById('btn-close-buyin'),
    stakesGrid: document.getElementById('stakes-grid'),
    buyinWalletVal: document.getElementById('buyin-wallet-val'),
    buyinAmountVal: document.getElementById('buyin-amount-val'),
    buyinSlider: document.getElementById('buyin-slider'),
    chkAutoTopUp: document.getElementById('chk-auto-topup'),
    btnBuyinAyuda: document.getElementById('btn-buyin-ayuda'),
    btnSitPlay: document.getElementById('btn-sit-play'),
    modalRankings: document.getElementById('modal-rankings'),
    rankingsList: document.getElementById('rankings-list'),
    modalRebuy: document.getElementById('modal-rebuy'),
    rebuyWalletVal: document.getElementById('rebuy-wallet-val'),
    rebuyAmountVal: document.getElementById('rebuy-amount-val'),
    rebuySlider: document.getElementById('rebuy-slider'),
    btnRebuyAyuda: document.getElementById('btn-rebuy-ayuda'),
    btnConfirmRebuy: document.getElementById('btn-confirm-rebuy'),
    btnRebuyLeave: document.getElementById('btn-rebuy-leave'),
    historyDrawer: document.getElementById('history-drawer'),
    historyList: document.getElementById('history-list'),
    toastBanner: document.getElementById('toast-banner')
  };

  let toastTimer = null;
  function showToast(msg) {
    el.toastBanner.textContent = msg;
    el.toastBanner.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toastBanner.style.display = 'none';
    }, 2400);
  }

  function clearAllTimers() {
    clearTimeout(state.botTimerId);
    clearTimeout(state.nextHandTimerId);
    clearInterval(state.heroTurnTimerId);
    state.botTimerId = null;
    state.nextHandTimerId = null;
    state.heroTurnTimerId = null;
  }

  function updateTopBarUI() {
    const bal = WalletSync.getBalance();
    el.walletBal.textContent = bal.toLocaleString();
    el.buyinWalletVal.textContent = bal.toLocaleString();
    el.rebuyWalletVal.textContent = bal.toLocaleString();

    el.stakesBadge.textContent = `${state.selectedTier.sb.toLocaleString()}/${state.selectedTier.bb.toLocaleString()}`;
    el.btnSpeed.textContent = state.fastMode ? '⚡ Fast: ON' : '⚡ Fast: OFF';
    el.btnSpeed.classList.toggle('active', state.fastMode);

    el.btn4Color.classList.toggle('active', state.fourColor);
    el.app.classList.toggle('four-color-deck', state.fourColor);

    el.btnMute.textContent = audio.muted ? '🔇 Muted' : '🔊 Sound';
    el.btnMute.classList.toggle('active', !audio.muted);

    const rem = WalletSync.getAyudaRemainingMs();
    if (rem > 0) {
      const m = Math.floor(rem / 60000);
      const s = Math.floor((rem % 60000) / 1000);
      const txt = `⏳ ${m}m ${s}s`;
      el.btnAyuda.textContent = txt;
      el.btnBuyinAyuda.textContent = txt;
      el.btnRebuyAyuda.textContent = txt;
    } else {
      el.btnAyuda.textContent = '🎁 Ayuda';
      el.btnBuyinAyuda.textContent = '🎁 Claim Ayuda (+2,000)';
      el.btnRebuyAyuda.textContent = '🎁 Ayuda (+2,000)';
    }
  }

  function handleClaimAyuda() {
    const res = WalletSync.claimAyuda();
    if (res.success) {
      audio.win();
      showToast('Claimed +2,000 free Ayuda coins!');
      updateTopBarUI();
      refreshBuyInModalControls();
    } else {
      const m = Math.ceil(res.remainingMs / 60000);
      showToast(`Ayuda cooldown active (${m}m left)`);
    }
  }

  /* ================= BUY-IN & STAKE MODAL ================= */
  function renderStakeCards() {
    const bal = WalletSync.getBalance();
    el.stakesGrid.innerHTML = STAKE_TIERS.map(tier => {
      const selected = tier.id === state.selectedTier.id;
      const affordable = bal >= tier.minBuyIn;
      return `
        <button type="button" class="stake-tier-card ${selected ? 'selected' : ''} ${affordable ? '' : 'disabled'}" data-tier="${tier.id}">
          <div class="stake-name">${tier.name}</div>
          <div class="stake-blinds">Blinds ${tier.sb.toLocaleString()} / ${tier.bb.toLocaleString()}</div>
          <div class="stake-range">Buy-in: ${tier.minBuyIn.toLocaleString()} – ${tier.maxBuyIn.toLocaleString()}</div>
        </button>
      `;
    }).join('');

    el.stakesGrid.querySelectorAll('.stake-tier-card').forEach(btn => {
      btn.onclick = () => {
        const t = STAKE_TIERS.find(x => x.id === btn.dataset.tier);
        if (!t) return;
        state.selectedTier = t;
        renderStakeCards();
        refreshBuyInModalControls();
      };
    });
  }

  function refreshBuyInModalControls() {
    const bal = WalletSync.getBalance();
    const tier = state.selectedTier;
    const minVal = tier.minBuyIn;
    const maxVal = Math.max(minVal, Math.min(tier.maxBuyIn, bal));

    el.buyinSlider.min = String(minVal);
    el.buyinSlider.max = String(maxVal);
    el.buyinSlider.step = String(tier.bb);

    let defaultVal = Math.min(maxVal, Math.max(minVal, Math.round((tier.minBuyIn + tier.maxBuyIn) / 2)));
    if (state.buyInAmount >= minVal && state.buyInAmount <= maxVal) {
      defaultVal = state.buyInAmount;
    }
    state.buyInAmount = defaultVal;
    el.buyinSlider.value = String(defaultVal);
    el.buyinAmountVal.textContent = defaultVal.toLocaleString();

    const canSit = bal >= minVal;
    el.btnSitPlay.disabled = !canSit;
    el.btnSitPlay.textContent = canSit
      ? `Sit & Play (${defaultVal.toLocaleString()})`
      : `Need ${minVal.toLocaleString()} Chips`;
  }

  function sitAndPlay() {
    const tier = state.selectedTier;
    const buyIn = Math.floor(Number(el.buyinSlider.value) || tier.minBuyIn);
    if (WalletSync.getBalance() < buyIn || buyIn < tier.minBuyIn) {
      showToast('Not enough wallet chips for this buy-in. Claim Ayuda or pick lower stakes!');
      return;
    }

    if (state.isSeated) {
      cashOutTableStack(false);
    }

    WalletSync.deduct(buyIn);
    WalletSync.setActiveTableStack(buyIn);
    state.autoTopUpBots = el.chkAutoTopUp.checked;
    state.isSeated = true;

    const table = new PokerTableState({
      smallBlind: tier.sb,
      bigBlind: tier.bb,
      minBuyIn: tier.minBuyIn,
      maxBuyIn: tier.maxBuyIn,
      autoRebuyBots: state.autoTopUpBots
    });

    table.configureSeat(0, {
      id: 'hero',
      name: WalletSync.getUserName(),
      isHuman: true,
      avatar: '😎',
      chips: buyIn,
      sittingOut: false
    });

    const midBuyIn = Math.round((tier.minBuyIn + tier.maxBuyIn) / 2);
    const bots = createDefaultBotLineup(midBuyIn);
    bots.forEach(b => table.configureSeat(b.seatIndex, b));

    state.table = table;
    el.modalBuyIn.classList.remove('open');
    el.btnCloseBuyIn.style.display = 'inline-flex';
    updateTopBarUI();
    startNewHand();
  }

  function cashOutTableStack(showModal = true) {
    clearAllTimers();
    if (state.table && state.isSeated) {
      const heroChips = state.table.seats[0].chips;
      if (heroChips > 0) {
        WalletSync.add(heroChips);
      }
      state.table.seats[0].chips = 0;
    }
    WalletSync.setActiveTableStack(0);
    state.isSeated = false;
    state.preAction = null;
    updateTopBarUI();
    if (showModal) {
      renderStakeCards();
      refreshBuyInModalControls();
      el.btnCloseBuyIn.style.display = 'none';
      el.modalBuyIn.classList.add('open');
    }
  }

  /* ================= CARD RENDERING & ANIMATIONS ================= */
  function createCardHTML(card, { mini = false, hero = false, hidden = false, animate = false, highlight = false, dim = false } = {}) {
    if (hidden || !card) {
      return `<div class="poker-card card-back ${mini ? 'mini' : ''} ${hero ? 'hero-card' : ''} ${animate ? 'card-enter' : ''}"></div>`;
    }
    const classes = [
      'poker-card',
      `suit-${card.suit}`,
      mini ? 'mini' : '',
      hero ? 'hero-card' : '',
      animate ? 'card-enter' : '',
      highlight ? 'winning-card' : '',
      dim ? 'dimmed-card' : ''
    ].filter(Boolean).join(' ');

    return `
      <div class="${classes}" data-card="${card.code}">
        <div class="card-corner">
          <span class="card-rank">${card.label}</span>
          <span class="card-suit-sm">${card.symbol}</span>
        </div>
        <div class="card-center-pip">${card.symbol}</div>
      </div>
    `;
  }

  function spawnEmote(seatIndex, text) {
    const host = document.getElementById(`seat-emote-host-${seatIndex}`);
    if (!host || !text) return;
    const bubble = document.createElement('div');
    bubble.className = 'emote-bubble';
    bubble.textContent = text;
    host.appendChild(bubble);
    setTimeout(() => bubble.remove(), 2150);
  }

  function animateChipFlight(fromEl, toEl) {
    if (!fromEl || !toEl) return;
    const r1 = fromEl.getBoundingClientRect();
    const r2 = toEl.getBoundingClientRect();
    if (!r1.width || !r2.width) return;

    const chip = document.createElement('div');
    chip.className = 'chip-flight';
    chip.style.left = `${r1.left + r1.width / 2 - 11}px`;
    chip.style.top = `${r1.top + r1.height / 2 - 11}px`;
    document.body.appendChild(chip);

    const dx = (r2.left + r2.width / 2) - (r1.left + r1.width / 2);
    const dy = (r2.top + r2.height / 2) - (r1.top + r1.height / 2);
    requestAnimationFrame(() => {
      chip.style.transform = `translate(${dx}px, ${dy}px) scale(0.85)`;
      chip.style.opacity = '0.2';
    });
    setTimeout(() => chip.remove(), 420);
  }

  /* ================= HAND LIFECYCLE & TURN LOOP ================= */
  function startNewHand() {
    clearAllTimers();
    if (!state.table || !state.isSeated) return;

    const hero = state.table.seats[0];
    if (hero.chips <= 0) {
      openRebuyModal();
      return;
    }

    state.preAction = null;
    state.prevBoardCount = 0;
    state.prevHeroCardCount = 0;

    audio.shuffle();
    state.table.startHand();
    WalletSync.setActiveTableStack(hero.chips);
    audio.deal();

    renderTable();
    scheduleNextStep();
  }

  function scheduleNextStep() {
    clearTimeout(state.botTimerId);
    clearInterval(state.heroTurnTimerId);
    resetAllTimerRings();

    const table = state.table;
    if (!table) return;

    if (!table.isHandActive) {
      onHandComplete();
      return;
    }

    if (table.isAllInRunout) {
      const wait = state.fastMode ? 420 : 900;
      state.botTimerId = setTimeout(() => {
        if (!state.table || !state.table.isAllInRunout) return;
        audio.flip();
        table.advanceRunoutStep();
        renderTable();
        scheduleNextStep();
      }, wait);
      return;
    }

    const turn = table.turnIndex;
    if (turn === 0) {
      // Check pre-actions first
      if (state.preAction) {
        const pre = state.preAction;
        state.preAction = null;
        const legal = table.getLegalActions(0);
        if (legal) {
          if (pre === 'auto_check') {
            if (legal.canCheck) {
              executeHeroAction('check', 0);
              return;
            }
          } else if (pre === 'check_fold') {
            executeHeroAction(legal.canCheck ? 'check' : 'fold', 0);
            return;
          } else if (pre === 'call_any') {
            executeHeroAction(legal.canCheck ? 'check' : 'call', 0);
            return;
          }
        }
      }
      startHeroTurnTimer();
      renderActionControls();
    } else if (turn > 0) {
      const decision = decideBotAction(table, turn, { fastMode: state.fastMode });
      if (!decision) return;
      state.botTimerId = setTimeout(() => {
        if (!state.table || !state.table.isHandActive || state.table.turnIndex !== turn) return;
        applyTableActionWithFX(turn, decision.action, decision.amount, decision.emote);
      }, decision.delayMs);
    }
  }

  function resetAllTimerRings() {
    const circ = 113.1;
    for (let i = 0; i < 6; i++) {
      const ring = document.getElementById(`timer-progress-${i}`);
      if (ring) {
        ring.style.strokeDashoffset = String(circ);
        ring.style.stroke = '#10b981';
      }
    }
  }

  function startHeroTurnTimer() {
    const TURN_MS = state.fastMode ? 14000 : 22000;
    const circ = 113.1;
    state.heroTurnDeadline = Date.now() + TURN_MS;
    state.lastTickSecond = -1;

    const ring = document.getElementById('timer-progress-0');
    const updateRing = () => {
      if (!state.table || !state.table.isHandActive || state.table.turnIndex !== 0) {
        clearInterval(state.heroTurnTimerId);
        resetAllTimerRings();
        return;
      }
      const rem = Math.max(0, state.heroTurnDeadline - Date.now());
      const frac = rem / TURN_MS;
      if (ring) {
        ring.style.strokeDashoffset = String(circ * (1 - frac));
        ring.style.stroke = frac > 0.5 ? '#10b981' : (frac > 0.25 ? '#f59e0b' : '#ef4444');
      }
      const sec = Math.ceil(rem / 1000);
      if (sec <= 5 && sec > 0 && sec !== state.lastTickSecond) {
        state.lastTickSecond = sec;
        audio.tick();
      }
      if (rem <= 0) {
        clearInterval(state.heroTurnTimerId);
        const legal = state.table.getLegalActions(0);
        if (legal) {
          showToast('Turn timed out');
          executeHeroAction(legal.canCheck ? 'check' : 'fold', 0);
        }
      }
    };
    updateRing();
    state.heroTurnTimerId = setInterval(updateRing, 100);
  }

  function applyTableActionWithFX(seatIndex, action, amount, emote = null) {
    const table = state.table;
    if (!table) return;
    const prevBoardLen = table.communityCards.length;

    table.applyAction(seatIndex, action, amount);

    if (action === 'fold') audio.fold();
    else if (action === 'check') audio.check();
    else if (action === 'allin') {
      audio.allIn();
      animateChipFlight(document.getElementById(`seat-plate-${seatIndex}`), document.getElementById('main-pot-badge'));
    } else {
      audio.chip();
      animateChipFlight(document.getElementById(`seat-plate-${seatIndex}`), document.getElementById('main-pot-badge'));
    }

    if (table.communityCards.length > prevBoardLen) {
      audio.flip();
    }

    if (emote) spawnEmote(seatIndex, emote);
    WalletSync.setActiveTableStack(table.seats[0].chips);

    renderTable();
    scheduleNextStep();
  }

  function executeHeroAction(action, amount) {
    if (!state.table || !state.table.isHandActive || state.table.turnIndex !== 0) return;
    clearInterval(state.heroTurnTimerId);
    applyTableActionWithFX(0, action, amount, null);
  }

  function onHandComplete() {
    const table = state.table;
    if (!table || !table.lastHandResult) return;

    const res = table.lastHandResult;
    const heroWon = res.winners.some(w => w.seatIndex === 0);
    WalletSync.setActiveTableStack(table.seats[0].chips);

    if (heroWon) {
      audio.win();
      launchConfetti();
    }

    res.winners.forEach(w => {
      animateChipFlight(document.getElementById('main-pot-badge'), document.getElementById(`seat-plate-${w.seatIndex}`));
    });

    // Save into Last-10 Hand History
    const heroCards = table.seats[0].holeCards.map(c => `${c.label}${c.symbol}`).join(' ');
    const boardStr = table.communityCards.map(c => `${c.label}${c.symbol}`).join(' ') || 'Preflop Fold';
    const winnerStr = res.winners.map(w => `${w.name} (+${w.amount.toLocaleString()}, ${w.handLabel})`).join(' | ');
    state.handHistory.unshift({
      handNumber: table.handNumber,
      pot: res.totalPot,
      heroCards,
      boardStr,
      winnerStr,
      heroWon
    });
    if (state.handHistory.length > 10) state.handHistory.length = 10;
    renderHistoryDrawer();
    renderTable();

    // Auto-start next hand if hero still has chips, unless user clicks Deal Next Hand
    if (table.seats[0].chips > 0) {
      const delay = state.fastMode ? 1900 : 3400;
      state.nextHandTimerId = setTimeout(() => {
        if (state.isSeated && state.table && !state.table.isHandActive && state.table.seats[0].chips > 0) {
          startNewHand();
        }
      }, delay);
    }
  }

  /* ================= FULL UI RENDERER ================= */
  function renderTable() {
    const table = state.table;
    if (!table) return;

    const res = table.lastHandResult;
    const isShowdown = !table.isHandActive && res && res.showdownRevealed;
    const revealAllCards = table.isAllInRunout || isShowdown;

    // Pot & Side Pots
    const displayPot = table.isHandActive ? table.pot : (res ? res.totalPot : 0);
    el.potAmount.textContent = displayPot.toLocaleString();

    if (table.sidePots && table.sidePots.length > 1) {
      el.sidePotsRow.innerHTML = table.sidePots.map((sp, i) =>
        `<span class="side-pot-pill">${i === 0 ? 'Main' : `Side ${i}`}: ${sp.amount.toLocaleString()}</span>`
      ).join('');
    } else if (res && res.potBreakdowns && res.potBreakdowns.length > 1) {
      el.sidePotsRow.innerHTML = res.potBreakdowns.map(pb =>
        `<span class="side-pot-pill">${pb.potName}: ${pb.amount.toLocaleString()}</span>`
      ).join('');
    } else {
      el.sidePotsRow.innerHTML = '';
    }

    // Winning card highlight set
    const winningCardCodes = new Set();
    if (isShowdown && res.winners.length > 0) {
      const mainWinner = res.winners[0];
      const winnerAllCards = table.seats[mainWinner.seatIndex].holeCards.concat(table.communityCards);
      (mainWinner.best5Indices || []).forEach(idx => {
        if (winnerAllCards[idx]) winningCardCodes.add(winnerAllCards[idx].code);
      });
    }

    // Community Board
    const boardSlots = el.communityRow.querySelectorAll('.board-slot');
    for (let i = 0; i < 5; i++) {
      const card = table.communityCards[i];
      if (card) {
        const isNew = i >= state.prevBoardCount;
        const hl = isShowdown && winningCardCodes.has(card.code);
        const dim = isShowdown && winningCardCodes.size > 0 && !hl;
        boardSlots[i].innerHTML = createCardHTML(card, { animate: isNew, highlight: hl, dim });
      } else {
        boardSlots[i].innerHTML = '';
      }
    }
    state.prevBoardCount = table.communityCards.length;

    // Status banner
    if (!table.isHandActive && res) {
      el.statusBanner.classList.add('win-highlight');
      el.statusBanner.textContent = res.winners
        .map(w => `${w.name} wins ${w.amount.toLocaleString()} (${w.handLabel})`)
        .join(' • ');
    } else if (table.isAllInRunout) {
      el.statusBanner.classList.remove('win-highlight');
      el.statusBanner.textContent = 'All-In Showdown Runout!';
    } else {
      el.statusBanner.classList.remove('win-highlight');
      const actor = table.turnIndex >= 0 ? table.seats[table.turnIndex] : null;
      el.statusBanner.textContent = actor
        ? `Hand #${table.handNumber} • ${table.street.toUpperCase()} • ${actor.name}'s turn`
        : `Hand #${table.handNumber}`;
    }

    // Render all 6 seats
    const winnerSet = new Set(res ? res.winners.map(w => w.seatIndex) : []);
    table.seats.forEach((seat, idx) => {
      const pod = document.getElementById(`seat-pod-${idx}`);
      const nameEl = document.getElementById(`seat-name-${idx}`);
      const chipsEl = document.getElementById(`seat-chips-${idx}`);
      const avatarEl = document.getElementById(`seat-avatar-${idx}`);
      const pucksEl = document.getElementById(`seat-pucks-${idx}`);
      const cardsEl = document.getElementById(`seat-cards-${idx}`);
      const actionEl = document.getElementById(`seat-action-${idx}`);
      const betEl = document.getElementById(`seat-bet-${idx}`);

      pod.classList.toggle('is-folded', seat.folded);
      pod.classList.toggle('is-turn', table.isHandActive && table.turnIndex === idx);
      pod.classList.toggle('is-winner', !table.isHandActive && winnerSet.has(idx));

      nameEl.textContent = seat.name;
      chipsEl.textContent = seat.chips.toLocaleString();
      avatarEl.textContent = seat.avatar;

      // Pucks
      const pucks = [];
      if (table.dealerIndex === idx) pucks.push('<span class="puck puck-d">D</span>');
      if (table.sbIndex === idx) pucks.push('<span class="puck puck-sb">SB</span>');
      if (table.bbIndex === idx) pucks.push('<span class="puck puck-bb">BB</span>');
      pucksEl.innerHTML = pucks.join('');

      // Round bet pill
      if (seat.betThisRound > 0 && table.isHandActive) {
        betEl.textContent = seat.betThisRound.toLocaleString();
        betEl.classList.add('visible');
      } else {
        betEl.classList.remove('visible');
      }

      // Action pill
      if (seat.lastAction) {
        actionEl.textContent = seat.lastAction;
        actionEl.className = 'seat-action-pill visible';
        const up = seat.lastAction.toUpperCase();
        if (up.includes('FOLD')) actionEl.classList.add('act-fold');
        else if (up.includes('CHECK')) actionEl.classList.add('act-check');
        else if (up.includes('CALL')) actionEl.classList.add('act-call');
        else if (up.includes('ALL-IN')) actionEl.classList.add('act-allin');
        else if (up.includes('WON')) actionEl.classList.add('act-won');
        else actionEl.classList.add('act-raise');
      } else {
        actionEl.className = 'seat-action-pill';
      }

      // Hole Cards
      if (seat.holeCards.length === 2 && (!seat.folded || idx === 0)) {
        const showFace = idx === 0 || (revealAllCards && !seat.folded);
        const animate = idx === 0 && state.prevHeroCardCount === 0;
        cardsEl.innerHTML = seat.holeCards.map(c => {
          const hl = isShowdown && winningCardCodes.has(c.code);
          const dim = isShowdown && winningCardCodes.size > 0 && !hl && !seat.folded;
          return createCardHTML(c, {
            mini: idx !== 0,
            hero: idx === 0,
            hidden: !showFace,
            animate,
            highlight: hl,
            dim
          });
        }).join('');
      } else {
        cardsEl.innerHTML = '';
      }
    });

    state.prevHeroCardCount = table.seats[0].holeCards.length;

    // Live Hand Strength Meter for Hero
    const hero = table.seats[0];
    if (hero.holeCards.length === 2 && !hero.folded) {
      const info = getHandStrength(hero.holeCards, table.communityCards, 110);
      el.strengthPct.textContent = `${info.strength}%`;
      el.strengthFill.style.width = `${info.strength}%`;
      el.strengthFill.className = `strength-bar-fill tier-${info.tier}`;
      el.strengthLabel.textContent = info.madeName;
      el.strengthDraw.textContent = info.drawHint;
    } else if (hero.folded && hero.holeCards.length === 2) {
      el.strengthPct.textContent = '--%';
      el.strengthFill.style.width = '0%';
      el.strengthLabel.textContent = 'Folded';
      el.strengthDraw.textContent = '';
    } else {
      el.strengthPct.textContent = '--%';
      el.strengthFill.style.width = '0%';
      el.strengthLabel.textContent = 'Waiting...';
      el.strengthDraw.textContent = '';
    }

    renderActionControls();
  }

  function renderActionControls() {
    const table = state.table;
    if (!table) return;

    const hero = table.seats[0];
    const isHeroTurn = table.isHandActive && !table.isAllInRunout && table.turnIndex === 0;
    const legal = isHeroTurn ? table.getLegalActions(0) : null;

    // Hand over state
    if (!table.isHandActive) {
      el.raiseControls.style.visibility = 'hidden';
      el.btnFold.style.display = 'none';
      el.btnCall.style.display = 'none';
      el.btnRaise.style.display = 'none';
      el.preActionsRow.style.display = 'none';

      if (hero.chips <= 0) {
        el.btnNextHand.style.display = 'none';
        el.btnRebuyAction.style.display = 'inline-flex';
      } else {
        el.btnNextHand.style.display = 'inline-flex';
        el.btnRebuyAction.style.display = 'none';
      }
      return;
    }

    el.btnNextHand.style.display = 'none';
    el.btnRebuyAction.style.display = 'none';

    if (isHeroTurn && legal) {
      el.btnFold.style.display = 'inline-flex';
      el.btnCall.style.display = 'inline-flex';
      el.btnRaise.style.display = 'inline-flex';
      el.preActionsRow.style.display = 'none';

      el.btnFold.disabled = !legal.canFoldAnytime;
      el.btnCall.disabled = !(legal.canCheck || legal.canCall);
      el.btnCall.textContent = legal.canCheck ? 'Check' : `Call ${legal.callAmount.toLocaleString()}`;

      const canAggress = legal.canBet || legal.canRaise;
      el.raiseControls.style.visibility = canAggress ? 'visible' : 'hidden';
      el.btnRaise.disabled = !canAggress;

      if (canAggress) {
        el.raiseSlider.min = String(legal.minRaiseTo);
        el.raiseSlider.max = String(legal.maxRaiseTo);
        el.raiseSlider.step = String(table.smallBlind);
        el.raiseSlider.value = String(legal.minRaiseTo);
        updateRaiseButtonLabel();
      }
    } else {
      el.raiseControls.style.visibility = 'hidden';
      el.btnFold.style.display = 'none';
      el.btnCall.style.display = 'none';
      el.btnRaise.style.display = 'none';

      // Show pre-action toggles if hero is still active in the hand
      if (!hero.folded && !hero.allIn && !table.isAllInRunout) {
        el.preActionsRow.style.display = 'flex';
        el.preCheckFold.classList.toggle('active', state.preAction === 'check_fold');
        el.preAutoCheck.classList.toggle('active', state.preAction === 'auto_check');
        el.preCallAny.classList.toggle('active', state.preAction === 'call_any');
      } else {
        el.preActionsRow.style.display = 'none';
      }
    }
  }

  function updateRaiseButtonLabel() {
    if (!state.table || state.table.turnIndex !== 0) return;
    const legal = state.table.getLegalActions(0);
    if (!legal) return;
    const val = Math.floor(Number(el.raiseSlider.value) || legal.minRaiseTo);
    el.raiseReadout.textContent = val.toLocaleString();
    if (val >= legal.maxRaiseTo) {
      el.btnRaise.textContent = `All-In ${val.toLocaleString()}`;
    } else {
      el.btnRaise.textContent = `${legal.canBet ? 'Bet' : 'Raise'} ${val.toLocaleString()}`;
    }
  }

  function setRaiseSliderTo(target) {
    if (!state.table) return;
    const legal = state.table.getLegalActions(0);
    if (!legal) return;
    const clamped = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, Math.floor(target)));
    el.raiseSlider.value = String(clamped);
    updateRaiseButtonLabel();
  }

  function renderRankingsModal() {
    el.rankingsList.innerHTML = HAND_RANKINGS_DATA.map((r, i) => `
      <div class="ranking-item">
        <div>
          <div class="ranking-name">${i + 1}. ${r.name}</div>
          <div class="ranking-desc">${r.desc}</div>
        </div>
        <div class="ranking-example">${r.ex}</div>
      </div>
    `).join('');
  }

  function renderHistoryDrawer() {
    if (state.handHistory.length === 0) {
      el.historyList.innerHTML = '<p style="font-size:0.8rem; color:#94a3b8;">No completed hands yet.</p>';
      return;
    }
    el.historyList.innerHTML = state.handHistory.map(h => `
      <div class="history-entry" style="border-left:3px solid ${h.heroWon ? '#10b981' : '#64748b'};">
        <div style="display:flex; justify-content:space-between; font-weight:800; color:#fde047; margin-bottom:3px;">
          <span>Hand #${h.handNumber}</span>
          <span>Pot: ${h.pot.toLocaleString()}</span>
        </div>
        <div style="color:#cbd5e1;">You: <strong>${h.heroCards || '-'}</strong></div>
        <div style="color:#94a3b8;">Board: ${h.boardStr}</div>
        <div style="color:#6ee7b7; margin-top:3px;">${h.winnerStr}</div>
      </div>
    `).join('');
  }

  function openRebuyModal() {
    const tier = state.selectedTier;
    const bal = WalletSync.getBalance();
    const minAdd = Math.min(bal, tier.minBuyIn);
    const maxAdd = Math.min(bal, tier.maxBuyIn);

    el.rebuySlider.min = String(Math.max(tier.bb, minAdd));
    el.rebuySlider.max = String(Math.max(tier.bb, maxAdd));
    el.rebuySlider.step = String(tier.bb);
    const defVal = Math.min(maxAdd, Math.max(minAdd, Math.round((tier.minBuyIn + tier.maxBuyIn) / 2)));
    el.rebuySlider.value = String(defVal);
    el.rebuyAmountVal.textContent = defVal.toLocaleString();
    el.btnConfirmRebuy.disabled = bal < tier.bb;
    updateTopBarUI();
    el.modalRebuy.classList.add('open');
  }

  /* ================= EVENT BINDINGS ================= */
  el.btnAyuda.onclick = handleClaimAyuda;
  el.btnBuyinAyuda.onclick = handleClaimAyuda;
  el.btnRebuyAyuda.onclick = handleClaimAyuda;

  el.btnSpeed.onclick = () => {
    state.fastMode = !state.fastMode;
    localStorage.setItem('poker_fast_mode', state.fastMode ? '1' : '0');
    updateTopBarUI();
  };

  el.btn4Color.onclick = () => {
    state.fourColor = !state.fourColor;
    localStorage.setItem('poker_four_color', state.fourColor ? '1' : '0');
    updateTopBarUI();
  };

  el.btnMute.onclick = () => {
    audio.toggleMute();
    updateTopBarUI();
  };

  el.btnRankings.onclick = () => el.modalRankings.classList.add('open');
  document.getElementById('btn-close-rankings').onclick = () => el.modalRankings.classList.remove('open');

  el.btnHistory.onclick = () => el.historyDrawer.classList.toggle('open');
  document.getElementById('btn-close-history').onclick = () => el.historyDrawer.classList.remove('open');

  el.stakesBadge.onclick = () => {
    renderStakeCards();
    refreshBuyInModalControls();
    el.btnCloseBuyIn.style.display = state.isSeated ? 'inline-flex' : 'none';
    el.modalBuyIn.classList.add('open');
  };
  el.btnCloseBuyIn.onclick = () => el.modalBuyIn.classList.remove('open');

  el.buyinSlider.oninput = () => {
    const val = Number(el.buyinSlider.value);
    state.buyInAmount = val;
    el.buyinAmountVal.textContent = val.toLocaleString();
    el.btnSitPlay.textContent = `Sit & Play (${val.toLocaleString()})`;
  };

  document.getElementById('btn-buyin-min').onclick = () => {
    el.buyinSlider.value = el.buyinSlider.min;
    el.buyinSlider.oninput();
  };
  document.getElementById('btn-buyin-mid').onclick = () => {
    const mid = Math.round((Number(el.buyinSlider.min) + Number(el.buyinSlider.max)) / 2);
    el.buyinSlider.value = String(mid);
    el.buyinSlider.oninput();
  };
  document.getElementById('btn-buyin-max').onclick = () => {
    el.buyinSlider.value = el.buyinSlider.max;
    el.buyinSlider.oninput();
  };

  el.btnSitPlay.onclick = sitAndPlay;
  el.btnLeave.onclick = () => cashOutTableStack(true);
  el.btnBackArcade.onclick = () => cashOutTableStack(false);

  window.addEventListener('pagehide', () => {
    if (state.isSeated && state.table) {
      cashOutTableStack(false);
    }
  });

  // Hero Action Bar
  el.raiseSlider.oninput = updateRaiseButtonLabel;
  el.btnStepMinus.onclick = () => {
    if (!state.table) return;
    setRaiseSliderTo(Number(el.raiseSlider.value) - state.table.bigBlind);
  };
  el.btnStepPlus.onclick = () => {
    if (!state.table) return;
    setRaiseSliderTo(Number(el.raiseSlider.value) + state.table.bigBlind);
  };
  el.btnPresetMin.onclick = () => {
    if (!state.table) return;
    const legal = state.table.getLegalActions(0);
    if (legal) setRaiseSliderTo(legal.minRaiseTo);
  };
  el.btnPresetHalf.onclick = () => {
    if (!state.table) return;
    const legal = state.table.getLegalActions(0);
    if (legal) setRaiseSliderTo(state.table.currentBet + Math.round(state.table.pot * 0.5));
  };
  el.btnPresetPot.onclick = () => {
    if (!state.table) return;
    const legal = state.table.getLegalActions(0);
    if (legal) setRaiseSliderTo(state.table.currentBet + state.table.pot);
  };
  el.btnPresetAllIn.onclick = () => {
    if (!state.table) return;
    const legal = state.table.getLegalActions(0);
    if (legal) setRaiseSliderTo(legal.maxRaiseTo);
  };

  el.btnFold.onclick = () => executeHeroAction('fold', 0);
  el.btnCall.onclick = () => {
    if (!state.table) return;
    const legal = state.table.getLegalActions(0);
    if (!legal) return;
    executeHeroAction(legal.canCheck ? 'check' : 'call', 0);
  };
  el.btnRaise.onclick = () => {
    if (!state.table) return;
    const legal = state.table.getLegalActions(0);
    if (!legal) return;
    const target = Number(el.raiseSlider.value);
    const act = target >= legal.maxRaiseTo ? 'allin' : (legal.canBet ? 'bet' : 'raise');
    executeHeroAction(act, target);
  };

  el.btnNextHand.onclick = startNewHand;
  el.btnRebuyAction.onclick = openRebuyModal;

  // Pre-actions
  function togglePre(mode) {
    state.preAction = state.preAction === mode ? null : mode;
    renderActionControls();
  }
  el.preCheckFold.onclick = () => togglePre('check_fold');
  el.preAutoCheck.onclick = () => togglePre('auto_check');
  el.preCallAny.onclick = () => togglePre('call_any');

  // Emotes
  document.querySelectorAll('.emote-btn').forEach(btn => {
    btn.onclick = () => {
      spawnEmote(0, btn.dataset.emote);
      audio.chip();
    };
  });

  // Rebuy Modal
  el.rebuySlider.oninput = () => {
    el.rebuyAmountVal.textContent = Number(el.rebuySlider.value).toLocaleString();
  };
  document.getElementById('btn-close-rebuy').onclick = () => el.modalRebuy.classList.remove('open');
  el.btnRebuyLeave.onclick = () => {
    el.modalRebuy.classList.remove('open');
    cashOutTableStack(true);
  };
  el.btnConfirmRebuy.onclick = () => {
    const amt = Math.floor(Number(el.rebuySlider.value) || 0);
    if (amt <= 0 || !WalletSync.deduct(amt)) {
      showToast('Insufficient wallet balance');
      return;
    }
    state.table.seats[0].chips += amt;
    WalletSync.setActiveTableStack(state.table.seats[0].chips);
    el.modalRebuy.classList.remove('open');
    updateTopBarUI();
    showToast(`Added ${amt.toLocaleString()} chips!`);
    if (!state.table.isHandActive) startNewHand();
    else renderTable();
  };

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (
      el.modalBuyIn.classList.contains('open') ||
      el.modalRankings.classList.contains('open') ||
      el.modalRebuy.classList.contains('open')
    ) return;
    if (!state.table || !state.table.isHandActive || state.table.turnIndex !== 0) return;

    const key = e.key.toLowerCase();
    const legal = state.table.getLegalActions(0);
    if (!legal) return;

    if (key === 'f') {
      e.preventDefault();
      executeHeroAction('fold', 0);
    } else if (key === 'c') {
      e.preventDefault();
      executeHeroAction(legal.canCheck ? 'check' : 'call', 0);
    } else if (key === 'r' && (legal.canBet || legal.canRaise)) {
      e.preventDefault();
      el.btnRaise.click();
    } else if (key === 'a' && (legal.canBet || legal.canRaise)) {
      e.preventDefault();
      executeHeroAction('allin', legal.maxRaiseTo);
    }
  });

  // Periodic Ayuda countdown refresh
  setInterval(updateTopBarUI, 1000);

  // Boot
  renderRankingsModal();
  renderStakeCards();
  updateTopBarUI();
  refreshBuyInModalControls();
})();
