// 101 Yüzbir Okey Oyun ve Kural Motoru (Sadece 101 Okey - Çok Oyunculu & Bot Destekli)

const OKEY_COLORS = ['yellow', 'blue', 'black', 'red'];
const COLOR_NAMES_TR = {
    yellow: 'Sarı',
    blue: 'Mavi',
    black: 'Siyah',
    red: 'Kırmızı'
};

class OkeyTile {
    constructor(id, color, value, isFake = false) {
        this.id = id;
        this.color = color;       // 'yellow' | 'blue' | 'black' | 'red' | 'fake'
        this.value = value;       // 1..13
        this.isFake = isFake;
        this.isOkey = false;
    }

    clone() {
        const copy = new OkeyTile(this.id, this.color, this.value, this.isFake);
        copy.isOkey = this.isOkey;
        return copy;
    }

    getEffectiveValue(engine) {
        if (this.isFake && engine && engine.okeyValue) return engine.okeyValue;
        return this.value;
    }

    getEffectiveColor(engine) {
        if (this.isFake && engine && engine.okeyColor) return engine.okeyColor;
        return this.color;
    }
}

class OkeyEngine {
    constructor() {
        this.starterPlayerIndex = 0;
        this.reset();
    }

    reset(playerConfigs = null, settings = null) {
        this.deck = [];
        this.indicator = null;
        this.okeyColor = null;
        this.okeyValue = null;
        this.starterPlayerIndex = 0;
        this.roundNumber = 1;
        this.settings = {
            katlamali: Boolean(settings && settings.katlamali),
            paired: Boolean(settings && settings.paired),
            botDifficulty: (settings && ['easy', 'medium', 'hard'].includes(settings.botDifficulty))
                ? settings.botDifficulty
                : 'medium'
        };
        this.minRunScoreToOpen = 101;
        this.minPairsToOpen = 5;

        const defaults = [
            { name: 'Güney', isHuman: true },
            { name: 'Doğu (Bot)', isHuman: false },
            { name: 'Kuzey (Bot)', isHuman: false },
            { name: 'Batı (Bot)', isHuman: false }
        ];

        this.players = [0, 1, 2, 3].map((id) => {
            const cfg = (playerConfigs && playerConfigs[id]) ? playerConfigs[id] : defaults[id];
            return {
                id,
                name: cfg.name,
                isHuman: Boolean(cfg.isHuman),
                tiles: [],
                hasOpened: false,
                openedMelds: [],
                openedType: null,
                mustOpenThisTurn: false,
                drawnDiscardTileId: null,
                openedOnTurn: null
            };
        });

        this.tableOpenedMelds = [];
        this.turn = 0;
        this.turnCounter = 1;
        this.turnPhase = 'discard';
        this.turnMeldLayoffCounts = new Map();
        this.turnUndoSnapshot = null;
        this.turnHasUndoableActions = false;
        this.discards = [[], [], [], []];
        this.gameOver = false;
        this.winner = null;
        this.winType = null;
        // 101 Okey'de ceza puanı (düşük puan iyidir)
        this.scores = [0, 0, 0, 0];
    }

    // 106 taşlık deste oluştur (2 x 52 normal + 2 Sahte Okey)
    generateDeck() {
        const deck = [];
        let idCounter = 1;

        for (let set = 0; set < 2; set++) {
            for (const color of OKEY_COLORS) {
                for (let val = 1; val <= 13; val++) {
                    deck.push(new OkeyTile(idCounter++, color, val, false));
                }
            }
        }

        deck.push(new OkeyTile(idCounter++, 'fake', 0, true));
        deck.push(new OkeyTile(idCounter++, 'fake', 0, true));

        // Fisher-Yates Karıştırma
        for (let i = deck.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [deck[i], deck[j]] = [deck[j], deck[i]];
        }

        return deck;
    }

    // Yeni 101 eli dağıt (başlayan 22, diğerleri 21 taş alır)
    startRound(starterPlayerIndex = null) {
        if (starterPlayerIndex !== null && starterPlayerIndex !== undefined) {
            this.starterPlayerIndex = starterPlayerIndex;
        }
        const starter = ((this.starterPlayerIndex % 4) + 4) % 4;
        this.starterPlayerIndex = starter;

        this.deck = this.generateDeck();
        this.discards = [[], [], [], []];
        this.tableOpenedMelds = [];
        this.minRunScoreToOpen = 101;
        this.minPairsToOpen = 5;
        this.gameOver = false;
        this.winner = null;
        this.winType = null;
        this.turn = starter;
        this.turnCounter = 1;
        this.turnPhase = 'discard';
        this.turnMeldLayoffCounts = new Map();
        this.turnUndoSnapshot = null;
        this.turnHasUndoableActions = false;

        for (let p = 0; p < 4; p++) {
            this.players[p].hasOpened = false;
            this.players[p].openedMelds = [];
            this.players[p].openedType = null;
            this.players[p].mustOpenThisTurn = false;
            this.players[p].drawnDiscardTileId = null;
            this.players[p].openedOnTurn = null;
            this.players[p].tiles = [];
        }

        // Gösterge taşını belirle (Sahte okey gösterge olmaz)
        let indicatorIdx = 0;
        while (this.deck[indicatorIdx].isFake) {
            indicatorIdx++;
        }
        this.indicator = this.deck.splice(indicatorIdx, 1)[0];

        // Okey: Göstergenin aynı rengi ve 1 fazlası (13 -> 1)
        this.okeyColor = this.indicator.color;
        this.okeyValue = this.indicator.value === 13 ? 1 : (this.indicator.value + 1);

        for (const tile of this.deck) {
            if (!tile.isFake && tile.color === this.okeyColor && tile.value === this.okeyValue) {
                tile.isOkey = true;
            }
            if (tile.isFake) {
                tile.color = this.okeyColor;
                tile.value = this.okeyValue;
            }
        }

        // 101 Okey dağıtımı: 21'er taş, başlayana 22 taş
        const baseCount = 21;
        for (let p = 0; p < 4; p++) {
            const count = (p === starter) ? (baseCount + 1) : baseCount;
            this.players[p].tiles = this.deck.splice(0, count);
        }
        this.captureTurnUndoSnapshot(starter);
    }

    // O el açılan veya işlenen taşları geri alabilmek için tur başı anlık görüntüsünü kaydet
    captureTurnUndoSnapshot(playerIndex) {
        const p = this.players[playerIndex];
        if (!p) return;
        const cloneMeld = (m) => ({
            ...m,
            tiles: m.tiles.map(t => t.clone())
        });
        this.turnUndoSnapshot = {
            playerIndex,
            tiles: p.tiles.map(t => t.clone()),
            hasOpened: p.hasOpened,
            openedType: p.openedType,
            openedOnTurn: p.openedOnTurn,
            mustOpenThisTurn: p.mustOpenThisTurn,
            drawnDiscardTileId: p.drawnDiscardTileId,
            openedMelds: p.openedMelds.map(cloneMeld),
            tableOpenedMelds: this.tableOpenedMelds.map(entry => ({
                playerIndex: entry.playerIndex,
                playerName: entry.playerName,
                type: entry.type,
                melds: entry.melds.map(cloneMeld)
            })),
            minRunScoreToOpen: this.minRunScoreToOpen,
            minPairsToOpen: this.minPairsToOpen
        };
        this.turnHasUndoableActions = false;
    }

    canUndoTurn(playerIndex) {
        return Boolean(
            !this.gameOver &&
            this.turn === playerIndex &&
            this.turnPhase === 'discard' &&
            this.turnHasUndoableActions &&
            this.turnUndoSnapshot &&
            this.turnUndoSnapshot.playerIndex === playerIndex
        );
    }

    undoCurrentTurnPlays(playerIndex) {
        if (!this.canUndoTurn(playerIndex)) {
            return { success: false };
        }
        const snap = this.turnUndoSnapshot;
        const p = this.players[playerIndex];
        const cloneMeld = (m) => ({
            ...m,
            tiles: m.tiles.map(t => t.clone())
        });

        p.tiles = snap.tiles.map(t => t.clone());
        p.hasOpened = snap.hasOpened;
        p.openedType = snap.openedType;
        p.openedOnTurn = snap.openedOnTurn;
        p.mustOpenThisTurn = snap.mustOpenThisTurn;
        p.drawnDiscardTileId = snap.drawnDiscardTileId;
        p.openedMelds = snap.openedMelds.map(cloneMeld);

        this.tableOpenedMelds = snap.tableOpenedMelds.map(entry => ({
            playerIndex: entry.playerIndex,
            playerName: entry.playerName,
            type: entry.type,
            melds: entry.melds.map(cloneMeld)
        }));
        this.minRunScoreToOpen = snap.minRunScoreToOpen;
        this.minPairsToOpen = snap.minPairsToOpen;
        this.turnMeldLayoffCounts = new Map();
        this.turnHasUndoableActions = false;

        return { success: true };
    }

    startNextRound() {
        this.roundNumber += 1;
        this.starterPlayerIndex = (this.starterPlayerIndex + 1) % 4;
        this.startRound(this.starterPlayerIndex);
    }

