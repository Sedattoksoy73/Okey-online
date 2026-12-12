'use strict';

const COLORS = ['sari', 'mavi', 'siyah', 'kirmizi'];
const COLOR_LABELS = {
  sari: 'Sarı',
  mavi: 'Mavi',
  siyah: 'Siyah',
  kirmizi: 'Kırmızı',
  sahte: 'Sahte Okey',
};

/**
 * 106 taşlık klasik Okey destesi oluşturur.
 * 4 renk × 1-13 × 2 adet = 104 taş + 2 sahte okey.
 */
function createDeck() {
  const deck = [];
  let id = 0;
  for (let copy = 0; copy < 2; copy++) {
    for (const color of COLORS) {
      for (let number = 1; number <= 13; number++) {
        deck.push({ id: id++, color, number, isFake: false });
      }
    }
  }
  deck.push({ id: id++, color: 'sahte', number: 0, isFake: true });
  deck.push({ id: id++, color: 'sahte', number: 0, isFake: true });
  return deck;
}

function shuffle(array) {
  const arr = array.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Gösterge taşına göre Okey (joker) bilgisini döner.
 * Gösterge 13 ise Okey 1'dir.
 */
function getOkeyInfo(indicatorTile) {
  const okeyNumber = indicatorTile.number === 13 ? 1 : indicatorTile.number + 1;
  return {
    color: indicatorTile.color,
    number: okeyNumber,
  };
}

function isOkeyTile(tile, okeyInfo) {
  if (!tile || tile.isFake) return false;
  return tile.color === okeyInfo.color && tile.number === okeyInfo.number;
}

/**
 * Taşın gerçek oyun değerini döner (Sahte okey -> Okey taşının rengi ve sayısı).
 */
function getEffectiveTile(tile, okeyInfo) {
  if (tile.isFake) {
    return {
      color: okeyInfo.color,
      number: okeyInfo.number,
      isJoker: false,
      original: tile,
    };
  }
  if (isOkeyTile(tile, okeyInfo)) {
    return {
      color: tile.color,
      number: tile.number,
      isJoker: true,
      original: tile,
    };
  }
  return {
    color: tile.color,
    number: tile.number,
    isJoker: false,
    original: tile,
  };
}

/**
 * Verilen 14 taşlık elin tamamen geçerli perlere (grup veya seri) ayrılıp
 * ayrılamadığını kontrol eder. Geçerliyse per listesini, değilse null döner.
 */
function findWinningMelds(tiles, okeyInfo) {
  if (!Array.isArray(tiles) || tiles.length !== 14) return null;

  // 4 renk x 13 sayı için taş listesi
  const buckets = Array.from({ length: 4 }, () =>
    Array.from({ length: 14 }, () => [])
  );
  const jokers = [];

  for (const tile of tiles) {
    const eff = getEffectiveTile(tile, okeyInfo);
    if (eff.isJoker) {
      jokers.push(tile);
    } else {
      const cIdx = COLORS.indexOf(eff.color);
      if (cIdx === -1 || eff.number < 1 || eff.number > 13) return null;
      buckets[cIdx][eff.number].push(tile);
    }
  }

  function findFirstRemaining() {
    for (let c = 0; c < 4; c++) {
      for (let n = 1; n <= 13; n++) {
        if (buckets[c][n].length > 0) return { c, n };
      }
    }
    return null;
  }

  function backtrack(jokerIdx, resultMelds) {
    const first = findFirstRemaining();
    if (!first) {
      // Kalan joker varsa tek başına per oluşturamaz
      if (jokerIdx === jokers.length) {
        return resultMelds.slice();
      }
      return null;
    }

    const { c, n } = first;
    const availJokers = jokers.length - jokerIdx;

    // 1) GRUP DENEMELERİ (aynı sayı n, farklı renkler, boyut 3 veya 4)
    const otherColors = [];
    for (let oc = 0; oc < 4; oc++) {
      if (oc !== c && buckets[oc][n].length > 0) {
        otherColors.push(oc);
      }
    }

    // 3'lü ve 4'lü grup kombinasyonları
    const maxOther = otherColors.length;
    // Alt kümeler: en az (3 - 1 - availJokers) diğer renk, en fazla 3 diğer renk
    for (let mask = 0; mask < (1 << maxOther); mask++) {
      const chosenColors = [c];
      for (let bit = 0; bit < maxOther; bit++) {
        if (mask & (1 << bit)) chosenColors.push(otherColors[bit]);
      }
      const realCount = chosenColors.length;
      for (const targetSize of [3, 4]) {
        const neededJokers = targetSize - realCount;
        if (neededJokers < 0 || neededJokers > availJokers) continue;

        // Taşları al
        const meldTiles = [];
        for (const col of chosenColors) {
          meldTiles.push(buckets[col][n].pop());
        }
        for (let j = 0; j < neededJokers; j++) {
          meldTiles.push(jokers[jokerIdx + j]);
        }

        resultMelds.push({ type: 'group', tiles: meldTiles });
        const solved = backtrack(jokerIdx + neededJokers, resultMelds);
        if (solved) return solved;
        resultMelds.pop();

        // Geri koy
        for (let i = chosenColors.length - 1; i >= 0; i--) {
          buckets[chosenColors[i]][n].push(meldTiles[i]);
        }
      }
    }

    // 2) SERİ DENEMELERİ (aynı renk c, ardışık sayılar, en az 3 taş, 13->1 dönmez)
    const minStart = Math.max(1, n - availJokers);
    for (let start = minStart; start <= n; start++) {
      for (let end = Math.max(n, start + 2); end <= 13; end++) {
        let neededJokers = 0;
        let possible = true;
        for (let num = start; num <= end; num++) {
          if (buckets[c][num].length === 0) {
            neededJokers++;
            if (neededJokers > availJokers) {
              possible = false;
              break;
            }
          }
        }
        if (!possible) continue;

        const meldTiles = [];
        const poppedNums = [];
        let jOffset = 0;
        for (let num = start; num <= end; num++) {
          if (buckets[c][num].length > 0) {
            meldTiles.push(buckets[c][num].pop());
            poppedNums.push(num);
          } else {
            meldTiles.push(jokers[jokerIdx + jOffset]);
            jOffset++;
          }
        }

        resultMelds.push({ type: 'run', tiles: meldTiles });
        const solved = backtrack(jokerIdx + neededJokers, resultMelds);
        if (solved) return solved;
        resultMelds.pop();

        // Geri koy
        let pIdx = poppedNums.length - 1;
        for (let i = meldTiles.length - 1; i >= 0; i--) {
          if (!isOkeyTile(meldTiles[i], okeyInfo)) {
            buckets[c][poppedNums[pIdx--]].push(meldTiles[i]);
          }
        }
      }
    }

    return null;
  }

  return backtrack(0, []);
}

/**
 * Verilen 14 taşlık elin 7 çiftten oluşup oluşmadığını kontrol eder.
 * Geçerliyse çiftlerin listesini, değilse null döner.
 */
function findWinningPairs(tiles, okeyInfo) {
  if (!Array.isArray(tiles) || tiles.length !== 14) return null;

  const map = new Map();
  const jokers = [];

  for (const tile of tiles) {
    const eff = getEffectiveTile(tile, okeyInfo);
    if (eff.isJoker) {
      jokers.push(tile);
    } else {
      const key = `${eff.color}-${eff.number}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(tile);
    }
  }

  const pairs = [];
  const singles = [];

  for (const list of map.values()) {
    if (list.length === 2) {
      pairs.push([list[0], list[1]]);
    } else if (list.length === 1) {
      singles.push(list[0]);
    } else {
      // 2'den fazla aynı taş varsa (olmaz ama güvenlik)
      return null;
    }
  }

  let jIdx = 0;
  for (const single of singles) {
    if (jIdx < jokers.length) {
      pairs.push([single, jokers[jIdx++]]);
    } else {
      return null;
    }
  }

  while (jIdx + 1 < jokers.length) {
    pairs.push([jokers[jIdx], jokers[jIdx + 1]]);
    jIdx += 2;
  }

  if (jIdx !== jokers.length || pairs.length !== 7) return null;
  return pairs;
}

/**
 * 15 taşlık elden hangi taşı atınca bitirilebileceğini veya belirli bir
 * atılacak taş ile bitirilip bitirilemeyeceğini kontrol eder.
 */
function checkFinishWithDiscard(hand15, discardTileId, okeyInfo) {
  if (!Array.isArray(hand15) || hand15.length !== 15) {
    return { valid: false, reason: 'Bitirmek için elinizde 15 taş olmalıdır.' };
  }

  const idx = hand15.findIndex((t) => t.id === discardTileId);
  if (idx === -1) {
    return { valid: false, reason: 'Atılacak taş elinizde bulunamadı.' };
  }

  const discardedTile = hand15[idx];
  const remaining14 = hand15.filter((_, i) => i !== idx);
  const discardedOkey = isOkeyTile(discardedTile, okeyInfo);

  // Önce normal per kontrolü
  const melds = findWinningMelds(remaining14, okeyInfo);
  if (melds) {
    const points = 2 * (discardedOkey ? 2 : 1);
    return {
      valid: true,
      winType: 'normal',
      discardedOkey,
      points,
      melds: melds.map((m) => m.tiles),
      discardedTile,
    };
  }

  // Sonra 7 çift kontrolü
  const pairs = findWinningPairs(remaining14, okeyInfo);
  if (pairs) {
    const points = 4 * (discardedOkey ? 2 : 1);
    return {
      valid: true,
      winType: 'cift',
      discardedOkey,
      points,
      melds: pairs,
      discardedTile,
    };
  }

  return {
    valid: false,
    reason: 'Kalan 14 taş geçerli perlere veya 7 çifte ayrılmıyor.',
  };
}

/**
 * Yeni bir Okey eli başlatır (4 koltuk için taşları dağıtır).
 */
function createRoundState({ startingSeat = 0, mode = 'tekli', scores = [0, 0, 0, 0], teamScores = [0, 0] } = {}) {
  let shuffled = shuffle(createDeck());

  // Gösterge taşı sahte okey olamaz
  let indicatorIndex = shuffled.findIndex((t) => !t.isFake);
  const indicator = shuffled.splice(indicatorIndex, 1)[0];
  const okeyInfo = getOkeyInfo(indicator);

  const hands = [[], [], [], []];
  for (let seat = 0; seat < 4; seat++) {
    const count = seat === startingSeat ? 15 : 14;
    hands[seat] = shuffled.splice(0, count);
  }

  return {
    mode, // 'tekli' | 'esli'
    indicator,
    okeyInfo,
    deck: shuffled,
    hands,
    discards: [[], [], [], []], // Her oyuncunun attığı taşlar
    currentTurn: startingSeat,
    startingSeat,
    turnPhase: 'discard', // Başlayan oyuncu ilk turda çekmeden taş atar
    scores: scores.slice(),
    teamScores: teamScores.slice(),
    status: 'playing', // 'playing' | 'finished' | 'draw'
    winnerInfo: null,
  };
}

/**
 * Solundaki oyuncunun koltuk indeksi (saat yönü tersi akışta bir önceki oyuncu).
 * Akış: 0 -> 1 -> 2 -> 3 -> 0
 */
function getLeftSeat(seat) {
  return (seat + 3) % 4;
}

/**
 * Ortadaki desteden taş çeker.
 */
function drawFromDeck(state, seat) {
  if (state.status !== 'playing') return { ok: false, reason: 'Oyun devam etmiyor.' };
  if (state.currentTurn !== seat) return { ok: false, reason: 'Sıra sizde değil.' };
  if (state.turnPhase !== 'draw') return { ok: false, reason: 'Önce taş atmalısınız.' };
  if (state.deck.length === 0) {
    state.status = 'draw';
    state.winnerInfo = { winType: 'draw', reason: 'Destede taş kalmadı. El berabere bitti.' };
    return { ok: true, drawEmpty: true };
  }

  const tile = state.deck.pop();
  state.hands[seat].push(tile);
  state.turnPhase = 'discard';
  return { ok: true, tile, source: 'deck' };
}

/**
 * Solundaki oyuncunun attığı son taşı alır.
 */
function drawFromDiscard(state, seat) {
  if (state.status !== 'playing') return { ok: false, reason: 'Oyun devam etmiyor.' };
  if (state.currentTurn !== seat) return { ok: false, reason: 'Sıra sizde değil.' };
  if (state.turnPhase !== 'draw') return { ok: false, reason: 'Önce taş atmalısınız.' };

  const leftSeat = getLeftSeat(seat);
  const leftDiscards = state.discards[leftSeat];
  if (leftDiscards.length === 0) {
    return { ok: false, reason: 'Solunuzdaki oyuncuda alınacak taş yok.' };
  }

  const tile = leftDiscards.pop();
  state.hands[seat].push(tile);
  state.turnPhase = 'discard';
  return { ok: true, tile, source: 'discard', fromSeat: leftSeat };
}

/**
 * Elindeki bir taşı atar ve sırayı sonraki oyuncuya geçirir.
 */
function discardTile(state, seat, tileId) {
  if (state.status !== 'playing') return { ok: false, reason: 'Oyun devam etmiyor.' };
  if (state.currentTurn !== seat) return { ok: false, reason: 'Sıra sizde değil.' };
  if (state.turnPhase !== 'discard') return { ok: false, reason: 'Önce taş çekmelisiniz.' };

  const hand = state.hands[seat];
  const idx = hand.findIndex((t) => t.id === tileId);
  if (idx === -1) return { ok: false, reason: 'Taş elinizde bulunamadı.' };

  const [tile] = hand.splice(idx, 1);
  state.discards[seat].push(tile);

  // Deste tükendiyse ve son taş atıldıysa el berabere biter
  if (state.deck.length === 0) {
    state.status = 'draw';
    state.winnerInfo = {
      winType: 'draw',
      reason: 'Ortadaki deste tükendi! El berabere bitti.',
    };
    return { ok: true, tile, roundEnded: true, draw: true };
  }

  state.currentTurn = (seat + 1) % 4;
  state.turnPhase = 'draw';
  return { ok: true, tile, roundEnded: false };
}

/**
 * Bir oyuncunun bitirme isteğini doğrular ve oyunu sonlandırır.
 */
function finishRound(state, seat, discardTileId) {
  if (state.status !== 'playing') return { ok: false, reason: 'Oyun devam etmiyor.' };
  if (state.currentTurn !== seat) return { ok: false, reason: 'Sıra sizde değil.' };
  if (state.turnPhase !== 'discard') return { ok: false, reason: 'Bitirmek için önce taş çekmelisiniz.' };

  const check = checkFinishWithDiscard(state.hands[seat], discardTileId, state.okeyInfo);
  if (!check.valid) {
    return { ok: false, reason: check.reason };
  }

  // Taşı elden çıkarıp atık kutusuna koy
  const idx = state.hands[seat].findIndex((t) => t.id === discardTileId);
  state.hands[seat].splice(idx, 1);
  state.discards[seat].push(check.discardedTile);

  // Puan ekle
  state.scores[seat] += check.points;
  const teamIndex = seat % 2; // 0 & 2 -> Takım A (0), 1 & 3 -> Takım B (1)
  state.teamScores[teamIndex] += check.points;

  state.status = 'finished';
  state.winnerInfo = {
    seat,
    teamIndex,
    winType: check.winType,
    discardedOkey: check.discardedOkey,
    points: check.points,
    melds: check.melds,
    discardedTile: check.discardedTile,
  };

  return { ok: true, winnerInfo: state.winnerInfo };
}

/**
 * Tekli bir perin (grup veya seri) geçerli olup olmadığını kontrol eder (bot ve yardımcı).
 */
function isValidSingleMeld(tiles, okeyInfo) {
  if (!Array.isArray(tiles) || tiles.length < 3 || tiles.length > 13) return false;
  const regulars = [];
  let jokerCount = 0;
  for (const t of tiles) {
    const eff = getEffectiveTile(t, okeyInfo);
    if (eff.isJoker) jokerCount++;
    else regulars.push(eff);
  }

  if (regulars.length === 0) return false;

  // Grup kontrolü (3 veya 4 taş, aynı sayı, farklı renk)
  if (tiles.length <= 4) {
    const num = regulars[0].number;
    const colors = new Set(regulars.map((r) => r.color));
    if (regulars.every((r) => r.number === num) && colors.size === regulars.length) {
      return true;
    }
  }

  // Seri kontrolü (aynı renk, ardışık sayılar, 13->1 dönmez)
  const color = regulars[0].color;
  if (!regulars.every((r) => r.color === color)) return false;

  const nums = regulars.map((r) => r.number).sort((a, b) => a - b);
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] === nums[i - 1]) return false;
  }

  const minN = nums[0];
  const maxN = nums[nums.length - 1];
  const span = maxN - minN + 1;
  if (span > tiles.length) return false;
  // Başlangıç ve bitiş 1..13 sınırları içinde kalabilir mi?
  const extraJokers = tiles.length - span;
  // Minimum 1'den aşağı düşemez ve 13'ten yukarı çıkamaz
  const maxPossibleExtend = (minN - 1) + (13 - maxN);
  return extraJokers <= maxPossibleExtend;
}

module.exports = {
  COLORS,
  COLOR_LABELS,
  createDeck,
  shuffle,
  getOkeyInfo,
  isOkeyTile,
  getEffectiveTile,
  findWinningMelds,
  findWinningPairs,
  checkFinishWithDiscard,
  createRoundState,
  getLeftSeat,
  drawFromDeck,
  drawFromDiscard,
  discardTile,
  finishRound,
  isValidSingleMeld,
};
