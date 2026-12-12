'use strict';

const game = require('./game');

/**
 * Eldeki taşları değerlendirir:
 * - Tam perlerdeki taş sayısı (en yüksek ağırlık)
 * - İkili potansiyeller (ardışık aynı renk, 1 boşluklu aynı renk, aynı sayı farklı renk, çift)
 * - Okey (joker) sayısı
 */
function evaluateHand(tiles, okeyInfo, difficulty = 1) {
  const regulars = [];
  let jokerCount = 0;

  for (const t of tiles) {
    const eff = game.getEffectiveTile(t, okeyInfo);
    if (eff.isJoker) {
      jokerCount++;
    } else {
      regulars.push({ ...eff, id: t.id });
    }
  }

  // Tam perleri bul (basit açgözlü + kapsamlı arama: 3-4'lü gruplar ve 3+ seriler)
  const used = new Set();
  let completeMeldTiles = 0;

  // 1) Aynı renk ardışık seriler (en uzunlardan başla)
  for (const color of game.COLORS) {
    const byNum = new Map();
    for (const r of regulars) {
      if (r.color === color && !used.has(r.id)) {
        if (!byNum.has(r.number)) byNum.set(r.number, r);
      }
    }
    let streak = [];
    for (let n = 1; n <= 13; n++) {
      if (byNum.has(n)) {
        streak.push(byNum.get(n));
      } else {
        if (streak.length >= 3) {
          streak.forEach((x) => used.add(x.id));
          completeMeldTiles += streak.length;
        }
        streak = [];
      }
    }
    if (streak.length >= 3) {
      streak.forEach((x) => used.add(x.id));
      completeMeldTiles += streak.length;
    }
  }

  // 2) Aynı sayı farklı renk gruplar (3 veya 4)
  for (let n = 1; n <= 13; n++) {
    const group = [];
    const seenColors = new Set();
    for (const r of regulars) {
      if (r.number === n && !used.has(r.id) && !seenColors.has(r.color)) {
        seenColors.add(r.color);
        group.push(r);
      }
    }
    if (group.length >= 3) {
      group.forEach((x) => used.add(x.id));
      completeMeldTiles += group.length;
    }
  }

  // Kalan (per olmamış) taşlar arasında potansiyel hesapla
  const leftover = regulars.filter((r) => !used.has(r.id));
  let partialScore = 0;
  let pairCount = 0;

  // Çift sayımı (tüm elde)
  const pairMap = new Map();
  for (const r of regulars) {
    const key = `${r.color}-${r.number}`;
    pairMap.set(key, (pairMap.get(key) || 0) + 1);
  }
  for (const cnt of pairMap.values()) {
    if (cnt >= 2) pairCount++;
  }

  // Kalan taşlarda ikili bağlantılar
  for (let i = 0; i < leftover.length; i++) {
    for (let j = i + 1; j < leftover.length; j++) {
      const a = leftover[i];
      const b = leftover[j];
      if (a.color === b.color) {
        const diff = Math.abs(a.number - b.number);
        if (diff === 1) partialScore += 4; // Ardışık ikili (örn. 5-6)
        else if (diff === 2) partialScore += 2; // 1 boşluklu (örn. 5-7)
        else if (diff === 0) partialScore += 3; // Çift
      } else if (a.number === b.number) {
        partialScore += 3.5; // Farklı renk aynı sayı ikilisi
      }
    }
  }

  // Çift gitme eğilimi (5+ çift varsa çift ağırlığını artır)
  const pairBonus = pairCount >= 4 ? pairCount * 4.5 : pairCount * 1.5;
  const jokerWeight = difficulty >= 2 ? 25 : 20;

  return {
    score: completeMeldTiles * 10 + partialScore + pairBonus + jokerCount * jokerWeight,
    completeMeldTiles,
    pairCount,
  };
}

/**
 * Verilen 15 taşlık elde bitirme imkânı varsa { tileId, check } döner.
 */
function findBestFinish(hand15, okeyInfo) {
  let best = null;
  for (const tile of hand15) {
    const check = game.checkFinishWithDiscard(hand15, tile.id, okeyInfo);
    if (check.valid) {
      if (!best || check.points > best.check.points) {
        best = { tileId: tile.id, check };
      }
    }
  }
  return best;
}

/**
 * Botun taş çekme kararını verir: 'discard' (soldan al) veya 'deck' (ortadan çek).
 */
function decideDraw(hand14, leftDiscardTile, okeyInfo, difficulty = 1) {
  if (!leftDiscardTile) return 'deck';

  // Okey taşı atıldıysa hemen al
  if (game.isOkeyTile(leftDiscardTile, okeyInfo)) {
    return 'discard';
  }

  const hand15 = [...hand14, leftDiscardTile];

  // Alınca hemen bitiriyorsa kesinlikle al
  if (findBestFinish(hand15, okeyInfo)) {
    return 'discard';
  }

  // Alınca tam per sayısı artıyor mu?
  const before = evaluateHand(hand14, okeyInfo, difficulty);
  const after = evaluateHand(hand15, okeyInfo, difficulty);

  if (after.completeMeldTiles > before.completeMeldTiles) {
    return 'discard';
  }

  // Çift gidiyorsa ve çift tamamlıyorsa al
  if (before.pairCount >= 4 && after.pairCount > before.pairCount) {
    return 'discard';
  }

  return 'deck';
}

/**
 * Botun atılacak taş veya bitirme kararını verir.
 * Dönen değer: { action: 'finish' | 'discard', tileId }
 */
function decideDiscard(hand15, okeyInfo, difficulty = 1) {
  // 1) Bitirebiliyorsa hemen bitir
  const finish = findBestFinish(hand15, okeyInfo);
  if (finish) {
    return { action: 'finish', tileId: finish.tileId };
  }

  // 2) En az işe yarayan taşı bul (atıldığında kalan 14 taşın puanı en yüksek olan)
  let bestTileId = hand15[0].id;
  let bestRemainingScore = -Infinity;

  for (let i = 0; i < hand15.length; i++) {
    const candidate = hand15[i];
    const remaining14 = hand15.filter((_, idx) => idx !== i);
    const evalRes = evaluateHand(remaining14, okeyInfo, difficulty);

    let score = evalRes.score;
    // Okey taşını atmamaya çalış
    if (game.isOkeyTile(candidate, okeyInfo)) {
      score -= 1000;
    }
    // Orta sayılar (5-9) kenar sayılara (1, 13) göre biraz daha değerlidir
    const eff = game.getEffectiveTile(candidate, okeyInfo);
    if (!eff.isJoker) {
      const centerDist = Math.abs(eff.number - 7);
      score += centerDist * 0.05; // Kenarları atmayı hafifçe tercih et
    }

    if (score > bestRemainingScore) {
      bestRemainingScore = score;
      bestTileId = candidate.id;
    }
  }

  return { action: 'discard', tileId: bestTileId };
}

module.exports = {
  evaluateHand,
  decideDraw,
  decideDiscard,
};