    // Ortadan taş çek
    drawFromDeck(playerIndex) {
        if (this.gameOver || this.deck.length === 0) return null;
        if (this.turn !== playerIndex || this.turnPhase !== 'draw') return null;

        const tile = this.deck.pop();
        this.players[playerIndex].tiles.push(tile);
        this.turnPhase = 'discard';
        this.captureTurnUndoSnapshot(playerIndex);
        return tile;
    }

    // 101 kurallarına göre yerden taş çekilebilir mi?
    canDrawFromDiscard(playerIndex) {
        if (this.gameOver || this.turn !== playerIndex || this.turnPhase !== 'draw') {
            return { allowed: false, reason: 'Sıra çekme aşamasında değil.' };
        }
        const prevPlayer = (playerIndex + 3) % 4;
        const pile = this.discards[prevPlayer];
        if (pile.length === 0) {
            return { allowed: false, reason: 'Solunuzda çekilecek taş yok.' };
        }

        if (!this.players[playerIndex].hasOpened) {
            const topTile = pile[pile.length - 1];
            const testHand = [...this.players[playerIndex].tiles, topTile];
            const evalRes = this.evaluate101Hand(testHand);
            const prevOpenedPairs = this.players[prevPlayer].openedType === 'pairs';
            const katlamaliBlockRuns = Boolean(this.settings && this.settings.katlamali && prevOpenedPairs);

            let canActuallyOpen = false;
            if (!katlamaliBlockRuns && evalRes.canOpenRuns) {
                const safeMelds = this._ensureDiscardTileLeft(testHand, evalRes.melds);
                const safeScore = safeMelds.reduce((s, m) => s + m.score, 0);
                const usedCount = safeMelds.reduce((s, m) => s + m.tiles.length, 0);
                const usesTopTile = safeMelds.some(m => m.tiles.some(t => t.id === topTile.id));
                if (safeScore >= evalRes.minRunScore && testHand.length - usedCount >= 1 && usesTopTile) {
                    canActuallyOpen = true;
                }
            }
            if (!canActuallyOpen && evalRes.canOpenPairs) {
                const maxPairs = Math.min(evalRes.pairs.length, Math.floor((testHand.length - 1) / 2));
                const usesTopTile = evalRes.pairs.slice(0, maxPairs).some(pair => pair.some(t => t.id === topTile.id));
                if (maxPairs >= evalRes.minPairs && usesTopTile) {
                    canActuallyOpen = true;
                }
            }
            if (!canActuallyOpen) {
                return {
                    allowed: false,
                    reason: katlamaliBlockRuns
                        ? 'Katlamalı kuralı: Çift açan oyuncunun taşını yalnızca çift açmak için alabilirsiniz.'
                        : `101 Okey kuralı: El açmadan yerden taş almak için o taşı kullanarak en az ${evalRes.minRunScore} puan veya ${evalRes.minPairs} çift açabilmelisiniz.`
                };
            }
        }

        return { allowed: true };
    }

    // Solundaki oyuncunun attığı taşı çek
    drawFromDiscard(playerIndex) {
        const check = this.canDrawFromDiscard(playerIndex);
        if (!check.allowed) return null;

        const prevPlayer = (playerIndex + 3) % 4;
        const pile = this.discards[prevPlayer];
        const tile = pile.pop();
        const p = this.players[playerIndex];
        p.tiles.push(tile);
        p.drawnDiscardTileId = tile.id;
        if (!p.hasOpened) {
            p.mustOpenThisTurn = true;
        }
        this.turnPhase = 'discard';
        this.captureTurnUndoSnapshot(playerIndex);
        return tile;
    }

    // Yandan aldığı taşı geri bırakabilir mi?
    getActiveDrawnDiscardTileId(playerIndex) {
        const p = this.players[playerIndex];
        if (!p) return null;
        if (p.drawnDiscardTileId !== null && p.drawnDiscardTileId !== undefined) {
            return p.drawnDiscardTileId;
        }
        if (
            this.turnHasUndoableActions &&
            this.turnUndoSnapshot &&
            this.turnUndoSnapshot.playerIndex === playerIndex &&
            this.turnUndoSnapshot.drawnDiscardTileId !== null &&
            this.turnUndoSnapshot.drawnDiscardTileId !== undefined
        ) {
            return this.turnUndoSnapshot.drawnDiscardTileId;
        }
        return null;
    }

    canReturnDrawnDiscard(playerIndex) {
        return Boolean(
            !this.gameOver &&
            this.turn === playerIndex &&
            this.turnPhase === 'discard' &&
            this.getActiveDrawnDiscardTileId(playerIndex) !== null
        );
    }

    // Yandan aldığı taşı geri bırak (aynı tur açılan/işlenen taşları da geri alır)
    returnDrawnDiscard(playerIndex) {
        if (!this.canReturnDrawnDiscard(playerIndex)) {
            return { success: false };
        }
        if (this.canUndoTurn(playerIndex)) {
            this.undoCurrentTurnPlays(playerIndex);
        }
        const p = this.players[playerIndex];
        const tileId = this.getActiveDrawnDiscardTileId(playerIndex);
        const tileIdx = p.tiles.findIndex(t => t.id === tileId);
        if (tileIdx === -1) {
            return { success: false };
        }
        const returnedTile = p.tiles.splice(tileIdx, 1)[0];
        const prevPlayer = (playerIndex + 3) % 4;
        this.discards[prevPlayer].push(returnedTile);
        p.drawnDiscardTileId = null;
        p.mustOpenThisTurn = false;
        this.turnPhase = 'draw';
        this.turnUndoSnapshot = null;
        this.turnHasUndoableActions = false;
        this.turnMeldLayoffCounts = new Map();
        return { success: true, tile: returnedTile };
    }

    // Bir taşın masadaki açık perlere işlenip işlenemeyeceğini kontrol et (İşlek taş cezası için)
    isTilePlayableOnTable(tile) {
        if (!tile || this.tableOpenedMelds.length === 0) return false;
        if (tile.isOkey) return true;
        return this.tableOpenedMelds.some(entry =>
            entry.melds.some(meld =>
                this.canSwapOkeyFromMeld(tile, meld).valid ||
                this.canAddTileToMeld(tile, meld).valid
            )
        );
    }

    // Taş at (bitiş taşı değilse işlek taş / Okey atma +101 ceza puanı kontrolü yapar)
    discardTile(playerIndex, tileId, isWinningDiscard = false) {
        if (this.gameOver || this.turn !== playerIndex || this.turnPhase !== 'discard') return null;

        const p = this.players[playerIndex];
        if (p.mustOpenThisTurn && !p.hasOpened) {
            return null;
        }
        const idx = p.tiles.findIndex(t => t.id === tileId);
        if (idx === -1) return null;

        const discardedTile = p.tiles.splice(idx, 1)[0];
        this.discards[playerIndex].push(discardedTile);
        p.mustOpenThisTurn = false;
        p.drawnDiscardTileId = null;

        // İşlek taş veya Okey atma cezası (+101) — son bitiş taşı hariç
        let penaltyReason = null;
        if (!isWinningDiscard) {
            if (discardedTile.isOkey) {
                this.scores[playerIndex] += 101;
                penaltyReason = 'okey_discard_penalty';
            } else if (this.isTilePlayableOnTable(discardedTile)) {
                this.scores[playerIndex] += 101;
                penaltyReason = 'islek_tile_penalty';
            }
        }
        discardedTile._penaltyReason = penaltyReason;

        // Sırayı geçir ve tur içi per işleme sayaçlarını sıfırla
        this.turn = (this.turn + 1) % 4;
        this.turnCounter += 1;
        this.turnPhase = 'draw';
        this.turnMeldLayoffCounts = new Map();
        this.turnUndoSnapshot = null;
        this.turnHasUndoableActions = false;

        return discardedTile;
    }

