/**
 * Borgor Texas Hold'em CPU Bot AI & Profiles
 * Dual-environment UMD module (Browser global `window.PokerBots` & Node `module.exports`).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const engine = require('./poker_engine.js');
    module.exports = factory(engine);
  } else {
    root.PokerBots = factory(root.PokerEngine);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (PokerEngine) {
  'use strict';

  const BOT_PROFILES = {
    tag: {
      key: 'tag',
      name: 'Elena "Shark"',
      avatar: '🦈',
      styleLabel: 'Tight-Aggressive',
      vpip: 0.28,
      aggression: 0.72,
      bluffFreq: 0.14,
      callThresholdShift: 4,
      slowPlayFreq: 0.12
    },
    lag: {
      key: 'lag',
      name: 'Marco "Maniac"',
      avatar: '🔥',
      styleLabel: 'Loose-Aggressive',
      vpip: 0.52,
      aggression: 0.84,
      bluffFreq: 0.28,
      callThresholdShift: -6,
      slowPlayFreq: 0.08
    },
    station: {
      key: 'station',
      name: 'Tito Boy',
      avatar: '🍺',
      styleLabel: 'Calling Station',
      vpip: 0.60,
      aggression: 0.26,
      bluffFreq: 0.05,
      callThresholdShift: -14,
      slowPlayFreq: 0.18
    },
    pro: {
      key: 'pro',
      name: 'Maya "Solver"',
      avatar: '🧠',
      styleLabel: 'Balanced Pro',
      vpip: 0.36,
      aggression: 0.65,
      bluffFreq: 0.18,
      callThresholdShift: 0,
      slowPlayFreq: 0.15
    },
    bluffer: {
      key: 'bluffer',
      name: 'DJ Nico',
      avatar: '🎧',
      styleLabel: 'Tricky Bluffer',
      vpip: 0.44,
      aggression: 0.78,
      bluffFreq: 0.34,
      callThresholdShift: -4,
      slowPlayFreq: 0.20
    }
  };

  const BENCH_BOTS = [
    { key: 'pro', name: 'Kuya Vince', avatar: '🕶️' },
    { key: 'lag', name: 'Roxy Blitz', avatar: '⚡' },
    { key: 'tag', name: 'Doc Carlo', avatar: '🎩' },
    { key: 'bluffer', name: 'Luna Fox', avatar: '🦊' },
    { key: 'station', name: 'Mang Bert', avatar: '🧢' }
  ];

  function createDefaultBotLineup(midBuyIn) {
    const order = ['tag', 'lag', 'station', 'pro', 'bluffer'];
    return order.map((key, i) => {
      const p = BOT_PROFILES[key];
      const variance = 0.85 + ((i * 7) % 5) * 0.08;
      return {
        seatIndex: i + 1,
        id: `bot_${key}_${i + 1}`,
        name: p.name,
        isHuman: false,
        avatar: p.avatar,
        profileKey: key,
        chips: Math.round((midBuyIn * variance) / 10) * 10 || midBuyIn,
        sittingOut: false
      };
    });
  }

  function getPositionScore(table, seatIndex) {
    // Higher score = later position relative to dealer (0.0 OOP -> 1.0 BTN)
    const active = table.seats.filter(s => !s.folded && !s.sittingOut);
    if (active.length <= 1) return 0.5;
    const distFromDealer = (table.dealerIndex - seatIndex + 6) % 6;
    if (seatIndex === table.dealerIndex) return 1.0;
    if (distFromDealer <= 2) return 0.75;
    if (distFromDealer <= 4) return 0.45;
    return 0.2;
  }

  function roundToChipUnit(amount, unit) {
    const u = Math.max(1, unit);
    return Math.max(u, Math.round(amount / u) * u);
  }

  function pickEmote(action, strengthInfo, isAllIn, rng) {
    if (isAllIn) {
      return rng() < 0.55 ? (strengthInfo.strength > 65 ? '💰 ALL IN!' : '😤 Send it!') : null;
    }
    if (action === 'raise' && strengthInfo.strength > 78 && rng() < 0.25) {
      return '😎';
    }
    if (action === 'fold' && rng() < 0.14) {
      return rng() < 0.5 ? '🙄 nh' : '💨';
    }
    if (action === 'call' && strengthInfo.drawHint && rng() < 0.16) {
      return '🤞';
    }
    return null;
  }

  function decideBotAction(table, seatIndex, options = {}) {
    const legal = table.getLegalActions(seatIndex);
    if (!legal) return null;

    const seat = table.seats[seatIndex];
    const profile = BOT_PROFILES[seat.profileKey] || BOT_PROFILES.pro;
    const rng = options.rng || Math.random;
    const fastMode = Boolean(options.fastMode);

    const strengthInfo = PokerEngine.getHandStrength(seat.holeCards, table.communityCards, 80);
    const strength = strengthInfo.strength;
    const hasDraw = Boolean(strengthInfo.drawHint);
    const pos = getPositionScore(table, seatIndex);

    const pot = Math.max(table.bigBlind, table.pot);
    const toCall = legal.callAmount;
    const potOddsPct = toCall > 0 ? (toCall / (pot + toCall)) * 100 : 0;
    const spr = seat.chips / pot;

    // Effective adjusted score incorporates position, profile looseness, and draw equity
    let effective = strength + (pos - 0.5) * 10 - profile.callThresholdShift;
    if (hasDraw && table.street !== 'river') effective += 14;

    let chosenAction = 'fold';
    let targetBetTo = 0;

    if (table.street === 'preflop') {
      const facingRaise = table.currentBet > table.bigBlind * 1.5;
      const facing3Bet = table.currentBet > table.bigBlind * 4.5;
      const openCutoff = Math.round((1 - profile.vpip) * 72);

      if (!facingRaise) {
        if (effective >= openCutoff + 18 && (legal.canRaise || legal.canBet) && rng() < profile.aggression + 0.15) {
          chosenAction = legal.canRaise ? 'raise' : 'bet';
          const mult = 2.5 + rng() * 1.1;
          targetBetTo = roundToChipUnit(table.bigBlind * mult, table.smallBlind);
        } else if (effective >= openCutoff || (legal.canCheck)) {
          chosenAction = legal.canCheck ? 'check' : 'call';
        } else if (toCall <= table.smallBlind && rng() < profile.vpip + 0.25) {
          chosenAction = 'call';
        } else {
          chosenAction = legal.canCheck ? 'check' : 'fold';
        }
      } else {
        const callCutoff = facing3Bet ? 66 - profile.callThresholdShift * 0.5 : 46 - profile.callThresholdShift * 0.7;
        const reraiseCutoff = 76;

        if (effective >= reraiseCutoff && legal.canRaise && rng() < profile.aggression) {
          chosenAction = 'raise';
          targetBetTo = roundToChipUnit(Math.max(legal.minRaiseTo, table.currentBet * (2.6 + rng() * 0.6)), table.smallBlind);
        } else if (effective >= callCutoff && potOddsPct < effective + 12) {
          chosenAction = legal.canCall ? 'call' : 'check';
        } else if (rng() < profile.bluffFreq * 0.45 && legal.canRaise && !facing3Bet && pos > 0.65) {
          chosenAction = 'raise';
          targetBetTo = legal.minRaiseTo;
        } else {
          chosenAction = legal.canCheck ? 'check' : 'fold';
        }
      }
    } else {
      // Postflop decision logic
      const isMonster = strength >= 76 || (strengthInfo.category >= 3);
      const isStrong = strength >= 56;
      const isPlayable = strength >= 38 || (hasDraw && table.street !== 'river');

      if (legal.canCheck) {
        if (isMonster && rng() < profile.slowPlayFreq) {
          chosenAction = 'check';
        } else if ((isMonster || isStrong) && legal.canBet && rng() < profile.aggression) {
          chosenAction = 'bet';
          const frac = isMonster ? 0.65 + rng() * 0.35 : 0.45 + rng() * 0.25;
          targetBetTo = roundToChipUnit(pot * frac, table.smallBlind);
        } else if ((hasDraw || pos > 0.7) && legal.canBet && rng() < profile.bluffFreq + 0.12) {
          chosenAction = 'bet';
          targetBetTo = roundToChipUnit(pot * (0.45 + rng() * 0.25), table.smallBlind);
        } else {
          chosenAction = 'check';
        }
      } else {
        // Facing a bet or raise
        if (isMonster && legal.canRaise && rng() < profile.aggression + 0.1) {
          chosenAction = 'raise';
          const raiseAmt = spr < 1.8 ? legal.maxRaiseTo : roundToChipUnit(table.currentBet * 2.4 + pot * 0.3, table.smallBlind);
          targetBetTo = raiseAmt;
        } else if (isMonster || isStrong) {
          chosenAction = 'call';
        } else if (isPlayable && (potOddsPct <= effective + 8 || toCall <= table.bigBlind * 2)) {
          if (hasDraw && table.street === 'flop' && legal.canRaise && rng() < profile.bluffFreq * 0.7) {
            chosenAction = 'raise';
            targetBetTo = legal.minRaiseTo;
          } else {
            chosenAction = 'call';
          }
        } else if (table.street === 'river' && legal.canRaise && rng() < profile.bluffFreq * 0.32 && spr > 1.2) {
          chosenAction = 'raise';
          targetBetTo = legal.minRaiseTo;
        } else if (toCall <= pot * 0.18 && effective >= 26) {
          chosenAction = 'call';
        } else {
          chosenAction = 'fold';
        }
      }
    }

    // Enforce legality bounds
    if ((chosenAction === 'bet' || chosenAction === 'raise') && !legal.canBet && !legal.canRaise) {
      chosenAction = legal.canCall ? 'call' : 'check';
    }
    if (chosenAction === 'bet' || chosenAction === 'raise') {
      if (targetBetTo >= legal.maxRaiseTo * 0.88) {
        chosenAction = 'allin';
        targetBetTo = legal.maxRaiseTo;
      } else {
        targetBetTo = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, targetBetTo));
      }
    }
    if (chosenAction === 'fold' && legal.canCheck) {
      chosenAction = 'check';
    }

    const baseDelay = fastMode ? 240 : 620;
    const jitter = fastMode ? Math.floor(rng() * 180) : Math.floor(rng() * 580);
    const isAllIn = chosenAction === 'allin' || (chosenAction === 'call' && legal.callAmount >= seat.chips);

    return {
      action: chosenAction,
      amount: targetBetTo,
      delayMs: baseDelay + jitter,
      emote: pickEmote(chosenAction, strengthInfo, isAllIn, rng)
    };
  }

  return {
    BOT_PROFILES,
    BENCH_BOTS,
    createDefaultBotLineup,
    decideBotAction
  };
}));
