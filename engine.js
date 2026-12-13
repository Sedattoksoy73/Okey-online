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
                openedScore: 0,
                openedPairCount: 0,
                mustOpenThisTurn: false,
                drawnDiscardTileId: null,
                drawnDiscardPenalty: null,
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
        this.roundScores = [0, 0, 0, 0];
    }

    addScore(playerIndex, delta) {
        if (!Number.isFinite(delta) || delta === 0) return;
        this.scores[playerIndex] = (this.scores[playerIndex] || 0) + delta;
        if (!Array.isArray(this.roundScores) || this.roundScores.length !== 4) {
            this.roundScores = [0, 0, 0, 0];
        }
        this.roundScores[playerIndex] = (this.roundScores[playerIndex] || 0) + delta;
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
        this.roundScores = [0, 0, 0, 0];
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
            this.players[p].openedScore = 0;
            this.players[p].openedPairCount = 0;
            this.players[p].mustOpenThisTurn = false;
            this.players[p].drawnDiscardTileId = null;
            this.players[p].drawnDiscardPenalty = null;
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
            openedScore: p.openedScore || 0,
            openedPairCount: p.openedPairCount || 0,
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
            minPairsToOpen: this.minPairsToOpen,
            scores: [...this.scores],
            roundScores: [...(this.roundScores || [0, 0, 0, 0])]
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
        p.openedScore = snap.openedScore || 0;
        p.openedPairCount = snap.openedPairCount || 0;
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
        if (Array.isArray(snap.scores)) this.scores = [...snap.scores];
        if (Array.isArray(snap.roundScores)) this.roundScores = [...snap.roundScores];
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

    // Oyuncu elindeki taş + solundaki taşla bu tur 101 açabiliyor mu kontrol et (Bot ve deste sonu kontrolü)
    canOpenWithLeftDiscard(playerIndex) {
        const prevPlayer = (playerIndex + 3) % 4;
        const pile = this.discards[prevPlayer];
        if (!pile || pile.length === 0) {
            return { allowed: false, reason: 'Solunuzda çekilecek taş yok.' };
        }
        if (this.players[playerIndex].hasOpened) {
            return { allowed: true };
        }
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
                    : `101 açmadan önce yandan alınan taşı kullanarak en az ${evalRes.minRunScore} puan veya ${evalRes.minPairs} çift açmanız gerekir.`
            };
        }
        return { allowed: true };
    }

    // Yandan taş çekilebilir mi? (Oyuncu 101'i geçemese de çekip deneyebilir; açamazsa Taşı Bırak ile geri bırakabilir)
    canDrawFromDiscard(playerIndex) {
        if (this.gameOver || this.turn !== playerIndex || this.turnPhase !== 'draw') {
            return { allowed: false, reason: 'Sıra çekme aşamasında değil.' };
        }
        const prevPlayer = (playerIndex + 3) % 4;
        const pile = this.discards[prevPlayer];
        if (pile.length === 0) {
            return { allowed: false, reason: 'Solunuzda çekilecek taş yok.' };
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
        // Yandan taş alınınca taşı atan oyuncuya taşın değerinin 10 katı ceza yazılır
        const penaltyVal = tile.isOkey ? (this.okeyValue || 1) : tile.getEffectiveValue(this);
        const penaltyAmount = penaltyVal * 10;
        this.addScore(prevPlayer, penaltyAmount);
        p.drawnDiscardPenalty = { targetSeat: prevPlayer, amount: penaltyAmount };
        tile._leftTakePenalty = { targetSeat: prevPlayer, amount: penaltyAmount };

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
        if (p.drawnDiscardPenalty && p.drawnDiscardPenalty.amount) {
            this.addScore(p.drawnDiscardPenalty.targetSeat, -p.drawnDiscardPenalty.amount);
        }
        p.drawnDiscardPenalty = null;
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
        p.drawnDiscardPenalty = null;

        // İşlek taş veya Okey atma cezası (+101) — son bitiş taşı hariç
        let penaltyReason = null;
        if (!isWinningDiscard) {
            if (discardedTile.isOkey) {
                this.addScore(playerIndex, 101);
                penaltyReason = 'okey_discard_penalty';
            } else if (this.isTilePlayableOnTable(discardedTile)) {
                this.addScore(playerIndex, 101);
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
        this.addScore(winnerIndex, finishBonus);
        for (let i = 0; i < 4; i++) {
            if (i === winnerIndex) continue;
            if (this.settings && this.settings.paired && i === partnerIdx) {
                // Eşli modda kazananın ortağı bu el ceza puanı almaz
                continue;
            }
            const opp = this.players[i];
            if (!opp.hasOpened) {
                this.addScore(i, 202 * winMultiplier);
            } else {
                const handSum = opp.tiles.reduce((sum, t) => sum + (t.isOkey ? 101 : t.value), 0);
                // Vikipedi 101 kuralı: Çift açan oyuncu kaybederse elindeki taşlar 2 kat ceza yazılır
                const oppPairMult = opp.openedType === 'pairs' ? 2 : 1;
                this.addScore(i, handSum * winMultiplier * oppPairMult);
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
                this.addScore(i, 202);
            } else {
                const handSum = p.tiles.reduce((sum, t) => sum + (t.isOkey ? 101 : t.value), 0);
                const pairMult = p.openedType === 'pairs' ? 2 : 1;
                this.addScore(i, handSum * pairMult);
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
    // requireExactOrder=true iken ıstakadaki diziliş sırası birebir kontrol edilir (örn: 12-13-Okey geçersiz, Okey-12-13 geçerlidir).
    isValidMeld(group, requireExactOrder = false) {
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
        if (requireExactOrder) {
            let inferredStart = null;
            for (let i = 0; i < L; i++) {
                const t = group[i];
                if (t.isOkey) continue;
                const candStart = t.value - i;
                if (inferredStart === null) {
                    inferredStart = candStart;
                } else if (candStart !== inferredStart) {
                    return bestSet || { valid: false };
                }
            }
            const endPos = inferredStart + L - 1;
            if (inferredStart === null || inferredStart < 1 || endPos > 13) {
                return bestSet || { valid: false };
            }
            let score = 0;
            for (let i = 0; i < L; i++) {
                score += inferredStart + i;
            }
            const exactRun = {
                valid: true,
                type: 'run',
                color: targetColor,
                startPos: inferredStart,
                endPos,
                tiles: [...group],
                score
            };
            if (bestSet && bestSet.score >= exactRun.score) {
                return bestSet;
            }
            return exactRun;
        }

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

    getTeamRoundScores() {
        const rs = this.roundScores || [0, 0, 0, 0];
        return [
            (rs[0] || 0) + (rs[2] || 0),
            (rs[1] || 0) + (rs[3] || 0)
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
                const res = this.isValidMeld(g, true);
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
            p.openedScore = finalScore;
            p.openedPairCount = 0;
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
            p.openedScore = 0;
            p.openedPairCount = pairsToOpen.length;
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
    // mustIncludeTileId verilirse o taş kesinlikle açılan perlerin içinde korunur
    _ensureDiscardTileLeft(allTiles, meldsToOpen, mustIncludeTileId = null) {
        const usedIds = new Set();
        meldsToOpen.forEach(m => m.tiles.forEach(t => usedIds.add(t.id)));
        const remaining = allTiles.filter(t => !usedIds.has(t.id));
        if (remaining.length >= 1) return meldsToOpen;

        const adjusted = meldsToOpen.map(m => ({ ...m, tiles: [...m.tiles] }));
        let bestCandidate = null;

        for (let i = 0; i < adjusted.length; i++) {
            const m = adjusted[i];
            if (m.tiles.length < 4) continue;

            if (m.type === 'set') {
                for (let k = 0; k < m.tiles.length; k++) {
                    const removed = m.tiles[k];
                    if (mustIncludeTileId !== null && removed.id === mustIncludeTileId) continue;
                    const newTiles = m.tiles.filter((_, idx) => idx !== k);
                    const check = this.isValidMeld(newTiles);
                    if (!check.valid) continue;
                    const scoreLoss = m.score - check.score;
                    // Okey'i son bitiş taşı olarak elde bırakabiliyorsak büyük öncelik ver
                    const priority = (removed.isOkey ? 1000 : 0) - scoreLoss;
                    if (!bestCandidate || priority > bestCandidate.priority) {
                        bestCandidate = { idx: i, meld: check, priority };
                    }
                }
            } else if (m.type === 'run') {
                const head = m.tiles[0];
                if (mustIncludeTileId === null || head.id !== mustIncludeTileId) {
                    const trimmedHead = this.isValidMeld(m.tiles.slice(1));
                    if (trimmedHead.valid) {
                        const scoreLoss = m.score - trimmedHead.score;
                        const priority = (head.isOkey ? 1000 : 0) - scoreLoss;
                        if (!bestCandidate || priority > bestCandidate.priority) {
                            bestCandidate = { idx: i, meld: trimmedHead, priority };
                        }
                    }
                }
                const tail = m.tiles[m.tiles.length - 1];
                if (mustIncludeTileId === null || tail.id !== mustIncludeTileId) {
                    const trimmedTail = this.isValidMeld(m.tiles.slice(0, -1));
                    if (trimmedTail.valid) {
                        const scoreLoss = m.score - trimmedTail.score;
                        const priority = (tail.isOkey ? 1000 : 0) - scoreLoss;
                        if (!bestCandidate || priority > bestCandidate.priority) {
                            bestCandidate = { idx: i, meld: trimmedTail, priority };
                        }
                    }
                }
            }
        }

        if (bestCandidate) {
            adjusted[bestCandidate.idx] = bestCandidate.meld;
            return adjusted;
        }

        if (adjusted.length > 1) {
            // mustIncludeTileId içermeyen en düşük puanlı peri çıkar
            let dropIdx = -1;
            let lowestScore = Infinity;
            for (let i = 0; i < adjusted.length; i++) {
                const hasMust = mustIncludeTileId !== null && adjusted[i].tiles.some(t => t.id === mustIncludeTileId);
                if (!hasMust && adjusted[i].score < lowestScore) {
                    lowestScore = adjusted[i].score;
                    dropIdx = i;
                }
            }
            if (dropIdx !== -1) {
                adjusted.splice(dropIdx, 1);
            } else {
                adjusted.pop();
            }
        }
        return adjusted;
    }

    open101Hand(playerIndex, openType = 'runs') {
        const p = this.players[playerIndex];
        const drawnId = (p.drawnDiscardTileId !== null && p.drawnDiscardTileId !== undefined)
            ? p.drawnDiscardTileId
            : null;
        const prevPlayer = (playerIndex + 3) % 4;
        const katlamaliBlockRuns = Boolean(
            drawnId !== null &&
            this.settings &&
            this.settings.katlamali &&
            this.players[prevPlayer] &&
            this.players[prevPlayer].openedType === 'pairs'
        );

        const evalRes = this.evaluate101Hand(p.tiles);

        if (openType === 'runs' && evalRes.canOpenRuns && !katlamaliBlockRuns) {
            const finalMelds = this._ensureDiscardTileLeft(p.tiles, evalRes.melds, drawnId);
            const finalScore = finalMelds.reduce((s, m) => s + m.score, 0);
            const reqRuns = this.minRunScoreToOpen || 101;
            const usedCount = finalMelds.reduce((s, m) => s + m.tiles.length, 0);
            if (finalScore < reqRuns || p.tiles.length - usedCount < 1) {
                return { success: false };
            }
            if (drawnId !== null) {
                const usedDrawn = finalMelds.some(m => m.tiles.some(t => t.id === drawnId));
                if (!usedDrawn) {
                    return { success: false, reason: 'must_use_drawn_discard' };
                }
            }

            p.hasOpened = true;
            p.openedType = 'runs';
            p.openedScore = finalScore;
            p.openedPairCount = 0;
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
                // drawnId içermeyen bir çifti çıkar (mümkünse Okey içeren çifti tercih ederek Okey'i bitiş taşı bırak)
                let dropIdx = -1;
                for (let i = pairsToOpen.length - 1; i >= 0; i--) {
                    const hasDrawn = drawnId !== null && pairsToOpen[i].tiles.some(t => t.id === drawnId);
                    if (!hasDrawn) {
                        dropIdx = i;
                        if (pairsToOpen[i].tiles.some(t => t.isOkey)) break;
                    }
                }
                if (dropIdx !== -1) {
                    pairsToOpen.splice(dropIdx, 1);
                } else {
                    pairsToOpen = pairsToOpen.slice(0, pairsToOpen.length - 1);
                }
            }

            if (pairsToOpen.length < reqPairs || p.tiles.length - pairsToOpen.length * 2 < 1) {
                return { success: false };
            }
            if (drawnId !== null) {
                const usedDrawn = pairsToOpen.some(m => m.tiles.some(t => t.id === drawnId));
                if (!usedDrawn) {
                    return { success: false, reason: 'must_use_drawn_discard' };
                }
            }

            p.hasOpened = true;
            p.openedType = 'pairs';
            p.openedScore = 0;
            p.openedPairCount = pairsToOpen.length;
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
        const addedRuns = [];
        const addedPairs = [];
        let workingTiles = [...p.tiles];

        if (p.openedType === 'pairs') {
            // Eğer Okey hariç taşların tamamı çift olabiliyorsa Okey'i son bitiş taşı olarak sakla (-202/-404!)
            const okeys = workingTiles.filter(t => t.isOkey);
            const regs = workingTiles.filter(t => !t.isOkey);
            let pairSource = workingTiles;
            if (okeys.length === 1 && regs.length >= 2 && regs.length % 2 === 0) {
                const regPairs = this.findPairs(regs);
                if (regPairs.leftovers.length === 0) {
                    pairSource = regs;
                }
            }
            const { pairs } = this.findPairs(pairSource);
            for (const pair of pairs) {
                if (workingTiles.length - 2 >= 1) {
                    addedPairs.push({
                        type: 'pair',
                        tiles: [...pair],
                        score: this.calculatePairScore(pair)
                    });
                    const pairIds = new Set(pair.map(t => t.id));
                    workingTiles = workingTiles.filter(t => !pairIds.has(t.id));
                }
            }
        } else {
            // Önce Okey'i son bitiş taşı olarak saklayarak el bitirilebiliyor mu kontrol et
            const okeys = workingTiles.filter(t => t.isOkey);
            const regs = workingTiles.filter(t => !t.isOkey);
            let chosenMelds = [];
            if (okeys.length >= 1 && regs.length >= 3) {
                const regOnly = this.findBestNonOverlappingMelds(regs, 'run');
                if (regOnly.usedTileIds.size === regs.length && okeys.length === 1) {
                    chosenMelds = regOnly.melds;
                }
            }
            if (chosenMelds.length === 0) {
                const { melds } = this.findBestNonOverlappingMelds(workingTiles, 'run');
                if (melds.length > 0) {
                    chosenMelds = this._ensureDiscardTileLeft(workingTiles, melds);
                }
            }
            for (const m of chosenMelds) {
                if (workingTiles.length - m.tiles.length >= 1) {
                    addedRuns.push(m);
                    const mIds = new Set(m.tiles.map(t => t.id));
                    workingTiles = workingTiles.filter(t => !mIds.has(t.id));
                }
            }
            // Masada başkası çift açtıysa kalan taşlardan çift de işleyebilir
            if (canLayPairs && workingTiles.length >= 3) {
                const { pairs } = this.findPairs(workingTiles);
                for (const pair of pairs) {
                    if (workingTiles.length - 2 >= 1) {
                        addedPairs.push({
                            type: 'pair',
                            tiles: [...pair],
                            score: this.calculatePairScore(pair)
                        });
                        const pairIds = new Set(pair.map(t => t.id));
                        workingTiles = workingTiles.filter(t => !pairIds.has(t.id));
                    }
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

        return { success: true, count: addedMelds.length, runCount: addedRuns.length, pairCount: addedPairs.length };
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

        // 3. DÜZ PERDEN OKEY ALMA (101 Okey kuralı: 4-4-OKEY gibi 3 taşlı perden tek taşla okey alınamaz;
        // önce eksik diğer 4 eklenerek per 4 taşa tamamlanır, ardından son renk 4 konulunca okey alınır)
        if (meld.type === 'set') {
            if (meld.tiles.length < 4) return { valid: false };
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

        // Öncelik 1: Perde veya çiftte OKEY varsa ve bu taş OKEY'in yerine geçiyorsa OKEY'i geri al!
        // Rakibin açtığı per veya çiftten okey alınırsa rakip +101 ceza daha yer.
        const swapRes = this.canSwapOkeyFromMeld(tile, targetMeld);
        if (swapRes.valid) {
            entry.melds[meldIndex] = swapRes.newMeld;
            p.tiles[tileIdx] = swapRes.swappedOkey;
            const isPartner = Boolean(
                this.settings &&
                this.settings.paired &&
                this.getPartnerIndex(playerIndex) === entry.playerIndex
            );
            const isOpponent = entry.playerIndex !== playerIndex && !isPartner;
            if (isOpponent) {
                this.addScore(entry.playerIndex, 101);
            }
            return {
                success: true,
                swappedOkey: swapRes.swappedOkey,
                okeyTakePenaltyTarget: isOpponent ? entry.playerIndex : null,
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

    // Elindeki işlenebilecek tüm taşları öncelik sırasıyla masaya işle:
    // 1) Önce masadaki Okey'leri değiştirip al (rakiplere +101 ceza + bedava Okey!)
    // 2) Sonra normal taşları (en yüksek puanlıdan başlayarak) işle — böylece elde Okey varsa son bitiş taşı olarak kalır!
    // 3) En son çare: elde tam 2 taş kalmışsa ve normal taş işlenemiyorsa Okey'i işleyip bitir!
    autoLayOffAllPossible(playerIndex, allowOkeyLayoff = false) {
        const p = this.players[playerIndex];
        if (!p.hasOpened) return 0;

        let laidOffCount = 0;
        let changed = true;

        const isOpponentEntry = (entry) => {
            if (entry.playerIndex === playerIndex) return false;
            if (this.settings && this.settings.paired && this.getPartnerIndex(playerIndex) === entry.playerIndex) {
                return false;
            }
            return true;
        };

        while (changed) {
            changed = false;

            // AŞAMA 1: Okey takası (önce rakiplerin perlerinden Okey çal!)
            const nonOkeys = p.tiles.filter(t => !t.isOkey);
            const entryOrder = this.tableOpenedMelds
                .map((entry, eIdx) => ({ entry, eIdx, opp: isOpponentEntry(entry) }))
                .sort((a, b) => (b.opp ? 1 : 0) - (a.opp ? 1 : 0));

            for (const tile of nonOkeys) {
                for (const { entry, eIdx } of entryOrder) {
                    for (let mIdx = 0; mIdx < entry.melds.length; mIdx++) {
                        if (this.canSwapOkeyFromMeld(tile, entry.melds[mIdx]).valid) {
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
            if (changed) continue;

            // AŞAMA 2: Normal taşları işle (yüksek değerli taşları önce işle ki çift açan 2 taş sınırına takılsa bile büyük taşlar gitsin)
            if (p.tiles.length > 1) {
                const sortedRegulars = p.tiles
                    .filter(t => !t.isOkey)
                    .sort((a, b) => b.value - a.value);

                for (const tile of sortedRegulars) {
                    for (let eIdx = 0; eIdx < this.tableOpenedMelds.length; eIdx++) {
                        const entry = this.tableOpenedMelds[eIdx];
                        if (p.openedType === 'pairs' && entry.playerIndex === playerIndex) continue;
                        for (let mIdx = 0; mIdx < entry.melds.length; mIdx++) {
                            if (p.openedType === 'pairs' && this.getMeldTurnLayoffCount(eIdx, mIdx) >= 2) continue;
                            if (this.canAddTileToMeld(tile, entry.melds[mIdx]).valid) {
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
            if (changed) continue;

            // AŞAMA 3: Yalnızca bitirme hamlesi için Okey işleme (elde 2 taş kaldıysa ve diğer taş işlenemediyse)
            if (allowOkeyLayoff && p.tiles.length === 2) {
                const okeyTile = p.tiles.find(t => t.isOkey);
                if (okeyTile) {
                    for (let eIdx = 0; eIdx < this.tableOpenedMelds.length; eIdx++) {
                        const entry = this.tableOpenedMelds[eIdx];
                        if (p.openedType === 'pairs' && entry.playerIndex === playerIndex) continue;
                        for (let mIdx = 0; mIdx < entry.melds.length; mIdx++) {
                            if (p.openedType === 'pairs' && this.getMeldTurnLayoffCount(eIdx, mIdx) >= 2) continue;
                            if (this.canAddTileToMeld(okeyTile, entry.melds[mIdx]).valid) {
                                const res = this.layOffTileToTableMeld(playerIndex, okeyTile.id, eIdx, mIdx);
                                if (res.success) {
                                    laidOffCount++;
                                    changed = true;
                                    break;
                                }
                            }
                        }
                        if (changed) break;
                    }
                }
            }
        }

        return laidOffCount;
    }

    // ========================================================
    // AI BOT KARARLARI (101 OKEY — GELİŞMİŞ KOLAY / ORTA / ZOR)
    // ========================================================

    getBotDifficulty() {
        return (this.settings && this.settings.botDifficulty) || 'medium';
    }

    // Masada görünen tüm taşları say (taş sayma / ölü taş analizi)
    getBotVisibleTileCounts(playerIndex) {
        const seen = new Map();
        const bump = (t) => {
            if (!t || t.isOkey) return;
            const key = `${t.color}:${t.value}`;
            seen.set(key, (seen.get(key) || 0) + 1);
        };

        if (this.indicator) bump(this.indicator);
        const p = this.players[playerIndex];
        if (p && Array.isArray(p.tiles)) {
            p.tiles.forEach(bump);
        }
        for (const entry of this.tableOpenedMelds) {
            for (const meld of entry.melds) {
                for (const t of meld.tiles) bump(t);
            }
        }
        for (const pile of this.discards) {
            for (const t of pile) bump(t);
        }

        return {
            seen,
            unseenCount: (color, value) => {
                if (value < 1 || value > 13) return 0;
                const count = seen.get(`${color}:${value}`) || 0;
                return Math.max(0, 2 - count);
            }
        };
    }

    // Bir taşın bu oyuncu tarafından masaya kurallara uygun şekilde işlenip işlenemeyeceğini kontrol et
    canPlayerLegallyLayOffTile(playerIndex, tile) {
        const p = this.players[playerIndex];
        if (!p || !p.hasOpened || !tile) return false;
        for (let eIdx = 0; eIdx < this.tableOpenedMelds.length; eIdx++) {
            const entry = this.tableOpenedMelds[eIdx];
            for (let mIdx = 0; mIdx < entry.melds.length; mIdx++) {
                const meld = entry.melds[mIdx];
                if (!tile.isOkey && this.canSwapOkeyFromMeld(tile, meld).valid) {
                    return true;
                }
                if (p.openedType === 'pairs') {
                    if (entry.playerIndex === playerIndex) continue;
                    if (this.getMeldTurnLayoffCount(eIdx, mIdx) >= 2) continue;
                }
                if (this.canAddTileToMeld(tile, meld).valid) {
                    return true;
                }
            }
        }
        return false;
    }

    // Botun el açma kararı (Seri / Çift / Bekle) — tüm 101 ve Katlamalı kurallarına %100 uyumlu
    decideAiOpen(playerIndex) {
        const p = this.players[playerIndex];
        if (!p || p.hasOpened) return null;

        const diff = this.getBotDifficulty();
        const drawnId = (p.drawnDiscardTileId !== null && p.drawnDiscardTileId !== undefined)
            ? p.drawnDiscardTileId
            : null;
        const prevPlayer = (playerIndex + 3) % 4;
        const katlamaliBlockRuns = Boolean(
            drawnId !== null &&
            this.settings &&
            this.settings.katlamali &&
            this.players[prevPlayer] &&
            this.players[prevPlayer].openedType === 'pairs'
        );

        const evalRes = this.evaluate101Hand(p.tiles);
        let validRuns = false;
        let runsLeftCount = Infinity;
        let runsLeftPenalty = Infinity;

        if (!katlamaliBlockRuns && evalRes.canOpenRuns) {
            const safeMelds = this._ensureDiscardTileLeft(p.tiles, evalRes.melds, drawnId);
            const safeScore = safeMelds.reduce((s, m) => s + m.score, 0);
            const usedIds = new Set();
            safeMelds.forEach(m => m.tiles.forEach(t => usedIds.add(t.id)));
            const usesDrawn = drawnId === null || usedIds.has(drawnId);
            if (safeScore >= evalRes.minRunScore && p.tiles.length - usedIds.size >= 1 && usesDrawn) {
                validRuns = true;
                const leftTiles = p.tiles.filter(t => !usedIds.has(t.id));
                runsLeftCount = leftTiles.length;
                runsLeftPenalty = leftTiles.reduce((s, t) => s + (t.isOkey ? 0 : t.value), 0);
            }
        }

        let validPairs = false;
        let pairsLeftCount = Infinity;
        let pairsLeftPenalty = Infinity;

        if (evalRes.canOpenPairs) {
            let pairsList = [...evalRes.pairs];
            if (p.tiles.length - pairsList.length * 2 < 1 && pairsList.length > evalRes.minPairs) {
                let dropIdx = pairsList.length - 1;
                if (drawnId !== null) {
                    const alt = pairsList.findIndex(pr => !pr.some(t => t.id === drawnId));
                    if (alt !== -1) dropIdx = alt;
                }
                pairsList.splice(dropIdx, 1);
            }
            const usedIds = new Set();
            pairsList.forEach(pr => pr.forEach(t => usedIds.add(t.id)));
            const usesDrawn = drawnId === null || usedIds.has(drawnId);
            if (pairsList.length >= evalRes.minPairs && p.tiles.length - usedIds.size >= 1 && usesDrawn) {
                validPairs = true;
                const leftTiles = p.tiles.filter(t => !usedIds.has(t.id));
                pairsLeftCount = leftTiles.length;
                pairsLeftPenalty = leftTiles.reduce((s, t) => s + (t.isOkey ? 0 : t.value), 0);
            }
        }

        if (!validRuns && !validPairs) return null;

        // Kolay modda mecbur değilse bazen açmayı bir tur geciktirebilir
        if (!p.mustOpenThisTurn && diff === 'easy' && Math.random() < 0.25) {
            return null;
        }

        if (validRuns && !validPairs) return 'runs';
        if (validPairs && !validRuns) return 'pairs';

        // İkisi de geçerliyse:
        // 1. Tek turda bitiş (Elden / Çift bitiş) varsa onu seç!
        if (runsLeftCount === 1) return 'runs';
        if (pairsLeftCount === 1) return 'pairs';

        // 2. Diğer 3 oyuncu zaten çift açtıysa ve el kötüyse çift açıp eli cezasız iptal et!
        const otherPairsCount = this.players.filter((pl, idx) => idx !== playerIndex && pl.hasOpened && pl.openedType === 'pairs').length;
        if (diff === 'hard' && otherPairsCount === 3 && runsLeftPenalty > 35) {
            return 'pairs';
        }

        // 3. Çift açmak kaybedince 2 kat ceza yazdığı için, çift açık ara daha az taş/ceza bırakmadıkça seri açmak daha güvenlidir
        if (pairsLeftCount <= 3 && pairsLeftPenalty * 2 < runsLeftPenalty) {
            return 'pairs';
        }

        return 'runs';
    }

    decideAiDraw(playerIndex) {
        const diff = this.getBotDifficulty();
        const canDiscardCheck = this.canDrawFromDiscard(playerIndex);
        if (!canDiscardCheck.allowed) return 'deck';

        const p = this.players[playerIndex];
        const prevPlayer = (playerIndex + 3) % 4;
        const candidateTile = this.discards[prevPlayer][this.discards[prevPlayer].length - 1];
        if (!candidateTile) return 'deck';

        // Henüz açmamışsa: sadece kurallara uygun olarak o taşla el açabiliyorsa yerden alabilir
        if (!p.hasOpened) {
            if (!this.canOpenWithLeftDiscard(playerIndex).allowed) {
                return 'deck';
            }
            if (candidateTile.isOkey) return 'discard';
            if (diff === 'easy' && Math.random() < 0.45) {
                return 'deck';
            }
            return 'discard';
        }

        // Zaten elini açmış bot için akıllı yerden çekme analizi:
        // 1. Okey ise her zaman al
        if (candidateTile.isOkey) return 'discard';

        // 2. Masadaki bir perden Okey çalabiliyorsa her zaman al (hem Okey kazanır hem rakiplere ceza!)
        const canSwapOkey = this.tableOpenedMelds.some(e =>
            e.melds.some(m => this.canSwapOkeyFromMeld(candidateTile, m).valid)
        );
        if (canSwapOkey) {
            return (diff === 'easy' && Math.random() < 0.35) ? 'deck' : 'discard';
        }

        // 3. Masadaki bir pere kurallara uygun işlenebiliyorsa al (hem taş eksiltir hem soldaki rakibe 10*değer ceza!)
        if (this.canPlayerLegallyLayOffTile(playerIndex, candidateTile)) {
            return (diff === 'easy' && Math.random() < 0.45) ? 'deck' : 'discard';
        }

        // 4. Çift açmış oyuncu yeni seri/düz per açamaz; sadece elinde yeni bir ÇİFT oluşturuyorsa al!
        if (p.openedType === 'pairs') {
            if (p.tiles.length >= 2) {
                const formsNewPair = p.tiles.some(t => !t.isOkey && t.color === candidateTile.color && t.value === candidateTile.value);
                if (formsNewPair) {
                    return (diff === 'easy' && Math.random() < 0.45) ? 'deck' : 'discard';
                }
            }
            return 'deck';
        }

        // 5. Seri açmış oyuncu: bu taşla hemen masaya indirebileceği yeni bir per (veya masada çift açan varsa çift) oluşuyorsa al!
        const testHand = [...p.tiles, candidateTile];
        const currentMelds = this.findBestNonOverlappingMelds(p.tiles, 'run');
        const newMelds = this.findBestNonOverlappingMelds(testHand, 'run');
        if (
            newMelds.usedTileIds.has(candidateTile.id) &&
            newMelds.usedTileIds.size > currentMelds.usedTileIds.size &&
            testHand.length - newMelds.usedTileIds.size >= 1
        ) {
            return (diff === 'easy' && Math.random() < 0.45) ? 'deck' : 'discard';
        }

        if (this.hasAnyPairOpenerOnTable() && p.tiles.length >= 2) {
            const formsPair = p.tiles.some(t => !t.isOkey && t.color === candidateTile.color && t.value === candidateTile.value);
            if (formsPair && diff !== 'easy') {
                return 'discard';
            }
        }

        return 'deck';
    }

    decideAiDiscard(playerIndex) {
        const diff = this.getBotDifficulty();
        const p = this.players[playerIndex];
        const tiles = p.tiles;
        if (!tiles || tiles.length === 0) return null;
        if (tiles.length === 1) return tiles[0].id;

        const nonOkeys = tiles.filter(t => !t.isOkey);
        if (nonOkeys.length === 0) return tiles[0].id;

        // Kolay mod: Okey atmaz, çoğunlukla işlek taş da atmaz ama ileri seviye taş sayma yapmaz
        if (diff === 'easy') {
            const { usedTileIds } = p.openedType === 'pairs'
                ? { usedTileIds: this.findPairs(tiles).usedIds }
                : this.findBestNonOverlappingMelds(tiles, 'run');
            let pool = nonOkeys.filter(t => !usedTileIds.has(t.id));
            if (pool.length === 0) pool = nonOkeys;
            const safePool = pool.filter(t => !this.isTilePlayableOnTable(t));
            const activePool = (safePool.length > 0 && Math.random() < 0.94) ? safePool : pool;
            if (Math.random() < 0.35) {
                return activePool[Math.floor(Math.random() * activePool.length)].id;
            }
            activePool.sort((a, b) => b.value - a.value);
            return activePool[0].id;
        }

        // ORTA ve ZOR MOD: Tecrübeli 101 Okey stratejisi
        // 1. İşlek taş koruması (+101 ceza yememek için işlek olmayan taş varsa kesinlikle işlek taş atma!)
        const safeNonOkeys = nonOkeys.filter(t => !this.isTilePlayableOnTable(t));
        const allowedBase = safeNonOkeys.length > 0 ? safeNonOkeys : nonOkeys;

        // 2. Aktif strateji (Çift mi, Seri mi?)
        const pairEval = this.findPairs(tiles);
        const runEval = this.findBestNonOverlappingMelds(tiles, !p.hasOpened ? 'score' : 'run');
        const minRunReq = this.minRunScoreToOpen || 101;
        const isPairsStrategy = p.openedType === 'pairs' || (
            !p.hasOpened &&
            pairEval.pairs.length >= 4 &&
            runEval.totalScore < minRunReq - 20
        );

        const protectedIds = isPairsStrategy ? pairEval.usedIds : runEval.usedTileIds;

        // Korunmayan güvenli taşlardan seç; hepsi korunuyorsa güvenli taşların tamamından en az zararlısını seç
        let pool = allowedBase.filter(t => !protectedIds.has(t.id));
        if (pool.length === 0) {
            pool = allowedBase;
        }

        // 3. Taş sayma ve masa/rakip analizi
        const counts = this.getBotVisibleTileCounts(playerIndex);
        const nextSeat = (playerIndex + 1) % 4;
        const nextPlayer = this.players[nextSeat];
        const nextDiscards = this.discards[nextSeat] || [];
        const isEndgame = this.deck.length <= 12 || this.players.some((pl, idx) => idx !== playerIndex && pl.hasOpened && pl.tiles.length <= 3);

        // Sağdaki oyuncunun (sıradaki rakibin) daha önce attığı taşlar — bunlara benzer taş atmak çok daha güvenlidir
        const nextDiscardedExact = new Set(nextDiscards.filter(t => !t.isOkey).map(t => `${t.color}:${t.value}`));
        const nextDiscardedNeighbors = new Set();
        for (const dt of nextDiscards) {
            if (dt.isOkey) continue;
            if (dt.value > 1) nextDiscardedNeighbors.add(`${dt.color}:${dt.value - 1}`);
            if (dt.value < 13) nextDiscardedNeighbors.add(`${dt.color}:${dt.value + 1}`);
        }

        const scored = pool.map(candidate => {
            let keepScore = 0;

            // Katman 1: Halihazırda geçerli per/çift içindeki taşları koru
            if (protectedIds.has(candidate.id)) {
                keepScore += 100;
            }

            // Katman 2: El içi sinerji (bağlantılı taşları asla gereksiz bozma)
            let connectionCount = 0;

            if (isPairsStrategy) {
                const twinUnseen = counts.unseenCount(candidate.color, candidate.value);
                if (twinUnseen >= 1) {
                    keepScore += (diff === 'hard' ? 18 : 14);
                    connectionCount = 1;
                } else {
                    keepScore -= 4;
                }
            } else {
                let duplicateCount = 0;

                for (const other of tiles) {
                    if (other.id === candidate.id || other.isOkey) continue;
                    if (other.color === candidate.color) {
                        const dv = Math.abs(other.value - candidate.value);
                        if (dv === 1) {
                            connectionCount++;
                            const lowEnd = Math.min(candidate.value, other.value) - 1;
                            const highEnd = Math.max(candidate.value, other.value) + 1;
                            const liveOuts = counts.unseenCount(candidate.color, lowEnd) + counts.unseenCount(candidate.color, highEnd);
                            // 101 açmadan önce yüksek değerli bağlantılı taşlar açılış için çok değerlidir
                            const highBonus = (!p.hasOpened && candidate.value >= 7) ? (candidate.value * 0.45) : 0;
                            keepScore += 18 + highBonus + (diff === 'hard' ? liveOuts * 2.0 : liveOuts * 0.8);
                        } else if (dv === 2) {
                            const midVal = (candidate.value + other.value) / 2;
                            const midOuts = counts.unseenCount(candidate.color, midVal);
                            if (midOuts > 0) {
                                connectionCount++;
                                const highBonus = (!p.hasOpened && candidate.value >= 8) ? (candidate.value * 0.25) : 0;
                                keepScore += 9 + highBonus + (diff === 'hard' ? midOuts * 1.5 : 0.6);
                            }
                        } else if (dv === 0) {
                            duplicateCount++;
                        }
                    } else if (other.value === candidate.value) {
                        connectionCount++;
                        let otherColorsLive = 0;
                        for (const col of OKEY_COLORS) {
                            if (col !== candidate.color && col !== other.color) {
                                otherColorsLive += counts.unseenCount(col, candidate.value);
                            }
                        }
                        const highBonus = (!p.hasOpened && candidate.value >= 7) ? (candidate.value * 0.45) : 0;
                        keepScore += 14 + highBonus + (diff === 'hard' ? otherColorsLive * 1.4 : 0.6);
                    }
                }

                // Seri oynarken aynı taşın 2. kopyası (çift gitmiyorsak) eli tıkar -> atılması tercih edilir
                if (duplicateCount > 0) {
                    keepScore -= (diff === 'hard' ? 12 : 6);
                }

                // Hiç bağlantısı yoksa ve etrafındaki komşular da tükendiyse ölü taştır -> ilk at!
                if (connectionCount === 0 && diff === 'hard') {
                    const liveAdj = counts.unseenCount(candidate.color, candidate.value - 1) +
                        counts.unseenCount(candidate.color, candidate.value + 1);
                    if (liveAdj === 0) {
                        keepScore -= 3.5;
                    }
                }
            }

            // Katman 3: Bağlantısız taşlar arasında rakip güvenliği ve ceza optimizasyonu
            const candKey = `${candidate.color}:${candidate.value}`;
            if (nextDiscardedExact.has(candKey)) {
                keepScore -= (diff === 'hard' ? 3.5 : 1.8);
            } else if (nextDiscardedNeighbors.has(candKey)) {
                keepScore -= (diff === 'hard' ? 1.5 : 0.7);
            } else if (diff === 'hard' && !isEndgame && nextPlayer && nextPlayer.hasOpened) {
                // Sıradaki rakip açmışsa canlı yüksek taşları atarken temkinli ol (10*değer ceza riski)
                const liveNear = counts.unseenCount(candidate.color, candidate.value - 1) +
                    counts.unseenCount(candidate.color, candidate.value + 1);
                if (liveNear >= 2) {
                    keepScore += candidate.value * 0.16;
                }
            }

            // El açıldıktan sonra veya oyun sonunda yüksek sayılı gereksiz taşları öncelikle elden çıkar
            if (p.hasOpened) {
                keepScore -= candidate.value * (isEndgame ? 0.55 : 0.25);
            } else if (connectionCount === 0) {
                keepScore -= candidate.value * (isEndgame ? 0.35 : 0.15);
            }

            return { tile: candidate, keepScore };
        });

        // En düşük keepScore'a sahip taşı at (eşitlikte yüksek sayılı olanı at)
        scored.sort((a, b) => a.keepScore - b.keepScore || (b.tile.value - a.tile.value));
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