    // 101 elini bitirip ceza puanlarını işle
    finishRoundWithWinner(winnerIndex, discardTileId, winType = 'normal') {
        const winnerPlayer = this.players[winnerIndex];
        const isElden = Boolean(
            winnerPlayer &&
            winnerPlayer.hasOpened &&
            winnerPlayer.openedOnTurn === this.turnCounter &&
            winnerPlayer.openedType === 'runs'
        );
        const isPairsWin = Boolean(winnerPlayer && winnerPlayer.openedType === 'pairs');

        const discarded = this.discardTile(winnerIndex, discardTileId, true);
        if (!discarded) return null;

        const discardedOkey = discarded.isOkey;
        this.gameOver = true;
        this.winner = winnerIndex;

        if (isElden && discardedOkey) {
            this.winType = 'elden_okey';
        } else if (isElden) {
            this.winType = 'elden';
        } else if (isPairsWin && discardedOkey) {
            this.winType = 'pairs_okey';
        } else if (isPairsWin) {
            this.winType = 'pairs';
        } else {
            this.winType = discardedOkey ? 'okey_discard' : winType;
        }

        const winMultiplier = (discardedOkey ? 2 : 1) * (isElden || isPairsWin ? 2 : 1);
        const finishBonus = -101 * winMultiplier;
        const partnerIdx = this.getPartnerIndex(winnerIndex);
        this.scores[winnerIndex] += finishBonus;
        for (let i = 0; i < 4; i++) {
            if (i === winnerIndex) continue;
            if (this.settings && this.settings.paired && i === partnerIdx) {
                // Eşli modda kazananın ortağı bu el ceza puanı almaz
                continue;
            }
            const opp = this.players[i];
            if (!opp.hasOpened) {
                this.scores[i] += 202 * winMultiplier;
            } else {
                const handSum = opp.tiles.reduce((sum, t) => sum + (t.isOkey ? 101 : t.value), 0);
                // Vikipedi 101 kuralı: Çift açan oyuncu kaybederse elindeki taşlar 2 kat ceza yazılır
                const oppPairMult = opp.openedType === 'pairs' ? 2 : 1;
                this.scores[i] += handSum * winMultiplier * oppPairMult;
            }
        }

        return {
            winner: winnerIndex,
            discardedTile: discarded,
            winType: this.winType,
            discardedOkey,
            isElden,
            isPairsWin,
            finishBonus
        };
    }

    // Deste tükendiğinde eli sonlandır
    finishRoundByDeckExhaustion() {
        this.gameOver = true;
        this.winner = null;
        this.winType = 'deck_empty';

        for (let i = 0; i < 4; i++) {
            const p = this.players[i];
            if (!p.hasOpened) {
                this.scores[i] += 202;
            } else {
                const handSum = p.tiles.reduce((sum, t) => sum + (t.isOkey ? 101 : t.value), 0);
                const pairMult = p.openedType === 'pairs' ? 2 : 1;
                this.scores[i] += handSum * pairMult;
            }
        }

        return { winner: null, winType: 'deck_empty' };
    }

    // 4 oyuncu da aynı elde çift açarsa el ceza puanı yazılmadan iptal edilir (Vikipedi kuralı)
    checkAllPlayersOpenedPairs() {
        if (this.players.every(pl => pl.hasOpened && pl.openedType === 'pairs')) {
            this.gameOver = true;
            this.winner = null;
            this.winType = 'all_pairs_cancel';
            return true;
        }
        return false;
    }

    // ========================================================
    // PER DOĞRULAMA MOTORU (OKEY / JOKER TAM DESTEKLİ)
    // ========================================================

    calculateMeldScore(meld) {
        if (typeof meld.score === 'number') return meld.score;
        return meld.tiles.reduce((sum, t) => sum + t.value, 0);
    }

    // Verilen taş grubunun geçerli bir Seri veya Düz Per olup olmadığını kontrol eder
    isValidMeld(group) {
        if (!group || group.length < 3 || group.length > 13) {
            return { valid: false };
        }

        const okeys = group.filter(t => t.isOkey);
        const regulars = group.filter(t => !t.isOkey);

        if (regulars.length === 0) {
            return { valid: false };
        }

        // 1. DÜZ PER KONTROLÜ (3 veya 4 taş, aynı sayı, farklı renkler)
        let bestSet = null;
        if (group.length <= 4) {
            const targetVal = regulars[0].value;
            const sameVal = regulars.every(t => t.value === targetVal);
            const colors = new Set(regulars.map(t => t.color));
            if (sameVal && colors.size === regulars.length) {
                const ordered = [...regulars, ...okeys];
                bestSet = {
                    valid: true,
                    type: 'set',
                    value: targetVal,
                    tiles: ordered,
                    score: targetVal * group.length
                };
                // 2 veya daha fazla normal taş varsa aynı zamanda seri olamaz, hemen dön
                if (regulars.length >= 2) {
                    return bestSet;
                }
            }
        }

        // 2. SERİ PER KONTROLÜ (101 Okey: Aynı renk, 1..13 ardışık sayılar; 12-13-1 YOK)
        const targetColor = regulars[0].color;
        if (!regulars.every(t => t.color === targetColor)) {
            return bestSet || { valid: false };
        }

        const regVals = regulars.map(t => t.value);
        if (new Set(regVals).size !== regVals.length) {
            return bestSet || { valid: false };
        }

        const L = group.length;
        const mapped = regulars.map(t => ({ tile: t, pos: t.value }));
        const minPos = Math.min(...mapped.map(m => m.pos));
        const maxPos = Math.max(...mapped.map(m => m.pos));

        if (maxPos - minPos + 1 > L) {
            return bestSet || { valid: false };
        }

        const minStart = Math.max(1, maxPos - L + 1);
        const maxStart = Math.min(13 - L + 1, minPos);
        let bestRun = null;

        for (let start = minStart; start <= maxStart; start++) {
            const end = start + L - 1;
            const posToTile = new Map();
            for (const m of mapped) {
                posToTile.set(m.pos, m.tile);
            }

            const missingCount = L - posToTile.size;
            if (missingCount !== okeys.length) continue;

            const ordered = [];
            let okeyIdx = 0;
            let score = 0;

            for (let pos = start; pos <= end; pos++) {
                score += pos;
                if (posToTile.has(pos)) {
                    ordered.push(posToTile.get(pos));
                } else {
                    ordered.push(okeys[okeyIdx++]);
                }
            }

            if (!bestRun || score > bestRun.score) {
                bestRun = {
                    valid: true,
                    type: 'run',
                    color: targetColor,
                    startPos: start,
                    endPos: end,
                    tiles: ordered,
                    score
                };
            }
        }

        if (bestSet && bestRun) {
            return bestRun.score > bestSet.score ? bestRun : bestSet;
        }
        return bestRun || bestSet || { valid: false };
    }

    _expandCopySelections(posToTilesMap, positions, idx, current, out) {
        if (idx === positions.length) {
            out.push([...current]);
            return;
        }
        const candidates = posToTilesMap.get(positions[idx]);
        for (const tile of candidates) {
            current.push(tile);
            this._expandCopySelections(posToTilesMap, positions, idx + 1, current, out);
            current.pop();
        }
    }

    // Tüm geçerli seri ve düz perleri bul (Okey / Joker dahil)
    findPotentialMelds(tiles, preferType = 'run') {
        const okeys = tiles.filter(t => t.isOkey);
        const regulars = tiles.filter(t => !t.isOkey);
        const byIdKey = new Map();

        const registerMeld = (meld) => {
            if (!meld || !meld.valid) return;
            const idKey = meld.tiles.map(t => t.id).sort((a, b) => a - b).join(',');
            const existing = byIdKey.get(idKey);
            if (!existing || meld.score > existing.score ||
                (meld.score === existing.score && meld.type === preferType && existing.type !== preferType)) {
                byIdKey.set(idKey, meld);
            }
        };

        // 1. SERİ PERLER (Renk bazlı)
        const byColor = {};
        for (const t of regulars) {
            if (!byColor[t.color]) byColor[t.color] = [];
            byColor[t.color].push(t);
        }

        for (const col of Object.keys(byColor)) {
            const list = byColor[col];
            const posMap = new Map();
            for (const t of list) {
                if (!posMap.has(t.value)) posMap.set(t.value, []);
                posMap.get(t.value).push(t);
            }

            for (let start = 1; start <= 11; start++) {
                const maxLen = Math.min(13, 13 - start + 1);
                for (let len = 3; len <= maxLen; len++) {
                    const end = start + len - 1;
                    const presentPositions = [];
                    let missing = 0;
                    for (let pos = start; pos <= end; pos++) {
                        if (posMap.has(pos)) {
                            presentPositions.push(pos);
                        } else {
                            missing++;
                        }
                    }

                    if (presentPositions.length === 0 || missing > okeys.length) continue;

                    const okeySubsets = missing === 0 ? [[]]
                        : (missing === 1 ? okeys.map(o => [o]) : [okeys.slice(0, 2)]);
                    const combos = [];
                    this._expandCopySelections(posMap, presentPositions, 0, [], combos);

                    for (const regCombo of combos) {
                        for (const okeySubset of okeySubsets) {
                            const res = this.isValidMeld([...regCombo, ...okeySubset]);
                            if (res.valid) registerMeld(res);
                        }
                    }
                }
            }
        }

        // 2. DÜZ PERLER (Sayı bazlı, farklı renkler)
        const byValue = {};
        for (const t of regulars) {
            if (!byValue[t.value]) byValue[t.value] = [];
            byValue[t.value].push(t);
        }

        for (const valStr of Object.keys(byValue)) {
            const list = byValue[valStr];
            const colorMap = {};
            for (const t of list) {
                if (!colorMap[t.color]) colorMap[t.color] = [];
                colorMap[t.color].push(t);
            }
            const colors = Object.keys(colorMap);

            const colorSubsets = [];
            const pickColors = (idx, chosen) => {
                if (chosen.length >= 1) colorSubsets.push([...chosen]);
                if (chosen.length === 4) return;
                for (let i = idx; i < colors.length; i++) {
                    chosen.push(colors[i]);
                    pickColors(i + 1, chosen);
                    chosen.pop();
                }
            };
            pickColors(0, []);

            for (const colSubset of colorSubsets) {
                const posTileLists = new Map(colSubset.map(c => [c, colorMap[c]]));
                const regCombos = [];
                this._expandCopySelections(posTileLists, colSubset, 0, [], regCombos);

                for (const targetSize of [3, 4]) {
                    const neededOkeys = targetSize - colSubset.length;
                    if (neededOkeys < 0 || neededOkeys > okeys.length) continue;

                    const okeySubsets = neededOkeys === 0 ? [[]]
                        : (neededOkeys === 1 ? okeys.map(o => [o]) : [okeys.slice(0, 2)]);
                    for (const regCombo of regCombos) {
                        for (const okeySlice of okeySubsets) {
                            const res = this.isValidMeld([...regCombo, ...okeySlice]);
                            if (res.valid) registerMeld(res);
                        }
                    }
                }
            }
        }

        return Array.from(byIdKey.values());
    }

