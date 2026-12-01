/**
 * Borgor Texas Hold'em Poker Engine
 * Dual-environment UMD module (Browser global `window.PokerEngine` & Node `module.exports`).
 * Implements exact 7-card evaluation, Chen/Monte-Carlo hand strength, multi-way side pots,
 * short all-in min-raise rules, heads-up blind ordering, and strict chip conservation.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokerEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SUITS = ['s', 'h', 'd', 'c'];
  const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  const RANK_LABELS = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
    11: 'J', 12: 'Q', 13: 'K', 14: 'A'
  };
  const RANK_PLURALS = {
    2: 'Twos', 3: 'Threes', 4: 'Fours', 5: 'Fives', 6: 'Sixes', 7: 'Sevens',
    8: 'Eights', 9: 'Nines', 10: 'Tens', 11: 'Jacks', 12: 'Queens', 13: 'Kings', 14: 'Aces'
  };
  const HAND_CATEGORY_NAMES = [
    'High Card',
    'One Pair',
    'Two Pair',
    'Three of a Kind',
    'Straight',
    'Flush',
    'Full House',
    'Four of a Kind',
    'Straight Flush',
    'Royal Flush'
  ];

  // Base-15 positional weights so any 5-card evaluation yields a single strict integer score
  const P5 = 759375; // 15^5
  const P4 = 50625;  // 15^4
  const P3 = 3375;   // 15^3
  const P2 = 225;    // 15^2
  const P1 = 15;     // 15^1

  function secureRandomInt(maxExclusive) {
    if (maxExclusive <= 1) return 0;
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
      const buf = new Uint32Array(1);
      let r = 0;
      do {
        crypto.getRandomValues(buf);
        r = buf[0];
      } while (r >= limit);
      return r % maxExclusive;
    }
    if (typeof require === 'function') {
      try {
        const nodeCrypto = require('crypto');
        if (nodeCrypto && typeof nodeCrypto.randomInt === 'function') {
          return nodeCrypto.randomInt(0, maxExclusive);
        }
      } catch (_) {}
    }
    return Math.floor(Math.random() * maxExclusive);
  }

  function makeCard(rank, suit) {
    const label = RANK_LABELS[rank];
    return {
      rank,
      suit,
      code: `${rank === 10 ? 'T' : label}${suit}`,
      label,
      symbol: SUIT_SYMBOLS[suit]
    };
  }

  function parseCard(code) {
    if (typeof code === 'object' && code !== null && code.rank && code.suit) return code;
    const str = String(code).trim();
    const suit = str.slice(-1).toLowerCase();
    const rStr = str.slice(0, -1).toUpperCase();
    const rankMap = {
      '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
      '10': 10, 'T': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14
    };
    const rank = rankMap[rStr];
    if (!rank || !SUIT_SYMBOLS[suit]) {
      throw new Error(`Invalid card code: ${code}`);
    }
    return makeCard(rank, suit);
  }

  function createShuffledDeck() {
    const deck = [];
    for (const s of SUITS) {
      for (const r of RANKS) {
        deck.push(makeCard(r, s));
      }
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = secureRandomInt(i + 1);
      const tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }
    return deck;
  }

  function encodeScore(cat, t0 = 0, t1 = 0, t2 = 0, t3 = 0, t4 = 0) {
    return cat * P5 + t0 * P4 + t1 * P3 + t2 * P2 + t3 * P1 + t4;
  }

  function evaluate5Cards(cardsInput) {
    if (!cardsInput || cardsInput.length !== 5) {
      throw new Error('evaluate5Cards requires exactly 5 cards');
    }
    const cards = cardsInput.map(parseCard);
    const ranks = cards.map(c => c.rank).sort((a, b) => b - a);
    const isFlush = cards.every(c => c.suit === cards[0].suit);

    const counts = new Map();
    for (const r of ranks) counts.set(r, (counts.get(r) || 0) + 1);
    const groups = Array.from(counts.entries()).sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return b[0] - a[0];
    });

    // Check straight
    let straightHigh = 0;
    if (groups.length === 5) {
      if (ranks[0] - ranks[4] === 4) {
        straightHigh = ranks[0];
      } else if (ranks[0] === 14 && ranks[1] === 5 && ranks[2] === 4 && ranks[3] === 3 && ranks[4] === 2) {
        straightHigh = 5; // Wheel A-2-3-4-5
      }
    }

    let category = 0;
    let tiebreakers = [];
    let label = '';

    if (isFlush && straightHigh === 14) {
      category = 9;
      tiebreakers = [14];
      label = 'Royal Flush';
    } else if (isFlush && straightHigh > 0) {
      category = 8;
      tiebreakers = [straightHigh];
      label = `Straight Flush, ${RANK_LABELS[straightHigh]} High`;
    } else if (groups[0][1] === 4) {
      category = 7;
      tiebreakers = [groups[0][0], groups[1][0]];
      label = `Four of a Kind, ${RANK_PLURALS[groups[0][0]]}`;
    } else if (groups[0][1] === 3 && groups[1][1] === 2) {
      category = 6;
      tiebreakers = [groups[0][0], groups[1][0]];
      label = `Full House, ${RANK_PLURALS[groups[0][0]]} full of ${RANK_PLURALS[groups[1][0]]}`;
    } else if (isFlush) {
      category = 5;
      tiebreakers = ranks;
      label = `Flush, ${RANK_LABELS[ranks[0]]} High`;
    } else if (straightHigh > 0) {
      category = 4;
      tiebreakers = [straightHigh];
      label = `Straight, ${RANK_LABELS[straightHigh]} High`;
    } else if (groups[0][1] === 3) {
      category = 3;
      tiebreakers = [groups[0][0], groups[1][0], groups[2][0]];
      label = `Three of a Kind, ${RANK_PLURALS[groups[0][0]]}`;
    } else if (groups[0][1] === 2 && groups[1][1] === 2) {
      category = 2;
      tiebreakers = [groups[0][0], groups[1][0], groups[2][0]];
      label = `Two Pair, ${RANK_PLURALS[groups[0][0]]} & ${RANK_PLURALS[groups[1][0]]}`;
    } else if (groups[0][1] === 2) {
      category = 1;
      tiebreakers = [groups[0][0], groups[1][0], groups[2][0], groups[3][0]];
      label = `Pair of ${RANK_PLURALS[groups[0][0]]}`;
    } else {
      category = 0;
      tiebreakers = ranks;
      label = `High Card ${RANK_LABELS[ranks[0]]}`;
    }

    const score = encodeScore(
      category,
      tiebreakers[0] || 0,
      tiebreakers[1] || 0,
      tiebreakers[2] || 0,
      tiebreakers[3] || 0,
      tiebreakers[4] || 0
    );

    return {
      category,
      name: HAND_CATEGORY_NAMES[category],
      label,
      tiebreakers,
      score
    };
  }

  function evaluate7Cards(cardsInput) {
    const cards = cardsInput.map(parseCard);
    const n = cards.length;
    if (n < 5 || n > 7) {
      throw new Error(`evaluate7Cards expects 5 to 7 cards, got ${n}`);
    }
    if (n === 5) {
      const ev = evaluate5Cards(cards);
      return { ...ev, best5: cards, best5Indices: [0, 1, 2, 3, 4] };
    }

    let bestEval = null;
    let bestIndices = null;

    for (let a = 0; a < n - 4; a++) {
      for (let b = a + 1; b < n - 3; b++) {
        for (let c = b + 1; c < n - 2; c++) {
          for (let d = c + 1; d < n - 1; d++) {
            for (let e = d + 1; e < n; e++) {
              const subset = [cards[a], cards[b], cards[c], cards[d], cards[e]];
              const ev = evaluate5Cards(subset);
              if (!bestEval || ev.score > bestEval.score) {
                bestEval = ev;
                bestIndices = [a, b, c, d, e];
              }
            }
          }
        }
      }
    }

    return {
      ...bestEval,
      best5: bestIndices.map(i => cards[i]),
      best5Indices: bestIndices
    };
  }

  function compareHands(evalA, evalB) {
    if (evalA.score > evalB.score) return 1;
    if (evalA.score < evalB.score) return -1;
    return 0;
  }

  // Chen Formula preflop score normalized to 0-100
  function getPreflopStrength(holeCards) {
    const c1 = parseCard(holeCards[0]);
    const c2 = parseCard(holeCards[1]);
    const high = Math.max(c1.rank, c2.rank);
    const low = Math.min(c1.rank, c2.rank);
    const suited = c1.suit === c2.suit;
    const isPair = high === low;

    const baseScore = (r) => {
      if (r === 14) return 10;
      if (r === 13) return 8;
      if (r === 12) return 7;
      if (r === 11) return 6;
      return r / 2;
    };

    let chen = baseScore(high);
    if (isPair) {
      chen = Math.max(5, chen * 2);
      if (high === 5) chen += 1;
    } else {
      if (suited) chen += 2;
      const gap = high - low - 1;
      if (gap === 1) chen -= 1;
      else if (gap === 2) chen -= 2;
      else if (gap === 3) chen -= 4;
      else if (gap >= 4) chen -= 5;
      if (gap <= 1 && high < 12) chen += 1;
    }

    // Chen ranges roughly from -1 (72o) to 20 (AA)
    const pct = Math.max(5, Math.min(99, Math.round(((chen + 1) / 21) * 94 + 5)));
    let madeName = `${RANK_LABELS[high]}-${RANK_LABELS[low]}${isPair ? '' : suited ? ' Suited' : ' Offsuit'}`;
    if (isPair) madeName = `Pocket ${RANK_PLURALS[high]}`;

    let tier = 'weak';
    if (pct >= 76) tier = 'monster';
    else if (pct >= 54) tier = 'strong';
    else if (pct >= 34) tier = 'fair';

    return {
      strength: pct,
      tier,
      madeName,
      drawHint: suited ? 'Suited' : ''
    };
  }

  function detectDraws(holeCards, communityCards) {
    const all = holeCards.concat(communityCards).map(parseCard);
    if (communityCards.length >= 5) return '';

    const suitCounts = {};
    for (const c of all) suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
    const hasFlushDraw = Object.values(suitCounts).some(cnt => cnt === 4);

    // Check straight draws (4 cards within a 5-rank window)
    const uniqueRanks = Array.from(new Set(all.map(c => c.rank))).sort((a, b) => a - b);
    if (uniqueRanks.includes(14)) uniqueRanks.unshift(1);
    let oesd = false;
    let gutshot = false;
    for (let start = 1; start <= 10; start++) {
      let inWin = 0;
      for (const r of uniqueRanks) {
        if (r >= start && r <= start + 4) inWin++;
      }
      if (inWin === 4) {
        // Check if ends are open
        const hasLow = uniqueRanks.includes(start);
        const hasHigh = uniqueRanks.includes(start + 4);
        if (!hasLow || !hasHigh) oesd = true;
        else gutshot = true;
      }
    }

    const hints = [];
    if (hasFlushDraw) hints.push('Flush Draw');
    if (oesd) hints.push('Open-Ended Straight Draw');
    else if (gutshot) hints.push('Gutshot Draw');
    return hints.join(' + ');
  }

  function getHandStrength(holeCards, communityCards = [], simulations = 140) {
    if (!holeCards || holeCards.length < 2) {
      return { strength: 0, tier: 'weak', madeName: 'No Cards', drawHint: '' };
    }
    if (!communityCards || communityCards.length === 0) {
      return getPreflopStrength(holeCards);
    }

    const hole = holeCards.map(parseCard);
    const board = communityCards.map(parseCard);
    const currentEval = evaluate7Cards(hole.concat(board));
    const drawHint = detectDraws(hole, board);

    // Build remaining deck for quick Monte Carlo equity vs 1 random hand
    const used = new Set(hole.concat(board).map(c => c.code));
    const remaining = [];
    for (const s of SUITS) {
      for (const r of RANKS) {
        const card = makeCard(r, s);
        if (!used.has(card.code)) remaining.push(card);
      }
    }

    let wins = 0;
    const neededBoard = 5 - board.length;
    const sampleSize = Math.max(40, simulations);

    for (let i = 0; i < sampleSize; i++) {
      // Partial Fisher-Yates for 2 + neededBoard cards
      const pickCount = 2 + neededBoard;
      for (let k = 0; k < pickCount; k++) {
        const idx = k + secureRandomInt(remaining.length - k);
        const tmp = remaining[k];
        remaining[k] = remaining[idx];
        remaining[idx] = tmp;
      }
      const oppHole = [remaining[0], remaining[1]];
      const fullBoard = board.concat(remaining.slice(2, 2 + neededBoard));
      const heroEv = evaluate7Cards(hole.concat(fullBoard));
      const oppEv = evaluate7Cards(oppHole.concat(fullBoard));
      if (heroEv.score > oppEv.score) wins += 1;
      else if (heroEv.score === oppEv.score) wins += 0.5;
    }

    const equityPct = Math.round((wins / sampleSize) * 100);
    let tier = 'weak';
    if (currentEval.category >= 4 || equityPct >= 78) tier = 'monster';
    else if (currentEval.category >= 2 || equityPct >= 56) tier = 'strong';
    else if (currentEval.category >= 1 || equityPct >= 36) tier = 'fair';

    return {
      strength: Math.max(2, Math.min(99, equityPct)),
      tier,
      madeName: currentEval.label,
      category: currentEval.category,
      drawHint
    };
  }

  /**
   * Computes main pot and side pots from seat contributions.
   * Seats must have `{ seatIndex, totalContribution, folded }`.
   * Any single-eligible uncalled excess pot slice is marked `isUncalled: true`.
   */
  function calculateSidePots(seats) {
    const contributors = seats.filter(s => s.totalContribution > 0);
    if (contributors.length === 0) return [];

    const levels = Array.from(new Set(contributors.map(s => s.totalContribution))).sort((a, b) => a - b);
    const rawPots = [];
    let prev = 0;

    for (const lvl of levels) {
      let amount = 0;
      for (const s of contributors) {
        if (s.totalContribution > prev) {
          amount += Math.min(s.totalContribution, lvl) - prev;
        }
      }
      const eligibleSeats = contributors
        .filter(s => !s.folded && s.totalContribution >= lvl)
        .map(s => s.seatIndex)
        .sort((a, b) => a - b);

      if (amount > 0) {
        rawPots.push({ amount, eligibleSeats, capLevel: lvl });
      }
      prev = lvl;
    }

    // Merge consecutive slices that have the exact same eligibleSeats list
    const merged = [];
    for (const pot of rawPots) {
      const last = merged[merged.length - 1];
      if (
        last &&
        last.eligibleSeats.length === pot.eligibleSeats.length &&
        last.eligibleSeats.every((v, idx) => v === pot.eligibleSeats[idx])
      ) {
        last.amount += pot.amount;
        last.capLevel = pot.capLevel;
      } else {
        merged.push({ ...pot });
      }
    }
    return merged;
  }

  class PokerTableState {
    constructor(options = {}) {
      this.smallBlind = options.smallBlind || 10;
      this.bigBlind = options.bigBlind || 20;
      this.minBuyIn = options.minBuyIn || this.bigBlind * 20;
      this.maxBuyIn = options.maxBuyIn || this.bigBlind * 100;
      this.autoRebuyBots = options.autoRebuyBots !== false;

      this.handNumber = 0;
      this.dealerIndex = -1;
      this.sbIndex = -1;
      this.bbIndex = -1;
      this.turnIndex = -1;

      this.street = 'idle'; // 'idle' | 'preflop' | 'flop' | 'turn' | 'river' | 'showdown'
      this.isHandActive = false;
      this.isAllInRunout = false;

      this.deck = [];
      this.communityCards = [];
      this.pot = 0;
      this.sidePots = [];
      this.currentBet = 0;
      this.lastRaiseSize = this.bigBlind;
      this.lastHandResult = null;
      this.actionLog = [];

      this.seats = Array.from({ length: 6 }, (_, idx) => ({
        seatIndex: idx,
        id: `seat_${idx}`,
        name: idx === 0 ? 'You' : `Bot ${idx}`,
        isHuman: idx === 0,
        avatar: idx === 0 ? '😎' : '🤖',
        profileKey: null,
        chips: 0,
        holeCards: [],
        betThisRound: 0,
        totalContribution: 0,
        folded: false,
        allIn: false,
        sittingOut: true,
        actedSinceFullRaise: false,
        lastAction: ''
      }));
    }

    configureSeat(seatIndex, config) {
      const seat = this.seats[seatIndex];
      if (!seat) throw new Error(`Invalid seatIndex ${seatIndex}`);
      Object.assign(seat, config);
      seat.seatIndex = seatIndex;
      if (seat.chips > 0 && config.sittingOut === undefined) {
        seat.sittingOut = false;
      }
      return seat;
    }

    getTotalTableChips() {
      return this.seats.reduce((sum, s) => sum + s.chips, 0) + this.pot;
    }

    getActiveSeatedPlayers() {
      return this.seats.filter(s => !s.sittingOut && s.chips > 0);
    }

    getNonFoldedSeats() {
      return this.seats.filter(s => !s.sittingOut && !s.folded && (s.holeCards.length === 2 || s.totalContribution > 0));
    }

    nextMatchingSeat(fromIndex, predicate) {
      for (let offset = 1; offset <= 6; offset++) {
        const idx = (fromIndex + offset) % 6;
        if (predicate(this.seats[idx], idx)) return idx;
      }
      return -1;
    }

    rebuyBustedBots() {
      if (!this.autoRebuyBots) return;
      for (const seat of this.seats) {
        if (!seat.isHuman && !seat.sittingOut && seat.chips <= 0) {
          seat.chips = Math.round((this.minBuyIn + this.maxBuyIn) / 2);
          seat.lastAction = 'REBUY';
        }
      }
    }

    startHand() {
      this.rebuyBustedBots();
      const active = this.getActiveSeatedPlayers();
      if (active.length < 2) {
        throw new Error('Need at least 2 seated players with chips to start a hand');
      }

      this.handNumber += 1;
      this.deck = createShuffledDeck();
      this.communityCards = [];
      this.pot = 0;
      this.sidePots = [];
      this.currentBet = 0;
      this.lastRaiseSize = this.bigBlind;
      this.street = 'preflop';
      this.isHandActive = true;
      this.isAllInRunout = false;
      this.lastHandResult = null;
      this.actionLog = [];

      for (const s of this.seats) {
        s.holeCards = [];
        s.betThisRound = 0;
        s.totalContribution = 0;
        s.folded = s.sittingOut || s.chips <= 0;
        s.allIn = false;
        s.actedSinceFullRaise = false;
        s.lastAction = s.folded ? '' : '';
      }

      // Rotate dealer button clockwise among active players
      const startFrom = this.dealerIndex < 0 ? 5 : this.dealerIndex;
      this.dealerIndex = this.nextMatchingSeat(startFrom, s => !s.folded);

      const activeCount = active.length;
      if (activeCount === 2) {
        // Heads-up: dealer is Small Blind, other player is Big Blind
        this.sbIndex = this.dealerIndex;
        this.bbIndex = this.nextMatchingSeat(this.dealerIndex, s => !s.folded);
      } else {
        this.sbIndex = this.nextMatchingSeat(this.dealerIndex, s => !s.folded);
        this.bbIndex = this.nextMatchingSeat(this.sbIndex, s => !s.folded);
      }

      // Post blinds
      const sbPosted = this._postBlind(this.sbIndex, this.smallBlind, 'SB');
      const bbPosted = this._postBlind(this.bbIndex, this.bigBlind, 'BB');
      this.currentBet = Math.max(sbPosted, bbPosted);
      this.lastRaiseSize = this.bigBlind;

      // Deal 2 hole cards clockwise starting from SB
      for (let round = 0; round < 2; round++) {
        let cursor = this.sbIndex;
        for (let step = 0; step < activeCount; step++) {
          this.seats[cursor].holeCards.push(this.deck.pop());
          cursor = this.nextMatchingSeat(cursor, s => !s.folded);
        }
      }

      // First to act preflop: in heads-up, SB (dealer) acts first; otherwise UTG (left of BB)
      const firstPre = activeCount === 2 ? this.sbIndex : this.nextMatchingSeat(this.bbIndex, s => !s.folded);
      this.turnIndex = this._findNextActorFrom(firstPre, true);

      // Edge case: if blinds already put all but 0 or 1 players all-in
      if (this.turnIndex === -1) {
        this._handleBettingRoundComplete();
      }

      return this.getSnapshot();
    }

    _postBlind(seatIndex, amount, label) {
      const seat = this.seats[seatIndex];
      const posted = Math.min(seat.chips, amount);
      seat.chips -= posted;
      seat.betThisRound += posted;
      seat.totalContribution += posted;
      this.pot += posted;
      if (seat.chips === 0) seat.allIn = true;
      seat.lastAction = `${label} ${posted}`;
      this.actionLog.push({ seatIndex, name: seat.name, action: label, amount: posted, street: 'preflop' });
      return posted;
    }

    _findNextActorFrom(startIndex, includeStart = false) {
      for (let offset = includeStart ? 0 : 1; offset < 6; offset++) {
        const idx = (startIndex + offset) % 6;
        const s = this.seats[idx];
        if (!s.folded && !s.allIn && (!s.actedSinceFullRaise || s.betThisRound < this.currentBet)) {
          return idx;
        }
      }
      return -1;
    }

    getLegalActions(seatIndex) {
      const seat = this.seats[seatIndex];
      if (!this.isHandActive || seatIndex !== this.turnIndex || !seat || seat.folded || seat.allIn) {
        return null;
      }

      const toCall = Math.max(0, this.currentBet - seat.betThisRound);
      const callAmount = Math.min(seat.chips, toCall);
      const canCheck = toCall === 0;
      const canCall = toCall > 0 && seat.chips > 0;
      const maxBetTo = seat.betThisRound + seat.chips;

      // Short all-in non-reopening rule: a player who already acted since the last full raise
      // can only call or fold when facing a short all-in (< min raise increment)
      const canReopen = !seat.actedSinceFullRaise;
      const minRaiseIncrement = Math.max(this.bigBlind, this.lastRaiseSize);
      const rawMinRaiseTo = this.currentBet === 0 ? this.bigBlind : this.currentBet + minRaiseIncrement;

      const canBetOrRaise = canReopen && seat.chips > toCall;
      const minRaiseTo = Math.min(maxBetTo, rawMinRaiseTo);

      return {
        seatIndex,
        canFold: !canCheck,
        canFoldAnytime: true,
        canCheck,
        canCall,
        callAmount,
        canBet: this.currentBet === 0 && canBetOrRaise,
        canRaise: this.currentBet > 0 && canBetOrRaise,
        minRaiseTo,
        maxRaiseTo: maxBetTo,
        currentBet: this.currentBet,
        toCall
      };
    }

    applyAction(seatIndex, actionType, targetBetTo = 0) {
      const legal = this.getLegalActions(seatIndex);
      if (!legal) {
        throw new Error(`Illegal turn or action for seat ${seatIndex}`);
      }

      const seat = this.seats[seatIndex];
      const act = String(actionType).toLowerCase();

      if (act === 'fold') {
        seat.folded = true;
        seat.actedSinceFullRaise = true;
        seat.lastAction = 'FOLD';
        this.actionLog.push({ seatIndex, name: seat.name, action: 'fold', amount: 0, street: this.street });
      } else if (act === 'check') {
        if (!legal.canCheck) {
          throw new Error(`Seat ${seatIndex} cannot check when facing ${legal.toCall}`);
        }
        seat.actedSinceFullRaise = true;
        seat.lastAction = 'CHECK';
        this.actionLog.push({ seatIndex, name: seat.name, action: 'check', amount: 0, street: this.street });
      } else if (act === 'call') {
        if (!legal.canCall) {
          if (legal.canCheck) return this.applyAction(seatIndex, 'check', 0);
          throw new Error(`Seat ${seatIndex} cannot call`);
        }
        const paid = legal.callAmount;
        seat.chips -= paid;
        seat.betThisRound += paid;
        seat.totalContribution += paid;
        this.pot += paid;
        if (seat.chips === 0) {
          seat.allIn = true;
          seat.lastAction = `ALL-IN ${seat.betThisRound}`;
        } else {
          seat.lastAction = `CALL ${paid}`;
        }
        seat.actedSinceFullRaise = true;
        this.actionLog.push({ seatIndex, name: seat.name, action: 'call', amount: paid, street: this.street });
      } else if (act === 'bet' || act === 'raise' || act === 'allin') {
        if (act !== 'allin' && !legal.canBet && !legal.canRaise) {
          // Fallback to call if player is raise-capped after a short all-in
          return this.applyAction(seatIndex, legal.canCall ? 'call' : 'check', 0);
        }
        if (act === 'allin' && !legal.canBet && !legal.canRaise) {
          return this.applyAction(seatIndex, legal.canCall ? 'call' : 'check', 0);
        }

        let desiredTotal = act === 'allin' ? legal.maxRaiseTo : Math.floor(Number(targetBetTo) || legal.minRaiseTo);
        if (desiredTotal > legal.maxRaiseTo) desiredTotal = legal.maxRaiseTo;
        if (desiredTotal < legal.minRaiseTo && desiredTotal < legal.maxRaiseTo) {
          desiredTotal = legal.minRaiseTo;
        }

        const added = desiredTotal - seat.betThisRound;
        if (added <= 0) {
          return this.applyAction(seatIndex, legal.canCheck ? 'check' : 'call', 0);
        }

        const prevCurrentBet = this.currentBet;
        const deltaOverCurrent = desiredTotal - prevCurrentBet;
        const isFullRaise = deltaOverCurrent >= Math.max(this.bigBlind, this.lastRaiseSize) || prevCurrentBet === 0 && deltaOverCurrent >= this.bigBlind;

        seat.chips -= added;
        seat.betThisRound = desiredTotal;
        seat.totalContribution += added;
        this.pot += added;

        if (desiredTotal > prevCurrentBet) {
          this.currentBet = desiredTotal;
        }
        if (isFullRaise && deltaOverCurrent > 0) {
          this.lastRaiseSize = deltaOverCurrent;
          // Reopen raising rights for all other non-folded, non-all-in seats
          for (const other of this.seats) {
            if (other.seatIndex !== seatIndex && !other.folded && !other.allIn) {
              other.actedSinceFullRaise = false;
            }
          }
        }
        seat.actedSinceFullRaise = true;

        if (seat.chips === 0) {
          seat.allIn = true;
          seat.lastAction = `ALL-IN ${desiredTotal}`;
        } else {
          seat.lastAction = prevCurrentBet === 0 ? `BET ${desiredTotal}` : `RAISE ${desiredTotal}`;
        }

        this.actionLog.push({
          seatIndex,
          name: seat.name,
          action: seat.allIn ? 'allin' : (prevCurrentBet === 0 ? 'bet' : 'raise'),
          amount: desiredTotal,
          street: this.street
        });
      } else {
        throw new Error(`Unknown action type: ${actionType}`);
      }

      // Check immediate fold-win (only 1 non-folded player remains)
      const nonFolded = this.seats.filter(s => !s.folded);
      if (nonFolded.length === 1) {
        this._awardFoldWin(nonFolded[0]);
        return this.getSnapshot();
      }

      // Advance turn or finish street
      const nextActor = this._findNextActorFrom(seatIndex, false);
      if (nextActor !== -1) {
        this.turnIndex = nextActor;
      } else {
        this._handleBettingRoundComplete();
      }

      return this.getSnapshot();
    }

    _refundUncalledExcess() {
      const nonFolded = this.seats.filter(s => !s.folded);
      if (nonFolded.length === 0) return;
      const sorted = this.seats
        .filter(s => s.totalContribution > 0)
        .slice()
        .sort((a, b) => b.totalContribution - a.totalContribution);

      if (sorted.length >= 2 && sorted[0].totalContribution > sorted[1].totalContribution) {
        const leader = sorted[0];
        const excess = leader.totalContribution - sorted[1].totalContribution;
        leader.totalContribution -= excess;
        leader.betThisRound = Math.max(0, leader.betThisRound - excess);
        leader.chips += excess;
        this.pot -= excess;
      }
    }

    _awardFoldWin(winnerSeat) {
      this._refundUncalledExcess();
      const amount = this.pot;
      winnerSeat.chips += amount;
      winnerSeat.lastAction = `WON ${amount}`;
      this.pot = 0;
      this.sidePots = [];
      this.street = 'showdown';
      this.isHandActive = false;
      this.turnIndex = -1;

      this.lastHandResult = {
        type: 'fold_win',
        totalPot: amount,
        winners: [{
          seatIndex: winnerSeat.seatIndex,
          name: winnerSeat.name,
          amount,
          handLabel: 'Opponents Folded',
          best5Indices: []
        }],
        potBreakdowns: [{ potName: 'Main Pot', amount, winners: [winnerSeat.seatIndex] }],
        showdownRevealed: false
      };
    }

    _handleBettingRoundComplete() {
      this._refundUncalledExcess();
      this.sidePots = calculateSidePots(this.seats);

      // Reset round bets for next street
      for (const s of this.seats) {
        s.betThisRound = 0;
        s.actedSinceFullRaise = false;
        if (!s.folded && !s.allIn) s.lastAction = '';
      }
      this.currentBet = 0;
      this.lastRaiseSize = this.bigBlind;

      const nonFolded = this.seats.filter(s => !s.folded);
      const canActCount = nonFolded.filter(s => !s.allIn).length;

      if (this.street === 'river') {
        this._resolveShowdown();
        return;
      }

      if (canActCount <= 1) {
        // All-in runout! Enter runout mode so UI can animate street-by-street or caller can call resolveRunoutAll()
        this.isAllInRunout = true;
        this.turnIndex = -1;
        return;
      }

      this._dealNextStreet();

      // Postflop turn order: first active non-all-in player clockwise after dealer button
      this.turnIndex = this._findNextActorFrom(this.dealerIndex, false);
      if (this.turnIndex === -1) {
        this.isAllInRunout = true;
      }
    }

    _dealNextStreet() {
      if (this.street === 'preflop') {
        this.deck.pop(); // burn
        this.communityCards.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
        this.street = 'flop';
      } else if (this.street === 'flop') {
        this.deck.pop(); // burn
        this.communityCards.push(this.deck.pop());
        this.street = 'turn';
      } else if (this.street === 'turn') {
        this.deck.pop(); // burn
        this.communityCards.push(this.deck.pop());
        this.street = 'river';
      }
    }

    advanceRunoutStep() {
      if (!this.isHandActive || !this.isAllInRunout) return this.getSnapshot();
      if (this.communityCards.length < 5) {
        this._dealNextStreet();
        if (this.street === 'river') {
          // Caller can call advanceRunoutStep once more or showdown happens after brief pause
          return this.getSnapshot();
        }
        return this.getSnapshot();
      }
      this._resolveShowdown();
      return this.getSnapshot();
    }

    resolveRunoutAll() {
      while (this.isHandActive && this.isAllInRunout) {
        if (this.communityCards.length < 5) {
          this._dealNextStreet();
        } else {
          this._resolveShowdown();
          break;
        }
      }
      return this.getSnapshot();
    }

    _resolveShowdown() {
      while (this.communityCards.length < 5) {
        this._dealNextStreet();
      }
      this._refundUncalledExcess();

      const pots = calculateSidePots(this.seats);
      const nonFolded = this.seats.filter(s => !s.folded);

      const evalBySeat = new Map();
      for (const s of nonFolded) {
        evalBySeat.set(s.seatIndex, evaluate7Cards(s.holeCards.concat(this.communityCards)));
      }

      const totalWinnings = new Map();
      const potBreakdowns = [];

      pots.forEach((pot, idx) => {
        const eligible = pot.eligibleSeats.filter(si => evalBySeat.has(si));
        if (eligible.length === 0) return;

        let bestScore = -1;
        let potWinners = [];
        for (const si of eligible) {
          const sc = evalBySeat.get(si).score;
          if (sc > bestScore) {
            bestScore = sc;
            potWinners = [si];
          } else if (sc === bestScore) {
            potWinners.push(si);
          }
        }

        // Order tied winners clockwise starting immediately left of dealer for odd-chip rule
        potWinners.sort((a, b) => {
          const distA = (a - this.dealerIndex - 1 + 6) % 6;
          const distB = (b - this.dealerIndex - 1 + 6) % 6;
          return distA - distB;
        });

        const baseShare = Math.floor(pot.amount / potWinners.length);
        let remainder = pot.amount % potWinners.length;

        for (const wi of potWinners) {
          const extra = remainder > 0 ? 1 : 0;
          if (remainder > 0) remainder--;
          const won = baseShare + extra;
          this.seats[wi].chips += won;
          totalWinnings.set(wi, (totalWinnings.get(wi) || 0) + won);
        }

        potBreakdowns.push({
          potName: idx === 0 ? 'Main Pot' : `Side Pot ${idx}`,
          amount: pot.amount,
          winners: potWinners
        });
      });

      const totalPotDistributed = pots.reduce((sum, p) => sum + p.amount, 0);
      this.pot = 0;
      this.sidePots = [];
      this.street = 'showdown';
      this.isHandActive = false;
      this.isAllInRunout = false;
      this.turnIndex = -1;

      const winnersSummary = [];
      for (const [si, amt] of totalWinnings.entries()) {
        const ev = evalBySeat.get(si);
        this.seats[si].lastAction = `WON ${amt}`;
        winnersSummary.push({
          seatIndex: si,
          name: this.seats[si].name,
          amount: amt,
          handLabel: ev.label,
          category: ev.category,
          best5Indices: ev.best5Indices
        });
      }

      const evaluations = {};
      for (const [si, ev] of evalBySeat.entries()) {
        evaluations[si] = {
          label: ev.label,
          name: ev.name,
          category: ev.category,
          score: ev.score,
          best5Indices: ev.best5Indices
        };
      }

      this.lastHandResult = {
        type: 'showdown',
        totalPot: totalPotDistributed,
        winners: winnersSummary,
        potBreakdowns,
        evaluations,
        showdownRevealed: true
      };
    }

    getSnapshot() {
      return {
        handNumber: this.handNumber,
        smallBlind: this.smallBlind,
        bigBlind: this.bigBlind,
        dealerIndex: this.dealerIndex,
        sbIndex: this.sbIndex,
        bbIndex: this.bbIndex,
        turnIndex: this.turnIndex,
        street: this.street,
        isHandActive: this.isHandActive,
        isAllInRunout: this.isAllInRunout,
        communityCards: this.communityCards.slice(),
        pot: this.pot,
        sidePots: this.sidePots.slice(),
        currentBet: this.currentBet,
        lastRaiseSize: this.lastRaiseSize,
        lastHandResult: this.lastHandResult,
        seats: this.seats.map(s => ({ ...s, holeCards: s.holeCards.slice() }))
      };
    }
  }

  return {
    SUITS,
    SUIT_SYMBOLS,
    RANKS,
    RANK_LABELS,
    HAND_CATEGORY_NAMES,
    makeCard,
    parseCard,
    createShuffledDeck,
    evaluate5Cards,
    evaluate7Cards,
    compareHands,
    getHandStrength,
    calculateSidePots,
    PokerTableState
  };
}));