    // Çakışmayan en iyi per kümesini tam arama (backtracking) ile seç
    findBestNonOverlappingMelds(tiles, preferType = 'run') {
        const potentialMelds = this.findPotentialMelds(tiles, preferType);
        if (potentialMelds.length === 0) {
            return { melds: [], usedTileIds: new Set(), totalScore: 0 };
        }

        const optimizeScore = (preferType === 'score');

        potentialMelds.sort((a, b) => {
            const aOkeys = a.tiles.filter(t => t.isOkey).length;
            const bOkeys = b.tiles.filter(t => t.isOkey).length;
            if (optimizeScore) {
                if (b.score !== a.score) return b.score - a.score;
                if (b.tiles.length !== a.tiles.length) return b.tiles.length - a.tiles.length;
                return aOkeys - bOkeys;
            }
            if (b.tiles.length !== a.tiles.length) return b.tiles.length - a.tiles.length;
            if (b.score !== a.score) return b.score - a.score;
            if (a.type !== b.type) {
                if (a.type === preferType) return -1;
                if (b.type === preferType) return 1;
            }
            return aOkeys - bOkeys;
        });

        const tileIdToBit = new Map();
        const tileMaxVal = tiles.map(t => (t.isOkey ? 13 : t.value));
        tiles.forEach((t, idx) => tileIdToBit.set(t.id, BigInt(1) << BigInt(idx)));

        const candidates = potentialMelds.map(m => {
            let mask = 0n;
            for (const t of m.tiles) mask |= tileIdToBit.get(t.id);
            return { meld: m, mask, count: m.tiles.length, score: m.score };
        });

        const popcountBigInt = (mask) => {
            let c = 0;
            let m = mask;
            while (m > 0n) {
                m &= (m - 1n);
                c++;
            }
            return c;
        };

        const scoreUpperBound = (mask) => {
            let total = 0;
            for (let bit = 0; bit < tileMaxVal.length; bit++) {
                if ((mask & (1n << BigInt(bit))) !== 0n) {
                    total += tileMaxVal[bit];
                }
            }
            return total;
        };

        const n = candidates.length;
        const suffixUnion = new Array(n + 1).fill(0n);
        for (let i = n - 1; i >= 0; i--) {
            suffixUnion[i] = suffixUnion[i + 1] | candidates[i].mask;
        }

        let bestCombo = [];
        let bestCount = 0;
        let bestScore = 0;
        let statesVisited = 0;
        const MAX_STATES = 35000;
        const stopOnFullCover = !optimizeScore;

        const search = (idx, usedMask, currentCount, currentScore, currentList) => {
            if (statesVisited >= MAX_STATES) return;
            if (stopOnFullCover && bestCount === tiles.length) return;
            statesVisited++;

            const isBetter = optimizeScore
                ? (currentScore > bestScore || (currentScore === bestScore && currentCount > bestCount))
                : (currentCount > bestCount || (currentCount === bestCount && currentScore > bestScore));

            if (isBetter) {
                bestCount = currentCount;
                bestScore = currentScore;
                bestCombo = [...currentList];
                if (stopOnFullCover && bestCount === tiles.length) return;
            }

            if (idx >= n) return;

            if (optimizeScore) {
                const remMask = suffixUnion[idx] & ~usedMask;
                if (currentScore + scoreUpperBound(remMask) <= bestScore) return;
            } else {
                const maxCoverable = popcountBigInt(usedMask | suffixUnion[idx]);
                if (maxCoverable < bestCount) return;
            }

            for (let i = idx; i < n; i++) {
                const c = candidates[i];
                if ((usedMask & c.mask) === 0n) {
                    currentList.push(c.meld);
                    search(i + 1, usedMask | c.mask, currentCount + c.count, currentScore + c.score, currentList);
                    currentList.pop();
                    if (stopOnFullCover && bestCount === tiles.length) return;
                }
            }
        };

        search(0, 0n, 0, 0, []);

        const finalUsedIds = new Set();
        bestCombo.forEach(m => m.tiles.forEach(t => finalUsedIds.add(t.id)));

        return { melds: bestCombo, usedTileIds: finalUsedIds, totalScore: bestScore };
    }

    // Çiftleri doğru biçimde eşleştir
    findPairs(tiles) {
        const regular = tiles.filter(t => !t.isOkey);
        const okeys = tiles.filter(t => t.isOkey);
        const usedIds = new Set();
        const pairs = [];

        for (let i = 0; i < regular.length; i++) {
            if (usedIds.has(regular[i].id)) continue;
            for (let j = i + 1; j < regular.length; j++) {
                if (usedIds.has(regular[j].id)) continue;
                if (regular[i].color === regular[j].color && regular[i].value === regular[j].value) {
                    pairs.push([regular[i], regular[j]]);
                    usedIds.add(regular[i].id);
                    usedIds.add(regular[j].id);
                    break;
                }
            }
        }

        const unpairedRegulars = regular
            .filter(t => !usedIds.has(t.id))
            .sort((a, b) => b.value - a.value);

        let okeyIdx = 0;
        for (const single of unpairedRegulars) {
            if (okeyIdx >= okeys.length) break;
            pairs.push([single, okeys[okeyIdx]]);
            usedIds.add(single.id);
            usedIds.add(okeys[okeyIdx].id);
            okeyIdx++;
        }

        if (okeyIdx + 1 < okeys.length) {
            pairs.push([okeys[okeyIdx], okeys[okeyIdx + 1]]);
            usedIds.add(okeys[okeyIdx].id);
            usedIds.add(okeys[okeyIdx + 1].id);
        }

        const leftovers = tiles.filter(t => !usedIds.has(t.id));
        return { pairs, leftovers, usedIds };
    }

    // ========================================================
    // ISTAKAYA AKILLI DİZİLİM (BOŞLUKLU GERÇEKÇİ DİZİLİŞ)
    // ========================================================

    arrangeByRuns(tiles) {
        // 101 Okey'de Seri Diz hem yüksek puanlı açılışları hem maksimum perleri bulur
        const byScore = this.findBestNonOverlappingMelds(tiles, 'score');
        const byRun = this.findBestNonOverlappingMelds(tiles, 'run');
        const chosen = (byScore.totalScore >= byRun.totalScore) ? byScore : byRun;
        const { melds, usedTileIds } = chosen;
        const leftoverTiles = tiles.filter(t => !usedTileIds.has(t.id)).sort((a, b) => {
            if (a.isOkey !== b.isOkey) return a.isOkey ? 1 : -1;
            if (a.color !== b.color) return a.color.localeCompare(b.color);
            return a.value - b.value;
        });

        return this.formatSlotsWithGaps(melds, leftoverTiles);
    }

    arrangeBySets(tiles) {
        const { melds, usedTileIds } = this.findBestNonOverlappingMelds(tiles, 'set');
        const leftoverTiles = tiles.filter(t => !usedTileIds.has(t.id)).sort((a, b) => {
            if (a.isOkey !== b.isOkey) return a.isOkey ? 1 : -1;
            if (a.value !== b.value) return a.value - b.value;
            return a.color.localeCompare(b.color);
        });

        return this.formatSlotsWithGaps(melds, leftoverTiles);
    }

    arrangeByPairs(tiles) {
        const { pairs, leftovers } = this.findPairs(tiles);
        const pairGroups = pairs.map(pair => ({ tiles: pair }));
        const sortedLeftovers = [...leftovers].sort((a, b) => {
            if (a.isOkey !== b.isOkey) return a.isOkey ? 1 : -1;
            if (a.color !== b.color) return a.color.localeCompare(b.color);
            return a.value - b.value;
        });
        return this.formatSlotsWithGaps(pairGroups, sortedLeftovers);
    }

    formatSlotsWithGaps(melds, leftovers) {
        const ROW_LEN = 16;
        const TOTAL_SLOTS = 32;
        const slots = Array(TOTAL_SLOTS).fill(null);
        const unplacedTiles = [];
        let currentSlot = 0;

        for (const meld of melds) {
            const groupTiles = meld.tiles || meld;
            const meldLen = groupTiles.length;

            // Üst satıra sığmıyorsa alt satırın başına (16) geç
            if (currentSlot < ROW_LEN && currentSlot + meldLen > ROW_LEN) {
                currentSlot = ROW_LEN;
            }

            if (currentSlot + meldLen <= TOTAL_SLOTS) {
                for (let k = 0; k < meldLen; k++) {
                    slots[currentSlot + k] = groupTiles[k];
                }
                const nextSlot = currentSlot + meldLen;
                // Satır tam dolduysa (index 16) ekstra boşluk atlama, doğrudan alt satır başından devam et
                currentSlot = (nextSlot === ROW_LEN) ? ROW_LEN : (nextSlot + 1);
            } else {
                unplacedTiles.push(...groupTiles);
            }
        }

        const allLeftovers = [...unplacedTiles, ...leftovers];

        // Kalan taşları önce mevcut konumdan (son perin arkasından) yerleştir
        let leftIdx = 0;
        let cursor = currentSlot;
        while (leftIdx < allLeftovers.length && cursor < TOTAL_SLOTS) {
            if (slots[cursor] === null) {
                slots[cursor] = allLeftovers[leftIdx++];
            }
            cursor++;
        }

        // Hâlâ sığmayan varsa üst satırın sonundaki boşlukları (sondan geriye, per aralarına girmeden) kullan
        if (leftIdx < allLeftovers.length) {
            for (let s = ROW_LEN - 1; s >= 0 && leftIdx < allLeftovers.length; s--) {
                if (slots[s] === null && (s === 0 || slots[s - 1] === null)) {
                    slots[s] = allLeftovers[leftIdx++];
                }
            }
        }

        // Son çare: hiçbir taşı kaybetmemek için kalan ilk boş yuvaya koy
        if (leftIdx < allLeftovers.length) {
            for (let s = TOTAL_SLOTS - 1; s >= 0 && leftIdx < allLeftovers.length; s--) {
                if (slots[s] === null) {
                    slots[s] = allLeftovers[leftIdx++];
                }
            }
        }

        return slots;
    }

    // ========================================================
    // 101 OKEY KONTROLLERİ (EL AÇMA, ÇİFT AÇMA, TAŞ İŞLEME)
    // ========================================================

    getPartnerIndex(seatIndex) {
        return (seatIndex + 2) % 4;
    }

    getTeamIndex(seatIndex) {
        return seatIndex % 2; // 0: Takım A (Güney-Kuzey), 1: Takım B (Doğu-Batı)
    }

    getTeamScores() {
        return [
            this.scores[0] + this.scores[2],
            this.scores[1] + this.scores[3]
        ];
    }

    evaluate101Hand(tiles, minRunScore = null, minPairs = null) {
        const { melds, totalScore } = this.findBestNonOverlappingMelds(tiles, 'score');
        const { pairs } = this.findPairs(tiles);

        const reqRuns = minRunScore !== null && minRunScore !== undefined ? minRunScore : (this.minRunScoreToOpen || 101);
        const reqPairs = minPairs !== null && minPairs !== undefined ? minPairs : (this.minPairsToOpen || 5);

        const canOpenRuns = totalScore >= reqRuns;
        const canOpenPairs = pairs.length >= reqPairs;

        return {
            totalScore,
            melds,
            pairs,
            pairCount: pairs.length,
            minRunScore: reqRuns,
            minPairs: reqPairs,
            canOpenRuns,
            canOpenPairs,
            canOpen: canOpenRuns || canOpenPairs
        };
    }


    // İki taşın geçerli bir çift olup olmadığını kontrol et (gerçek Okey dahil)
    isValidPair(group) {
        if (!group || group.length !== 2) return false;
        const [a, b] = group;
        if (a.isOkey || b.isOkey) return true;
        return a.color === b.color && a.value === b.value;
    }

    // Çiftin puan değerini doğru hesapla (Okey eşleştiği taşın değerini alır)
    calculatePairScore(pair) {
        if (!pair || pair.length !== 2) return 0;
        const reg = pair.find(t => !t.isOkey);
        if (reg) return reg.value * 2;
        return (this.okeyValue || 13) * 2;
    }

    // Istakadaki yuvaları satır ve boşluklara göre bitişik gruplara ayır (16×2 = 32 veya 14×2 = 28)
    extractSlotGroups(slots) {
        const groups = [];
        if (!Array.isArray(slots) || slots.length < 2) return groups;
        const rowLen = Math.floor(slots.length / 2);
        const rowOffsets = [0, rowLen];
        for (const offset of rowOffsets) {
            let current = [];
            let indices = [];
            for (let i = 0; i < rowLen; i++) {
                const idx = offset + i;
                const tile = slots[idx];
                if (tile) {
                    current.push(tile);
                    indices.push(idx);
                } else if (current.length > 0) {
                    groups.push({ tiles: current, indices });
                    current = [];
                    indices = [];
                }
            }
            if (current.length > 0) {
                groups.push({ tiles: current, indices });
            }
        }
        return groups;
    }

    // SADECE ıstakada yan yana dizilmiş geçerli perleri ve çiftleri hesapla
    evaluateArrangedSlots(slots, minRunScore = null, minPairs = null) {
        const groups = this.extractSlotGroups(slots);
        const melds = [];
        const pairs = [];
        const validMeldSlotIndices = new Set();
        const validPairSlotIndices = new Set();
        let totalScore = 0;

        for (const entry of groups) {
            const g = entry.tiles;
            if (g.length >= 3) {
                const res = this.isValidMeld(g);
                if (res.valid) {
                    melds.push(res);
                    totalScore += res.score;
                    entry.indices.forEach(idx => validMeldSlotIndices.add(idx));
                }
            } else if (g.length === 2) {
                if (this.isValidPair(g)) {
                    pairs.push([...g]);
                    entry.indices.forEach(idx => validPairSlotIndices.add(idx));
                }
            }
        }

        const reqRuns = minRunScore !== null && minRunScore !== undefined ? minRunScore : (this.minRunScoreToOpen || 101);
        const reqPairs = minPairs !== null && minPairs !== undefined ? minPairs : (this.minPairsToOpen || 5);

        const canOpenRuns = totalScore >= reqRuns;
        const canOpenPairs = pairs.length >= reqPairs;

        return {
            totalScore,
            melds,
            pairs,
            pairCount: pairs.length,
            minRunScore: reqRuns,
            minPairs: reqPairs,
            canOpenRuns,
            canOpenPairs,
            canOpen: canOpenRuns || canOpenPairs,
            validMeldSlotIndices,
            validPairSlotIndices
        };
    }

    // Oyuncunun ıstakada bizzat dizdiği geçerli perleri veya çiftleri aç
    open101HandFromSlots(playerIndex, arrangedSlots, openType = 'runs') {
        const p = this.players[playerIndex];
        const evalRes = this.evaluateArrangedSlots(arrangedSlots);

        if (openType === 'runs' && evalRes.canOpenRuns) {
            const finalMelds = this._ensureDiscardTileLeft(p.tiles, evalRes.melds);
            const finalScore = finalMelds.reduce((s, m) => s + m.score, 0);
            const reqRuns = this.minRunScoreToOpen || 101;
            const usedCount = finalMelds.reduce((s, m) => s + m.tiles.length, 0);
            if (finalScore < reqRuns || p.tiles.length - usedCount < 1) {
                return { success: false };
            }
            if (p.drawnDiscardTileId !== null && p.drawnDiscardTileId !== undefined) {
                const usedDrawn = finalMelds.some(m => m.tiles.some(t => t.id === p.drawnDiscardTileId));
                if (!usedDrawn) {
                    return { success: false, reason: 'must_use_drawn_discard' };
                }
            }

            p.hasOpened = true;
            p.openedType = 'runs';
            p.openedOnTurn = this.turnCounter;
            p.mustOpenThisTurn = false;
            p.drawnDiscardTileId = null;
            p.openedMelds.push(...finalMelds);

            this.tableOpenedMelds.push({
                playerIndex,
                playerName: p.name,
                type: 'runs',
                melds: finalMelds
            });

            const openedIds = new Set();
            finalMelds.forEach(m => m.tiles.forEach(t => openedIds.add(t.id)));
            p.tiles = p.tiles.filter(t => !openedIds.has(t.id));

            if (this.settings && this.settings.katlamali) {
                this.minRunScoreToOpen = Math.max(this.minRunScoreToOpen, finalScore + 1);
            }

            return { success: true, score: finalScore, type: 'runs', nextMinRunScore: this.minRunScoreToOpen };
        } else if (openType === 'pairs' && evalRes.canOpenPairs) {
            let pairsToOpen = evalRes.pairs.map(pair => ({
                type: 'pair',
                tiles: [...pair],
                score: this.calculatePairScore(pair)
            }));

            const reqPairs = this.minPairsToOpen || 5;
            if (p.tiles.length - pairsToOpen.length * 2 < 1 && pairsToOpen.length > reqPairs) {
                pairsToOpen = pairsToOpen.slice(0, pairsToOpen.length - 1);
            }
            if (pairsToOpen.length < reqPairs || p.tiles.length - pairsToOpen.length * 2 < 1) {
                return { success: false };
            }
            if (p.drawnDiscardTileId !== null && p.drawnDiscardTileId !== undefined) {
                const usedDrawn = pairsToOpen.some(m => m.tiles.some(t => t.id === p.drawnDiscardTileId));
                if (!usedDrawn) {
                    return { success: false, reason: 'must_use_drawn_discard' };
                }
            }

            p.hasOpened = true;
            p.openedType = 'pairs';
            p.openedOnTurn = this.turnCounter;
            p.mustOpenThisTurn = false;
            p.drawnDiscardTileId = null;
            p.openedMelds.push(...pairsToOpen);

            this.tableOpenedMelds.push({
                playerIndex,
                playerName: p.name,
                type: 'pairs',
                melds: pairsToOpen
            });

            const openedIds = new Set();
            pairsToOpen.forEach(m => m.tiles.forEach(t => openedIds.add(t.id)));
            p.tiles = p.tiles.filter(t => !openedIds.has(t.id));

            if (this.settings && this.settings.katlamali) {
                this.minPairsToOpen = Math.max(this.minPairsToOpen, pairsToOpen.length + 1);
            }

            const allPairsCancelled = this.checkAllPlayersOpenedPairs();
            return { success: true, pairs: pairsToOpen.length, type: 'pairs', nextMinPairs: this.minPairsToOpen, allPairsCancelled };
        }

        return { success: false };
    }

    // Masada çift açan bir oyuncu var mı? (101 kuralı: masada çift açan varsa seri açanlar da çift işleyebilir)
    hasAnyPairOpenerOnTable() {
        return this.tableOpenedMelds.some(entry =>
            entry.type === 'pairs' ||
            entry.type === 'pair' ||
            (Array.isArray(entry.melds) && entry.melds.some(m => m.type === 'pair'))
        );
    }

    // Zaten elini açmış oyuncunun ıstakada dizdiği yeni perleri/çiftleri masaya indirmesi
    // Kural: Çift açan oyuncu normal per (seri/düz set) AÇAMAZ, yalnızca yeni çift açabilir.
    // Seri/per açan oyuncu yeni per açabilir VE masada başkası çift açtıysa çift de işleyebilir.
    openAdditional101MeldsFromSlots(playerIndex, arrangedSlots) {
        const p = this.players[playerIndex];
        if (!p.hasOpened || p.tiles.length <= 1) return { success: false, count: 0 };

        const evalRes = this.evaluateArrangedSlots(arrangedSlots);
        const canLayPairs = p.openedType === 'pairs' || this.hasAnyPairOpenerOnTable();
        const addedRuns = [];
        const addedPairs = [];
        let remainingCount = p.tiles.length;

        // 1. Seri/per açan oyuncu yeni perleri indirir (çift açan oyuncu per açamaz!)
        if (p.openedType !== 'pairs' && evalRes.melds.length > 0) {
            const safeRuns = this._ensureDiscardTileLeft(p.tiles, evalRes.melds);
            for (const m of safeRuns) {
                if (remainingCount - m.tiles.length >= 1) {
                    addedRuns.push(m);
                    remainingCount -= m.tiles.length;
                }
            }
        }

        // 2. Çift açan oyuncu veya masada başkası çift açtıysa per açan oyuncu da çift işleyebilir
        if (canLayPairs && evalRes.pairs.length > 0) {
            for (const pair of evalRes.pairs) {
                if (remainingCount - 2 >= 1) {
                    addedPairs.push({
                        type: 'pair',
                        tiles: [...pair],
                        score: this.calculatePairScore(pair)
                    });
                    remainingCount -= 2;
                }
            }
        }

        const addedMelds = [...addedRuns, ...addedPairs];
        if (addedMelds.length === 0) return { success: false, count: 0 };

        const openedIds = new Set();
        addedMelds.forEach(m => m.tiles.forEach(t => openedIds.add(t.id)));
        if (p.tiles.length - openedIds.size < 1) {
            return { success: false, count: 0 };
        }

        p.openedMelds.push(...addedMelds);
        if (addedRuns.length > 0) {
            this.tableOpenedMelds.push({
                playerIndex,
                playerName: p.name,
                type: 'runs',
                melds: addedRuns
            });
        }
        if (addedPairs.length > 0) {
            this.tableOpenedMelds.push({
                playerIndex,
                playerName: p.name,
                type: 'pairs',
                melds: addedPairs
            });
        }
        p.tiles = p.tiles.filter(t => !openedIds.has(t.id));

        return { success: true, count: addedMelds.length, pairCount: addedPairs.length, runCount: addedRuns.length };
    }

    // En az 1 atılacak taş kalacak şekilde açılacak perleri ayarla
    _ensureDiscardTileLeft(allTiles, meldsToOpen) {
        const usedIds = new Set();
        meldsToOpen.forEach(m => m.tiles.forEach(t => usedIds.add(t.id)));
        const remaining = allTiles.filter(t => !usedIds.has(t.id));
        if (remaining.length >= 1) return meldsToOpen;

        const adjusted = meldsToOpen.map(m => ({ ...m, tiles: [...m.tiles] }));
        for (let i = 0; i < adjusted.length; i++) {
            const m = adjusted[i];
            if (m.tiles.length >= 4) {
                if (m.type === 'set') {
                    m.tiles.pop();
                    m.score = m.value * m.tiles.length;
                    return adjusted;
                }
                if (m.type === 'run') {
                    const trimmedHead = this.isValidMeld(m.tiles.slice(1));
                    if (trimmedHead.valid) {
                        adjusted[i] = trimmedHead;
                        return adjusted;
                    }
                    const trimmedTail = this.isValidMeld(m.tiles.slice(0, -1));
                    if (trimmedTail.valid) {
                        adjusted[i] = trimmedTail;
                        return adjusted;
                    }
                }
            }
        }

        if (adjusted.length > 1) {
            adjusted.pop();
        }
        return adjusted;
    }

    open101Hand(playerIndex, openType = 'runs') {
        const p = this.players[playerIndex];
        const evalRes = this.evaluate101Hand(p.tiles);

        if (openType === 'runs' && evalRes.canOpenRuns) {
            const finalMelds = this._ensureDiscardTileLeft(p.tiles, evalRes.melds);
            const finalScore = finalMelds.reduce((s, m) => s + m.score, 0);
            const reqRuns = this.minRunScoreToOpen || 101;
            if (finalScore < reqRuns || p.tiles.length - finalMelds.reduce((s, m) => s + m.tiles.length, 0) < 1) {
                return { success: false };
            }

            p.hasOpened = true;
            p.openedType = 'runs';
            p.openedOnTurn = this.turnCounter;
            p.mustOpenThisTurn = false;
            p.drawnDiscardTileId = null;
            p.openedMelds.push(...finalMelds);

            this.tableOpenedMelds.push({
                playerIndex,
                playerName: p.name,
                type: 'runs',
                melds: finalMelds
            });

            const openedIds = new Set();
            finalMelds.forEach(m => m.tiles.forEach(t => openedIds.add(t.id)));
            p.tiles = p.tiles.filter(t => !openedIds.has(t.id));

            if (this.settings && this.settings.katlamali) {
                this.minRunScoreToOpen = Math.max(this.minRunScoreToOpen, finalScore + 1);
            }

            return { success: true, score: finalScore, type: 'runs', nextMinRunScore: this.minRunScoreToOpen };
        } else if (openType === 'pairs' && evalRes.canOpenPairs) {
            let pairsToOpen = evalRes.pairs.map(pair => ({
                type: 'pair',
                tiles: [...pair],
                score: this.calculatePairScore(pair)
            }));

            const reqPairs = this.minPairsToOpen || 5;
            const usedCount = pairsToOpen.length * 2;
            if (p.tiles.length - usedCount < 1 && pairsToOpen.length > reqPairs) {
                pairsToOpen = pairsToOpen.slice(0, pairsToOpen.length - 1);
            }

            if (pairsToOpen.length < reqPairs || p.tiles.length - pairsToOpen.length * 2 < 1) {
                return { success: false };
            }

            p.hasOpened = true;
            p.openedType = 'pairs';
            p.openedOnTurn = this.turnCounter;
            p.mustOpenThisTurn = false;
            p.drawnDiscardTileId = null;
            p.openedMelds.push(...pairsToOpen);

            this.tableOpenedMelds.push({
                playerIndex,
                playerName: p.name,
                type: 'pairs',
                melds: pairsToOpen
            });

            const openedIds = new Set();
            pairsToOpen.forEach(m => m.tiles.forEach(t => openedIds.add(t.id)));
            p.tiles = p.tiles.filter(t => !openedIds.has(t.id));

            if (this.settings && this.settings.katlamali) {
                this.minPairsToOpen = Math.max(this.minPairsToOpen, pairsToOpen.length + 1);
            }

            const allPairsCancelled = this.checkAllPlayersOpenedPairs();
            return { success: true, pairs: pairsToOpen.length, type: 'pairs', nextMinPairs: this.minPairsToOpen, allPairsCancelled };
        }

        return { success: false };
    }

    // Zaten elini açmış oyuncunun elinde oluşan yeni perleri (veya çiftleri) masaya indirmesi
    // Çift açan oyuncu yalnızca ek çift açabilir; seri/per açan yeni per açabilir ve masada çift açan varsa çift de işleyebilir.
    openAdditional101Melds(playerIndex) {
        const p = this.players[playerIndex];
        if (!p.hasOpened || p.tiles.length <= 1) return { success: false, count: 0 };

        const canLayPairs = p.openedType === 'pairs' || this.hasAnyPairOpenerOnTable();
        let addedMelds = [];

        if (p.openedType === 'pairs') {
            const { pairs } = this.findPairs(p.tiles);
            for (const pair of pairs) {
                if (p.tiles.length - (addedMelds.length + 1) * 2 >= 1) {
                    addedMelds.push({
                        type: 'pair',
                        tiles: [...pair],
                        score: this.calculatePairScore(pair)
                    });
                }
            }
        } else {
            const { melds } = this.findBestNonOverlappingMelds(p.tiles, 'run');
            if (melds.length > 0) {
                addedMelds = this._ensureDiscardTileLeft(p.tiles, melds);
            }
            if (addedMelds.length === 0 && canLayPairs) {
                const { pairs } = this.findPairs(p.tiles);
                for (const pair of pairs) {
                    if (p.tiles.length - (addedMelds.length + 1) * 2 >= 1) {
                        addedMelds.push({
                            type: 'pair',
                            tiles: [...pair],
                            score: this.calculatePairScore(pair)
                        });
                    }
                }
            }
        }

        if (addedMelds.length === 0) return { success: false, count: 0 };

        const openedIds = new Set();
        addedMelds.forEach(m => m.tiles.forEach(t => openedIds.add(t.id)));
        if (p.tiles.length - openedIds.size < 1) {
            return { success: false, count: 0 };
        }

        p.openedMelds.push(...addedMelds);
        this.tableOpenedMelds.push({
            playerIndex,
            playerName: p.name,
            type: addedMelds[0].type === 'pair' ? 'pairs' : 'runs',
            melds: addedMelds
        });
        p.tiles = p.tiles.filter(t => !openedIds.has(t.id));

        return { success: true, count: addedMelds.length };
    }

    // Masadaki açık perdeki (çift, seri veya düz per) OKEY taşını yerine geçen gerçek taşla değiştirip alabilme
    canSwapOkeyFromMeld(tile, meld) {
        if (!tile || tile.isOkey || !meld || !Array.isArray(meld.tiles)) return { valid: false };
        const okeyIndices = [];
        for (let i = 0; i < meld.tiles.length; i++) {
            if (meld.tiles[i].isOkey) okeyIndices.push(i);
        }
        if (okeyIndices.length === 0) return { valid: false };

        // 1. ÇİFT PERDEN OKEY ALMA (örn: [Kırmızı 10, OKEY] -> Kırmızı 10 koyup OKEY'i al)
        if (meld.type === 'pair' && meld.tiles.length === 2) {
            const regulars = meld.tiles.filter(t => !t.isOkey);
            if (regulars.length === 1) {
                const reg = regulars[0];
                if (tile.color === reg.color && tile.value === reg.value) {
                    const okeyIdx = okeyIndices[0];
                    const swappedOkey = meld.tiles[okeyIdx];
                    const newTiles = [...meld.tiles];
                    newTiles[okeyIdx] = tile;
                    return {
                        valid: true,
                        swappedOkey,
                        newMeld: {
                            type: 'pair',
                            tiles: newTiles,
                            score: reg.value + tile.value
                        }
                    };
                }
            }
            return { valid: false };
        }

        // 2. SERİ PERDEN OKEY ALMA (örn: [Siyah 8, OKEY, Siyah 10] -> Siyah 9 koyup OKEY'i al)
        if (meld.type === 'run') {
            const firstRegIdx = meld.tiles.findIndex(t => !t.isOkey);
            if (firstRegIdx === -1) return { valid: false };
            const firstReg = meld.tiles[firstRegIdx];
            if (tile.color !== firstReg.color) return { valid: false };

            const startPos = firstReg.value - firstRegIdx;
            for (const okeyIdx of okeyIndices) {
                const expectedVal = startPos + okeyIdx;
                if (tile.value === expectedVal) {
                    const swappedOkey = meld.tiles[okeyIdx];
                    const newTiles = [...meld.tiles];
                    newTiles[okeyIdx] = tile;
                    const validated = this.isValidMeld(newTiles);
                    if (validated.valid && validated.type === 'run') {
                        return { valid: true, swappedOkey, newMeld: validated };
                    }
                }
            }
            return { valid: false };
        }

        // 3. DÜZ PERDEN OKEY ALMA (örn: [13 Mavi, 13 Siyah, OKEY] -> 13 Kırmızı/Sarı koyup OKEY'i al)
        if (meld.type === 'set') {
            const regulars = meld.tiles.filter(t => !t.isOkey);
            if (regulars.length === 0) return { valid: false };
            const targetVal = regulars[0].value;
            const regColors = new Set(regulars.map(t => t.color));
            if (tile.value === targetVal && !regColors.has(tile.color)) {
                const okeyIdx = okeyIndices[0];
                const swappedOkey = meld.tiles[okeyIdx];
                const newTiles = [...meld.tiles];
                newTiles[okeyIdx] = tile;
                const validated = this.isValidMeld(newTiles);
                if (validated.valid && validated.type === 'set') {
                    return { valid: true, swappedOkey, newMeld: validated };
                }
            }
            return { valid: false };
        }

        return { valid: false };
    }

    // Masadaki açık bir pere tek taş işlenebilir mi kontrol et (mevcut Okey konumunu korur)
    canAddTileToMeld(tile, meld) {
        if (!tile || !meld || meld.type === 'pair') return { valid: false };

        // Seri per içinde zaten Okey varsa, başka bir taş eklenirken Okey'in temsil ettiği sayı kaydırılmaz
        if (meld.type === 'run' && meld.tiles.some(t => t.isOkey)) {
            const firstRegIdx = meld.tiles.findIndex(t => !t.isOkey);
            if (firstRegIdx === -1) return { valid: false };
            const firstReg = meld.tiles[firstRegIdx];
            const startPos = firstReg.value - firstRegIdx;
            const endPos = startPos + meld.tiles.length - 1;

            if (tile.isOkey) {
                // Yeni Okey yalnızca serinin başına veya sonuna eklenebilir (mevcut taşlar yerinde kalır)
                if (endPos < 13) {
                    const newTiles = [...meld.tiles, tile];
                    return {
                        valid: true,
                        type: 'run',
                        color: firstReg.color,
                        startPos,
                        endPos: endPos + 1,
                        tiles: newTiles,
                        score: (meld.score || 0) + (endPos + 1)
                    };
                }
                if (startPos > 1) {
                    const newTiles = [tile, ...meld.tiles];
                    return {
                        valid: true,
                        type: 'run',
                        color: firstReg.color,
                        startPos: startPos - 1,
                        endPos,
                        tiles: newTiles,
                        score: (meld.score || 0) + (startPos - 1)
                    };
                }
                return { valid: false };
            }

            if (tile.color !== firstReg.color) return { valid: false };
            if (tile.value === startPos - 1 && startPos > 1) {
                const newTiles = [tile, ...meld.tiles];
                return {
                    valid: true,
                    type: 'run',
                    color: firstReg.color,
                    startPos: startPos - 1,
                    endPos,
                    tiles: newTiles,
                    score: (meld.score || 0) + tile.value
                };
            }
            if (tile.value === endPos + 1 && endPos < 13) {
                const newTiles = [...meld.tiles, tile];
                return {
                    valid: true,
                    type: 'run',
                    color: firstReg.color,
                    startPos,
                    endPos: endPos + 1,
                    tiles: newTiles,
                    score: (meld.score || 0) + tile.value
                };
            }
            return { valid: false };
        }

        const res = this.isValidMeld([...meld.tiles, tile]);
        if (!res.valid || res.type !== meld.type) return { valid: false };
        return res;
    }

    // Çift açan oyuncu aynı pere bir turda en fazla 2 taş işleyebilir (ve yalnızca başkasının açtığı pere)
    getMeldTurnLayoffCount(entryIndex, meldIndex) {
        if (!this.turnMeldLayoffCounts) this.turnMeldLayoffCounts = new Map();
        return this.turnMeldLayoffCounts.get(`${entryIndex}:${meldIndex}`) || 0;
    }

    incrementMeldTurnLayoffCount(entryIndex, meldIndex) {
        if (!this.turnMeldLayoffCounts) this.turnMeldLayoffCounts = new Map();
        const key = `${entryIndex}:${meldIndex}`;
        this.turnMeldLayoffCounts.set(key, (this.turnMeldLayoffCounts.get(key) || 0) + 1);
    }

    // Açık bir pere taş işle veya yerdeki OKEY'i yerine geçen taşla değiştirip al
    layOffTileToTableMeld(playerIndex, tileId, entryIndex, meldIndex) {
        const p = this.players[playerIndex];
        if (!p.hasOpened) return { success: false };

        const tileIdx = p.tiles.findIndex(t => t.id === tileId);
        if (tileIdx === -1) return { success: false };

        const entry = this.tableOpenedMelds[entryIndex];
        if (!entry || !entry.melds[meldIndex]) return { success: false };

        const tile = p.tiles[tileIdx];
        const targetMeld = entry.melds[meldIndex];

        // Öncelik 1: Perde OKEY varsa ve bu taş OKEY'in yerine geçiyorsa OKEY'i geri al!
        const swapRes = this.canSwapOkeyFromMeld(tile, targetMeld);
        if (swapRes.valid) {
            entry.melds[meldIndex] = swapRes.newMeld;
            p.tiles[tileIdx] = swapRes.swappedOkey;
            return {
                success: true,
                swappedOkey: swapRes.swappedOkey,
                tile,
                meld: swapRes.newMeld
            };
        }

        // Öncelik 2: Normal taş işleme (elde en az 1 atılacak taş kalmalı)
        if (p.tiles.length <= 1) return { success: false, reason: 'last_tile' };

        // Çift açan oyuncu kuralı: yalnızca başkasının açtığı pere ve tek turda aynı pere en fazla 2 taş işleyebilir
        if (p.openedType === 'pairs') {
            if (entry.playerIndex === playerIndex) {
                return { success: false, reason: 'pair_only_others_meld' };
            }
            if (this.getMeldTurnLayoffCount(entryIndex, meldIndex) >= 2) {
                return { success: false, reason: 'pair_max_2_per_meld' };
            }
        }

        const extended = this.canAddTileToMeld(tile, targetMeld);
        if (!extended.valid) return { success: false };

        entry.melds[meldIndex] = extended;
        p.tiles.splice(tileIdx, 1);
        this.incrementMeldTurnLayoffCount(entryIndex, meldIndex);

        return { success: true, tile, meld: extended };
    }

    // Elindeki işlenebilecek tüm taşları masaya işle (önce yerdeki Okey'leri değiştirip alır; alınan Okey ıstakada kalır!)
    autoLayOffAllPossible(playerIndex, allowOkeyLayoff = false) {
        const p = this.players[playerIndex];
        if (!p.hasOpened) return 0;

        let laidOffCount = 0;
        let changed = true;

        while (changed) {
            changed = false;
            // Okey taşları otomatik olarak masaya işlenmez (yerden alınan Okey oyuncunun ıstakasında kalır)
            const candidateTiles = p.tiles.filter(t => allowOkeyLayoff || !t.isOkey);

            for (const tile of candidateTiles) {
                for (let eIdx = 0; eIdx < this.tableOpenedMelds.length; eIdx++) {
                    const entry = this.tableOpenedMelds[eIdx];
                    for (let mIdx = 0; mIdx < entry.melds.length; mIdx++) {
                        const meld = entry.melds[mIdx];
                        const canSwap = this.canSwapOkeyFromMeld(tile, meld).valid;
                        const pairBlocked = p.openedType === 'pairs' &&
                            (entry.playerIndex === playerIndex || this.getMeldTurnLayoffCount(eIdx, mIdx) >= 2);
                        const canAdd = !pairBlocked && !tile.isOkey && p.tiles.length > 1 && this.canAddTileToMeld(tile, meld).valid;
                        const canAddOkey = !pairBlocked && allowOkeyLayoff && tile.isOkey && p.tiles.length === 2 && this.canAddTileToMeld(tile, meld).valid;
                        if (canSwap || canAdd || canAddOkey) {
                            const res = this.layOffTileToTableMeld(playerIndex, tile.id, eIdx, mIdx);
                            if (res.success) {
                                laidOffCount++;
                                changed = true;
                                break;
                            }
                        }
                    }
                    if (changed) break;
                }
                if (changed) break;
            }
        }

        return laidOffCount;
    }

    // ========================================================
    // AI BOT KARARLARI (101 OKEY — KOLAY / ORTA / ZOR)
    // ========================================================

    getBotDifficulty() {
        return (this.settings && this.settings.botDifficulty) || 'medium';
    }

    decideAiDraw(playerIndex) {
        const diff = this.getBotDifficulty();
        const canDiscardCheck = this.canDrawFromDiscard(playerIndex);
        if (!canDiscardCheck.allowed) return 'deck';

        const prevPlayer = (playerIndex + 3) % 4;
        const candidateTile = this.discards[prevPlayer][this.discards[prevPlayer].length - 1];
        if (!candidateTile) return 'deck';

        if (candidateTile.isOkey) return 'discard';

        // Kolay modda bot çoğu zaman yerden stratejik taş almak yerine desteden çeker
        if (diff === 'easy' && Math.random() < 0.72) {
            return 'deck';
        }

        const p = this.players[playerIndex];

        if (!p.hasOpened) {
            // canDrawFromDiscard zaten 101 açmayı garantiledi
            return 'discard';
        }

        const canSwapOkey = this.tableOpenedMelds.some(e => e.melds.some(m => this.canSwapOkeyFromMeld(candidateTile, m).valid));
        if (canSwapOkey) return 'discard';

        const canLayOff = this.tableOpenedMelds.some(e => e.melds.some(m => this.canAddTileToMeld(candidateTile, m).valid));
        if (canLayOff) return 'discard';

        const currentMelds = this.findBestNonOverlappingMelds(p.tiles, diff === 'hard' ? 'score' : 'run');
        const testHand = [...p.tiles, candidateTile];
        const newMelds = this.findBestNonOverlappingMelds(testHand, diff === 'hard' ? 'score' : 'run');
        if (newMelds.usedTileIds.size > currentMelds.usedTileIds.size) {
            return 'discard';
        }
        if (diff === 'hard' && newMelds.totalScore >= currentMelds.totalScore + 12) {
            return 'discard';
        }

        return 'deck';
    }

    decideAiDiscard(playerIndex) {
        const diff = this.getBotDifficulty();
        const tiles = this.players[playerIndex].tiles;
        const nonOkeys = tiles.filter(t => !t.isOkey);
        if (nonOkeys.length === 0) return tiles[0].id;

        const { usedTileIds } = this.findBestNonOverlappingMelds(tiles, diff === 'hard' ? 'score' : 'run');
        let pool = nonOkeys.filter(t => !usedTileIds.has(t.id));
        if (pool.length === 0) {
            pool = nonOkeys;
        }

        // Kolay mod: bağlantısız taşlardan rastgele birini at (bazen hata yapabilir)
        if (diff === 'easy') {
            if (Math.random() < 0.55) {
                return pool[Math.floor(Math.random() * pool.length)].id;
            }
            // Düşük değerli taşları da atarak ceza riskini tam optimize etmez
            const shuffled = [...pool].sort(() => Math.random() - 0.5);
            return shuffled[0].id;
        }

        // Çift biriktirme eğilimi (özellikle zor modda 4+ çift varsa çiftleri koru)
        const pairProtectedIds = new Set();
        if (diff === 'hard' && !this.players[playerIndex].hasOpened) {
            const pairEval = this.findPairs(tiles);
            if (pairEval.pairs.length >= 4) {
                pairEval.pairs.forEach(pair => pair.forEach(t => pairProtectedIds.add(t.id)));
            }
        }

        const scored = pool.map(candidate => {
            let linkScore = 0;
            for (const other of tiles) {
                if (other.id === candidate.id || other.isOkey) continue;
                if (other.color === candidate.color) {
                    const diffVal = Math.abs(other.value - candidate.value);
                    if (diffVal === 1) linkScore += 4;
                    else if (diffVal === 2) linkScore += 2;
                    else if (diffVal === 0) linkScore += (diff === 'hard' ? 2.5 : 1);
                } else if (other.value === candidate.value) {
                    linkScore += 3;
                }
            }

            if (pairProtectedIds.has(candidate.id)) {
                linkScore += 6;
            }

            // Orta ve zor mod: masadaki açık perlere işlenebilecek işlek taşları atma (+101 ceza riski!)
            if (diff === 'hard' || diff === 'medium') {
                if (this.isTilePlayableOnTable(candidate)) {
                    linkScore += (diff === 'hard' ? 20 : 14);
                }
            }

            return { tile: candidate, linkScore };
        });

        // 101'de bağlantısız taşlar arasında yüksek sayılı olanı önce at (ceza riskini azalt)
        scored.sort((a, b) => a.linkScore - b.linkScore || (b.tile.value - a.tile.value));
        return scored[0].tile.id;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { OkeyEngine, OkeyTile, OKEY_COLORS, COLOR_NAMES_TR };
} else {
    window.OkeyEngine = OkeyEngine;
    window.OkeyTile = OkeyTile;
    window.OKEY_COLORS = OKEY_COLORS;
    window.COLOR_NAMES_TR = COLOR_NAMES_TR;
}
