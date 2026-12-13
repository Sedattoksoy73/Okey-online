// 101 Okey Online — Paylaşılan Oda & Oyun Otoritesi (Çevrimdışı Bot Modu + Render.com Socket.IO Sunucusu)
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const { OkeyEngine } = require('./engine.js');
        module.exports = factory(OkeyEngine);
    } else {
        root.Okey101RoomAuthority = factory(root.OkeyEngine).Okey101RoomAuthority;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (OkeyEngine) {
    'use strict';

    // Gerçek oyuncu katıldıkça ilk çıkarılacak bot her zaman Renas, sonra Lavin, en son Gülsüm'dür.
    const BOT_REMOVAL_ORDER = ['Renas', 'Lavin', 'Gülsüm'];
    const BOT_ADD_ORDER = ['Gülsüm', 'Lavin', 'Renas'];
    const VALID_TURN_DURATIONS = [0, 30, 45, 60, 75];

    class Okey101RoomAuthority {
        constructor(options = {}) {
            this.deliver = typeof options.deliver === 'function'
                ? options.deliver
                : (() => {});
            this.rooms = new Map();
            this.disconnectTimers = new Map();
        }

        sanitizeRoomCode(raw) {
            const cleaned = String(raw || '')
                .toUpperCase()
                .replace(/[^A-Z0-9_-]/g, '')
                .slice(0, 12);
            return cleaned || '';
        }

        generate4DigitRoomCode() {
            for (let attempt = 0; attempt < 100; attempt++) {
                const code = String(Math.floor(1000 + Math.random() * 9000));
                if (!this.rooms.has(code)) return code;
            }
            let seq = 1000;
            while (this.rooms.has(String(seq))) seq++;
            return String(seq);
        }

        sanitizePlayerName(raw) {
            const cleaned = String(raw || '')
                .trim()
                .replace(/\s+/g, ' ')
                .slice(0, 18);
            return cleaned || 'Oyuncu';
        }

        randomToken() {
            const bytes = new Uint8Array(12);
            if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
                globalThis.crypto.getRandomValues(bytes);
            } else {
                for (let i = 0; i < bytes.length; i++) {
                    bytes[i] = Math.floor(Math.random() * 256);
                }
            }
            return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        }

        normalizeTurnDuration(raw, fallbackBool = false) {
            const num = Number(raw);
            if (VALID_TURN_DURATIONS.includes(num)) return num;
            return fallbackBool ? 30 : 0;
        }

        createRoomRecord(roomCode, settings = {}) {
            const turnDurationSec = this.normalizeTurnDuration(settings.turnDurationSec, settings.timerEnabled);
            const room = {
                code: roomCode,
                phase: 'lobby',
                hostSeat: null,
                seats: [null, null, null, null],
                seatBotNames: [null, 'Renas', 'Lavin', 'Gülsüm'],
                settings: {
                    katlamali: Boolean(settings.katlamali),
                    paired: Boolean(settings.paired),
                    botDifficulty: ['easy', 'medium', 'hard'].includes(settings.botDifficulty)
                        ? settings.botDifficulty
                        : 'medium',
                    turnDurationSec,
                    timerEnabled: turnDurationSec > 0
                },
                engine: new OkeyEngine(),
                aiRunning: false,
                roundToken: 0,
                turnTimer: null,
                turnDeadline: null,
                lastMessage: 'Oyuncular bekleniyor...'
            };
            this.assignBotNamesForRoom(room);
            this.rooms.set(roomCode, room);
            return room;
        }

        // Gerçek oyuncu sayısına göre aktif bot isimlerini korur/günceller:
        // 1 gerçek: Renas, Lavin, Gülsüm | 2 gerçek: Lavin, Gülsüm | 3 gerçek: Gülsüm | 4 gerçek: yok
        assignBotNamesForRoom(room) {
            const emptySeats = [];
            for (let i = 0; i < 4; i++) {
                if (!room.seats[i]) emptySeats.push(i);
            }
            const emptyCount = emptySeats.length;
            const neededBots = BOT_REMOVAL_ORDER.slice(Math.max(0, 3 - emptyCount));

            const used = new Set();
            const nextBotNames = [null, null, null, null];

            for (const s of emptySeats) {
                const cur = room.seatBotNames ? room.seatBotNames[s] : null;
                if (cur && neededBots.includes(cur) && !used.has(cur)) {
                    nextBotNames[s] = cur;
                    used.add(cur);
                }
            }

            const unassigned = neededBots.filter(name => !used.has(name));
            let idx = 0;
            for (const s of emptySeats) {
                if (!nextBotNames[s]) {
                    nextBotNames[s] = unassigned[idx++] || `Bot ${s + 1}`;
                }
            }

            room.seatBotNames = nextBotNames;

            if (room.phase === 'playing' && room.engine && Array.isArray(room.engine.players)) {
                for (const s of emptySeats) {
                    if (room.engine.players[s]) {
                        room.engine.players[s].isHuman = false;
                        room.engine.players[s].name = room.seatBotNames[s];
                    }
                }
            }
        }

        // Gerçek oyuncu katılırken boş koltuk seçimi:
        // Masa tamamen boşsa oda sahibi Güney (0) koltuğuna oturur; sonraki katılanlar her zaman ilk önce Renas, sonra Lavin, en son Gülsüm koltuğunu devralır.
        pickJoinSeat(room) {
            if (room.seats.every(s => s === null)) {
                return 0;
            }
            for (const botName of BOT_REMOVAL_ORDER) {
                const idx = room.seats.findIndex((s, i) => s === null && room.seatBotNames[i] === botName);
                if (idx !== -1) return idx;
            }
            return room.seats.findIndex(s => s === null);
        }

        serializeTile(t) {
            if (!t) return null;
            return {
                id: t.id,
                color: t.color,
                value: t.value,
                isFake: Boolean(t.isFake),
                isOkey: Boolean(t.isOkey)
            };
        }

        buildClientPayload(room, seatIndex, soundOverride = null) {
            const isPlaying = room.phase === 'playing';
            const engine = room.engine;

            const lobbySeats = room.seats.map((s, idx) => ({
                seat: idx,
                occupied: Boolean(s),
                name: s ? s.name : (room.seatBotNames[idx] || BOT_ADD_ORDER[idx % BOT_ADD_ORDER.length]),
                isHuman: Boolean(s),
                connected: s ? Boolean(s.connected) : false,
                isHost: room.hostSeat === idx
            }));

            const payload = {
                kind: 'state',
                roomCode: room.code,
                phase: room.phase,
                mySeat: seatIndex,
                hostSeat: room.hostSeat,
                isHost: room.hostSeat === seatIndex,
                settings: { ...room.settings },
                lobbySeats,
                lastMessage: room.lastMessage,
                sound: soundOverride
            };

            if (isPlaying) {
                const myPlayer = engine.players[seatIndex];
                payload.game = {
                    roundNumber: engine.roundNumber,
                    starterPlayerIndex: engine.starterPlayerIndex,
                    turn: engine.turn,
                    turnPhase: engine.turnPhase,
                    turnDeadline: room.turnDeadline,
                    deckCount: engine.deck.length,
                    indicator: this.serializeTile(engine.indicator),
                    okeyColor: engine.okeyColor,
                    okeyValue: engine.okeyValue,
                    gameOver: engine.gameOver,
                    winner: engine.winner,
                    winType: engine.winType,
                    scores: [...engine.scores],
                    roundScores: [...(engine.roundScores || [0, 0, 0, 0])],
                    teamScores: engine.getTeamScores(),
                    teamRoundScores: engine.getTeamRoundScores(),
                    minRunScoreToOpen: engine.minRunScoreToOpen || 101,
                    minPairsToOpen: engine.minPairsToOpen || 5,
                    myHand: myPlayer ? myPlayer.tiles.map(t => this.serializeTile(t)) : [],
                    canDrawFromDiscard: engine.canDrawFromDiscard(seatIndex),
                    canReturnDrawnDiscard: engine.canReturnDrawnDiscard(seatIndex),
                    drawnDiscardTileId: myPlayer ? myPlayer.drawnDiscardTileId : null,
                    canUndoTurn: engine.canUndoTurn(seatIndex),
                    players: engine.players.map((p, idx) => ({
                        id: p.id,
                        name: p.name,
                        isHuman: p.isHuman,
                        connected: room.seats[idx] ? Boolean(room.seats[idx].connected) : false,
                        tileCount: p.tiles.length,
                        hasOpened: p.hasOpened,
                        openedType: p.openedType,
                        openedScore: p.openedScore || 0,
                        openedPairCount: p.openedPairCount || 0,
                        mustOpenThisTurn: Boolean(p.mustOpenThisTurn)
                    })),
                    discardsTop: engine.discards.map(pile => pile.length > 0 ? this.serializeTile(pile[pile.length - 1]) : null),
                    turnMeldLayoffCounts: engine.turnMeldLayoffCounts ? Object.fromEntries(engine.turnMeldLayoffCounts) : {},
                    tableOpenedMelds: engine.tableOpenedMelds.map(entry => ({
                        playerIndex: entry.playerIndex,
                        playerName: entry.playerName,
                        type: entry.type,
                        melds: entry.melds.map(m => ({
                            type: m.type,
                            score: m.score,
                            tiles: m.tiles.map(t => this.serializeTile(t))
                        }))
                    }))
                };
            }

            return payload;
        }

        deliverToClient(clientId, data) {
            this.deliver(clientId, data);
        }

        sendError(clientId, error) {
            this.deliverToClient(clientId, { kind: 'error', error });
        }

        broadcastRoom(room, soundOverride = null) {
            for (let seat = 0; seat < 4; seat++) {
                const occ = room.seats[seat];
                if (!occ) continue;
                const payload = this.buildClientPayload(room, seat, soundOverride);
                this.deliverToClient(occ.clientId, payload);
            }
        }

        findSeatByToken(room, token) {
            if (!token) return -1;
            return room.seats.findIndex(s => s && s.token === token);
        }

        clearTurnTimer(room) {
            if (room.turnTimer) {
                clearTimeout(room.turnTimer);
                room.turnTimer = null;
            }
            room.turnDeadline = null;
        }

        scheduleTurnTimer(room, preserveIfSameTurn = false) {
            const durationSec = this.normalizeTurnDuration(room.settings.turnDurationSec, room.settings.timerEnabled);
            if (durationSec <= 0 || room.phase !== 'playing' || room.engine.gameOver) {
                this.clearTurnTimer(room);
                return;
            }
            const currentTurn = room.engine.turn;
            const currentPlayer = room.engine.players[currentTurn];
            if (!currentPlayer || !currentPlayer.isHuman) {
                this.clearTurnTimer(room);
                return;
            }

            const now = Date.now();
            const remainingMs = (preserveIfSameTurn && room.turnDeadline && room.turnDeadline > now)
                ? (room.turnDeadline - now)
                : (durationSec * 1000);

            if (room.turnTimer) {
                clearTimeout(room.turnTimer);
                room.turnTimer = null;
            }

            const expectedRound = room.roundToken;
            const expectedCounter = room.engine.turnCounter;
            room.turnDeadline = now + remainingMs;

            room.turnTimer = setTimeout(() => {
                if (
                    room.phase !== 'playing' ||
                    room.engine.gameOver ||
                    room.roundToken !== expectedRound ||
                    room.engine.turn !== currentTurn ||
                    room.engine.turnCounter !== expectedCounter
                ) {
                    return;
                }
                this.handleHumanTurnTimeout(room, currentTurn);
            }, remainingMs + 150);
        }

        handleHumanTurnTimeout(room, seat) {
            const engine = room.engine;
            const player = engine.players[seat];
            if (!player || engine.gameOver || engine.turn !== seat) return;

            this.clearTurnTimer(room);

            if (engine.turnPhase === 'discard' && player.drawnDiscardTileId !== null && !player.hasOpened) {
                engine.returnDrawnDiscard(seat);
            }

            if (engine.turnPhase === 'draw') {
                if (engine.deck.length === 0) {
                    engine.finishRoundByDeckExhaustion();
                    room.lastMessage = `Süre doldu ve deste bitti! El sona erdi.`;
                    this.broadcastRoom(room, 'win');
                    return;
                }
                engine.drawFromDeck(seat);
            }

            if (engine.turnPhase === 'discard') {
                if (player.mustOpenThisTurn && !player.hasOpened) {
                    const evalRes = engine.evaluate101Hand(player.tiles);
                    if (evalRes.canOpen) {
                        engine.open101Hand(seat, evalRes.canOpenRuns ? 'runs' : 'pairs');
                    } else if (engine.canUndoTurn(seat)) {
                        engine.undoCurrentTurnPlays(seat);
                    }
                    if (!player.hasOpened && player.mustOpenThisTurn) {
                        player.mustOpenThisTurn = false;
                    }
                }

                if (player.hasOpened && player.tiles.length === 1) {
                    const winRes = engine.finishRoundWithWinner(seat, player.tiles[0].id, 'normal');
                    if (winRes) {
                        room.lastMessage = `${player.name} süre sonunda son taşıyla eli bitirdi!`;
                        this.broadcastRoom(room, 'win');
                        return;
                    }
                }

                if (player.tiles.length > 0) {
                    const discardTileId = engine.decideAiDiscard(seat);
                    engine.discardTile(seat, discardTileId);
                }

                if (engine.deck.length === 0) {
                    engine.finishRoundByDeckExhaustion();
                    room.lastMessage = `Süre doldu! ${player.name} son taşı attı, deste bitti.`;
                    this.broadcastRoom(room, 'win');
                    return;
                }

                const nextName = engine.players[engine.turn].name;
                room.lastMessage = `${player.name} süresi dolduğu için otomatik taş attı. Sıra: ${nextName}`;
                this.scheduleTurnTimer(room);
                this.broadcastRoom(room, 'discard');
                this.runBotTurnsIfNeeded(room, room.roundToken);
            }
        }

        handleClientDisconnected(clientId) {
            for (const room of this.rooms.values()) {
                for (let s = 0; s < 4; s++) {
                    const seatObj = room.seats[s];
                    if (seatObj && seatObj.clientId === clientId) {
                        seatObj.connected = false;
                        const disconnectedToken = seatObj.token;
                        const seatIndex = s;
                        if (room.phase === 'playing') {
                            const timerKey = `${room.code}:${seatIndex}:${disconnectedToken}`;
                            const tId = setTimeout(() => {
                                this.disconnectTimers.delete(timerKey);
                                const cur = room.seats[seatIndex];
                                if (!cur || cur.token !== disconnectedToken || cur.connected) {
                                    return;
                                }
                                const baseName = cur.name;
                                room.seats[seatIndex] = null;
                                if (room.hostSeat === seatIndex) {
                                    const nextHost = room.seats.findIndex(x => x !== null);
                                    room.hostSeat = nextHost === -1 ? null : nextHost;
                                }
                                const remaining = room.seats.filter(Boolean).length;
                                if (remaining === 0) {
                                    this.destroyRoom(room);
                                    return;
                                }
                                this.assignBotNamesForRoom(room);
                                const assignedBot = room.seatBotNames[seatIndex] || `${baseName} (Bot)`;
                                room.lastMessage = `${baseName} bağlantısı koptu; yerine ${assignedBot} devraldı.`;
                                this.scheduleTurnTimer(room);
                                this.broadcastRoom(room, null);
                                this.runBotTurnsIfNeeded(room, room.roundToken);
                            }, 3500);
                            this.disconnectTimers.set(timerKey, tId);
                        } else {
                            // Lobide kısa süreli yenileme yoksa koltuğu boşaltıp botu geri getir
                            const timerKey = `${room.code}:${seatIndex}:${disconnectedToken}`;
                            const tId = setTimeout(() => {
                                this.disconnectTimers.delete(timerKey);
                                const cur = room.seats[seatIndex];
                                if (!cur || cur.token !== disconnectedToken || cur.connected) return;
                                this.handleLeave(room, disconnectedToken);
                            }, 2500);
                            this.disconnectTimers.set(timerKey, tId);
                            this.broadcastRoom(room, null);
                        }
                    }
                }
            }
        }

        destroyRoom(room) {
            room.roundToken += 1;
            room.aiRunning = false;
            this.clearTurnTimer(room);
            this.rooms.delete(room.code);
        }

        handleIncomingMessage(msg) {
            if (!msg || !msg.type) return;

            if (msg.type === 'client_disconnected') {
                this.handleClientDisconnected(msg.clientId);
                return;
            }

            const clientId = msg.clientId;
            if (!clientId) return;

            if (msg.type === 'create_room') {
                const requestedCode = this.sanitizeRoomCode(msg.roomCode);
                const code = (requestedCode && !this.rooms.has(requestedCode))
                    ? requestedCode
                    : this.generate4DigitRoomCode();
                const room = this.createRoomRecord(code, msg.settings || {});
                this.handleJoin(room, clientId, msg.playerName, msg.token);
                return;
            }

            const roomCode = this.sanitizeRoomCode(msg.roomCode);

            if (msg.type === 'join' || msg.type === 'join_room') {
                if (!roomCode) {
                    this.sendError(clientId, 'Lütfen 4 haneli geçerli bir oda kodu girin.');
                    return;
                }
                let room = this.rooms.get(roomCode);
                if (!room) {
                    if (msg.autoCreate) {
                        room = this.createRoomRecord(roomCode, msg.settings || {});
                    } else {
                        this.sendError(clientId, `${roomCode} kodlu oda bulunamadı.`);
                        return;
                    }
                }
                this.handleJoin(room, clientId, msg.playerName, msg.token);
                return;
            }

            const room = this.rooms.get(roomCode);
            if (!room) {
                this.sendError(clientId, 'Oda bulunamadı veya kapatıldı.');
                return;
            }

            if (msg.type === 'leave') {
                this.handleLeave(room, msg.token);
                return;
            }

            const seat = this.findSeatByToken(room, msg.token);
            if (seat === -1) {
                this.sendError(clientId, 'Oturum geçersiz; lütfen tekrar katılın.');
                return;
            }

            if (msg.type === 'start') {
                if (seat !== room.hostSeat) {
                    this.sendError(clientId, 'Sadece oda sahibi oyunu başlatabilir.');
                    return;
                }
                this.handleStart(room);
            } else if (msg.type === 'next_round') {
                if (seat !== room.hostSeat) {
                    this.sendError(clientId, 'Sadece oda sahibi yeni eli başlatabilir.');
                    return;
                }
                this.handleNextRound(room);
            } else if (msg.type === 'back_to_lobby') {
                if (seat !== room.hostSeat) {
                    this.sendError(clientId, 'Sadece oda sahibi lobiye dönebilir.');
                    return;
                }
                room.roundToken += 1;
                room.aiRunning = false;
                this.clearTurnTimer(room);
                room.phase = 'lobby';
                this.assignBotNamesForRoom(room);
                room.lastMessage = 'Masa lobiye döndü. Ayarlar güncellenebilir.';
                this.broadcastRoom(room, null);
            } else if (msg.type === 'update_settings') {
                if (seat !== room.hostSeat) {
                    this.sendError(clientId, 'Sadece oda sahibi oyun modunu değiştirebilir.');
                    return;
                }
                if (room.phase !== 'lobby') {
                    this.sendError(clientId, 'Mod değişikliği sadece lobide yapılabilir.');
                    return;
                }
                if (typeof msg.katlamali === 'boolean') room.settings.katlamali = msg.katlamali;
                if (typeof msg.paired === 'boolean') room.settings.paired = msg.paired;
                if (msg.turnDurationSec !== undefined) {
                    const sec = this.normalizeTurnDuration(msg.turnDurationSec, false);
                    room.settings.turnDurationSec = sec;
                    room.settings.timerEnabled = sec > 0;
                } else if (typeof msg.timerEnabled === 'boolean') {
                    room.settings.timerEnabled = msg.timerEnabled;
                    room.settings.turnDurationSec = msg.timerEnabled
                        ? (room.settings.turnDurationSec > 0 ? room.settings.turnDurationSec : 30)
                        : 0;
                }
                if (typeof msg.botDifficulty === 'string' && ['easy', 'medium', 'hard'].includes(msg.botDifficulty)) {
                    room.settings.botDifficulty = msg.botDifficulty;
                }
                const diffMap = { easy: 'Kolay', medium: 'Orta', hard: 'Zor' };
                const diffLabel = diffMap[room.settings.botDifficulty || 'medium'];
                const timerLabel = room.settings.turnDurationSec > 0
                    ? `${room.settings.turnDurationSec}sn Süreli`
                    : 'Süresiz';
                const modeDesc = `${room.settings.paired ? 'Eşli' : 'Tekli'} · ${room.settings.katlamali ? 'Katlamalı' : 'Katlamasız'} · Bot: ${diffLabel} · ${timerLabel}`;
                room.lastMessage = `Oyun modu güncellendi: ${modeDesc}`;
                this.broadcastRoom(room, null);
            } else if (msg.type === 'change_seat') {
                if (room.phase !== 'lobby') {
                    this.sendError(clientId, 'Koltuk değişikliği sadece lobide yapılabilir.');
                    return;
                }
                const targetSeat = Number(msg.targetSeat);
                if (!Number.isInteger(targetSeat) || targetSeat < 0 || targetSeat > 3 || targetSeat === seat) {
                    return;
                }
                if (room.seats[targetSeat] !== null) {
                    this.sendError(clientId, 'Bu koltuk dolu; boş bir koltuğa geçebilirsiniz.');
                    return;
                }
                const mover = room.seats[seat];
                const displacedBotName = room.seatBotNames[targetSeat];
                room.seats[targetSeat] = mover;
                room.seats[seat] = null;
                room.seatBotNames[targetSeat] = null;
                room.seatBotNames[seat] = displacedBotName || room.seatBotNames[seat];
                if (room.hostSeat === seat) {
                    room.hostSeat = targetSeat;
                }
                this.assignBotNamesForRoom(room);
                room.lastMessage = `${mover.name} yer değiştirdi.`;
                this.broadcastRoom(room, null);
            } else if (msg.type === 'action') {
                this.handleAction(room, seat, clientId, msg.payload || {});
            }
        }

        handleJoin(room, clientId, rawName, existingToken) {
            const playerName = this.sanitizePlayerName(rawName);

            const byTokenSeat = this.findSeatByToken(room, existingToken);
            if (byTokenSeat !== -1) {
                const seatObj = room.seats[byTokenSeat];
                seatObj.clientId = clientId;
                seatObj.connected = true;
                seatObj.name = playerName;
                if (room.phase === 'playing' && room.engine.players[byTokenSeat]) {
                    room.engine.players[byTokenSeat].isHuman = true;
                    room.engine.players[byTokenSeat].name = playerName;
                }
                room.lastMessage = `${playerName} tekrar bağlandı.`;
                this.deliverToClient(clientId, {
                    kind: 'joined',
                    roomCode: room.code,
                    token: seatObj.token,
                    seat: byTokenSeat,
                    state: this.buildClientPayload(room, byTokenSeat, null)
                });
                this.broadcastRoom(room, null);
                return;
            }

            const disconnectedSameName = room.seats.findIndex(
                s => s && !s.connected && s.name.toLowerCase() === playerName.toLowerCase()
            );
            if (disconnectedSameName !== -1) {
                const seatObj = room.seats[disconnectedSameName];
                seatObj.clientId = clientId;
                seatObj.connected = true;
                if (room.phase === 'playing' && room.engine.players[disconnectedSameName]) {
                    room.engine.players[disconnectedSameName].isHuman = true;
                    room.engine.players[disconnectedSameName].name = playerName;
                }
                room.lastMessage = `${playerName} masaya geri döndü.`;
                this.deliverToClient(clientId, {
                    kind: 'joined',
                    roomCode: room.code,
                    token: seatObj.token,
                    seat: disconnectedSameName,
                    state: this.buildClientPayload(room, disconnectedSameName, null)
                });
                this.broadcastRoom(room, null);
                return;
            }

            const freeSeat = this.pickJoinSeat(room);
            if (freeSeat === -1) {
                this.sendError(clientId, 'Masa dolu (4/4 gerçek oyuncu).');
                return;
            }

            const replacedBotName = room.seatBotNames[freeSeat] || 'Bot';
            const token = this.randomToken();
            room.seats[freeSeat] = {
                token,
                clientId,
                name: playerName,
                connected: true
            };
            if (room.hostSeat === null) {
                room.hostSeat = freeSeat;
            }

            if (room.phase === 'playing' && room.engine.players[freeSeat]) {
                room.engine.players[freeSeat].isHuman = true;
                room.engine.players[freeSeat].name = playerName;
                room.lastMessage = `${playerName} oyuna katıldı (${replacedBotName} çıktı)!`;
            } else {
                room.lastMessage = `${playerName} odaya katıldı (${replacedBotName} çıktı).`;
            }

            this.assignBotNamesForRoom(room);

            this.deliverToClient(clientId, {
                kind: 'joined',
                roomCode: room.code,
                token,
                seat: freeSeat,
                state: this.buildClientPayload(room, freeSeat, null)
            });
            this.broadcastRoom(room, null);
        }

        handleLeave(room, token) {
            const seat = this.findSeatByToken(room, token);
            if (seat === -1) return;

            const leavingName = room.seats[seat].name;
            room.seats[seat] = null;

            if (room.hostSeat === seat) {
                const nextHost = room.seats.findIndex(s => s !== null);
                room.hostSeat = nextHost === -1 ? null : nextHost;
            }

            const remaining = room.seats.filter(Boolean).length;
            if (remaining === 0) {
                this.destroyRoom(room);
                return;
            }

            this.assignBotNamesForRoom(room);
            const botName = room.seatBotNames[seat] || 'Bot';

            if (room.phase === 'playing') {
                room.lastMessage = `${leavingName} masadan ayrıldı; yerine ${botName} eklendi.`;
                this.scheduleTurnTimer(room);
                this.broadcastRoom(room, null);
                this.runBotTurnsIfNeeded(room, room.roundToken);
            } else {
                room.lastMessage = `${leavingName} odadan ayrıldı (${botName} masaya oturdu).`;
                this.broadcastRoom(room, null);
            }
        }

        handleStart(room) {
            this.assignBotNamesForRoom(room);
            const configs = room.seats.map((s, idx) => ({
                name: s ? s.name : (room.seatBotNames[idx] || BOT_ADD_ORDER[idx % BOT_ADD_ORDER.length]),
                isHuman: Boolean(s)
            }));
            room.roundToken += 1;
            room.aiRunning = false;
            room.phase = 'playing';
            room.engine.reset(configs, room.settings);
            room.engine.startRound(room.hostSeat !== null ? room.hostSeat : 0);

            const starterName = room.engine.players[room.engine.turn].name;
            room.lastMessage = `101 Okey başladı! 22 taş ile ${starterName} başlıyor.`;
            this.scheduleTurnTimer(room);
            this.broadcastRoom(room, 'shuffle');
            this.runBotTurnsIfNeeded(room, room.roundToken);
        }

        handleNextRound(room) {
            this.assignBotNamesForRoom(room);
            room.roundToken += 1;
            room.aiRunning = false;
            room.engine.startNextRound();

            const starterName = room.engine.players[room.engine.turn].name;
            room.lastMessage = `${room.engine.roundNumber}. el başladı! 22 taş ile ${starterName} başlıyor.`;
            this.scheduleTurnTimer(room);
            this.broadcastRoom(room, 'shuffle');
            this.runBotTurnsIfNeeded(room, room.roundToken);
        }

        handleAction(room, seat, clientId, payload) {
            if (room.phase !== 'playing' || room.engine.gameOver) return;
            const engine = room.engine;
            if (engine.turn !== seat) {
                this.sendError(clientId, 'Sıra henüz sizde değil.');
                return;
            }

            const player = engine.players[seat];
            const actionType = payload.action;

            if (actionType === 'draw_deck') {
                if (engine.turnPhase !== 'draw') {
                    this.sendError(clientId, 'Bu aşamada taş çekemezsiniz.');
                    return;
                }
                if (engine.deck.length === 0) {
                    engine.finishRoundByDeckExhaustion();
                    this.clearTurnTimer(room);
                    room.lastMessage = 'Deste bitti! Kalan taşlar ceza puanlarına eklendi.';
                    this.broadcastRoom(room, 'win');
                    return;
                }
                engine.drawFromDeck(seat);
                room.lastMessage = `${player.name} ortadan taş çekti.`;
                this.scheduleTurnTimer(room, true);
                this.broadcastRoom(room, 'draw');
                return;
            }

            if (actionType === 'draw_discard') {
                if (engine.turnPhase !== 'draw') {
                    this.sendError(clientId, 'Bu aşamada yerden taş alamazsınız.');
                    return;
                }
                const canDraw = engine.canDrawFromDiscard(seat);
                if (!canDraw || !canDraw.allowed) {
                    this.sendError(clientId, (canDraw && canDraw.reason) || 'Yerden sadece elinizi açacaksanız taş alabilirsiniz.');
                    return;
                }
                const drawnTile = engine.drawFromDiscard(seat);
                const penSuffix = (drawnTile && drawnTile._leftTakePenalty)
                    ? ` (${engine.players[drawnTile._leftTakePenalty.targetSeat].name} +${drawnTile._leftTakePenalty.amount} ceza)`
                    : '';
                room.lastMessage = player.hasOpened
                    ? `${player.name} yandan taş çekti.${penSuffix}`
                    : `${player.name} yandan taş çekti${penSuffix} (açmak zorunda veya geri bırakabilir).`;
                this.scheduleTurnTimer(room, true);
                this.broadcastRoom(room, 'draw');
                return;
            }

            if (actionType === 'return_discard') {
                if (!engine.canReturnDrawnDiscard(seat)) {
                    this.sendError(clientId, 'Yandan çekilmiş geri bırakılacak taş bulunmuyor.');
                    return;
                }
                const resRet = engine.returnDrawnDiscard(seat);
                if (resRet.success) {
                    room.lastMessage = `${player.name} yandan aldığı taşı geri bıraktı.`;
                    this.scheduleTurnTimer(room, true);
                    this.broadcastRoom(room, 'move');
                }
                return;
            }

            const resolveArrangedSlots = (slotTileIds) => {
                if (!Array.isArray(slotTileIds) || (slotTileIds.length !== 32 && slotTileIds.length !== 28)) return null;
                const byId = new Map(player.tiles.map(t => [t.id, t]));
                const seen = new Set();
                return slotTileIds.map(id => {
                    if (id === null || id === undefined) return null;
                    const numId = Number(id);
                    if (!byId.has(numId) || seen.has(numId)) return null;
                    seen.add(numId);
                    return byId.get(numId);
                });
            };

            if (actionType === 'open_101') {
                if (engine.turnPhase !== 'discard') {
                    this.sendError(clientId, 'Taş çekmeden el açamazsınız.');
                    return;
                }
                if (player.hasOpened) {
                    this.sendError(clientId, 'Eliniz zaten açık; yeni per/taş için İŞLE kullanın.');
                    return;
                }
                const requestedType = payload.openType === 'pairs' ? 'pairs' : 'runs';
                const arrangedSlots = resolveArrangedSlots(payload.slotTileIds);
                const evalRes = arrangedSlots
                    ? engine.evaluateArrangedSlots(arrangedSlots)
                    : engine.evaluate101Hand(player.tiles);

                if (requestedType === 'runs' && !evalRes.canOpenRuns) {
                    this.sendError(clientId, `Seri açmak için ıstakada dizili en az ${evalRes.minRunScore} puan gerekir (Dizili: ${evalRes.totalScore}).`);
                    return;
                }
                if (requestedType === 'pairs' && !evalRes.canOpenPairs) {
                    this.sendError(clientId, `Çift açmak için ıstakada dizili en az ${evalRes.minPairs} çift gerekir (Dizili: ${evalRes.pairCount}).`);
                    return;
                }

                const resOpen = arrangedSlots
                    ? engine.open101HandFromSlots(seat, arrangedSlots, requestedType)
                    : engine.open101Hand(seat, requestedType);
                if (!resOpen.success) {
                    const errText = resOpen.reason === 'must_use_drawn_discard'
                        ? 'Yerden aldığınız taşı açtığınız perlerde/çiftlerde kullanmak zorundasınız!'
                        : 'El açıldıktan sonra atılacak en az 1 taş kalmalıdır.';
                    this.sendError(clientId, errText);
                    return;
                }
                if (resOpen.allPairsCancelled) {
                    this.clearTurnTimer(room);
                    room.lastMessage = '4 oyuncu da çift açtı! El ceza puanı yazılmadan iptal edildi.';
                    this.broadcastRoom(room, 'win');
                    return;
                }
                const label = requestedType === 'runs' ? `${resOpen.score} puan` : `${resOpen.pairs} çift`;
                const katSuffix = room.settings.katlamali
                    ? (requestedType === 'runs' ? ` · Yeni eşik: ${resOpen.nextMinRunScore}` : ` · Yeni çift eşiği: ${resOpen.nextMinPairs}`)
                    : '';
                room.lastMessage = `${player.name} elini masaya açtı! (${label}${katSuffix})`;
                engine.turnHasUndoableActions = true;
                this.broadcastRoom(room, 'move');
                return;
            }

            if (actionType === 'undo_turn') {
                if (!engine.canUndoTurn(seat)) {
                    this.sendError(clientId, 'Bu turda geri alınacak hamle bulunmuyor.');
                    return;
                }
                const resUndo = engine.undoCurrentTurnPlays(seat);
                if (resUndo.success) {
                    room.lastMessage = `${player.name} bu turdaki taşları ıstakasına geri aldı.`;
                    this.broadcastRoom(room, 'move');
                }
                return;
            }

            if (actionType === 'isle') {
                if (engine.turnPhase !== 'discard') {
                    this.sendError(clientId, 'Taş çekmeden işleme yapamazsınız.');
                    return;
                }
                if (!player.hasOpened) {
                    this.sendError(clientId, 'Taş işlemek için önce Seri Aç veya Çift Aç ile elinizi açmalısınız.');
                    return;
                }
                const arrangedSlots = resolveArrangedSlots(payload.slotTileIds);
                const addedRes = arrangedSlots
                    ? engine.openAdditional101MeldsFromSlots(seat, arrangedSlots)
                    : engine.openAdditional101Melds(seat);
                const laidOffCount = engine.autoLayOffAllPossible(seat);
                if (addedRes.success || laidOffCount > 0) {
                    engine.turnHasUndoableActions = true;
                    room.lastMessage = `${player.name} masaya ${addedRes.count || 0} yeni per açtı, ${laidOffCount} taş işledi.`;
                    this.broadcastRoom(room, 'move');
                } else {
                    this.sendError(clientId, 'Masaya eklenecek yeni per veya işlenecek taş bulunamadı.');
                }
                return;
            }

            if (actionType === 'lay_off') {
                if (engine.turnPhase !== 'discard' || !player.hasOpened) {
                    this.sendError(clientId, 'Önce sıranızda taş çekip el açmalısınız.');
                    return;
                }
                const resLay = engine.layOffTileToTableMeld(
                    seat,
                    Number(payload.tileId),
                    Number(payload.entryIndex),
                    Number(payload.meldIndex)
                );
                if (!resLay.success) {
                    let errMsg = 'Bu taş seçilen açık pere uymuyor.';
                    if (resLay.reason === 'last_tile') {
                        errMsg = 'Son kalan 1 taşınızı masaya işleyemezsiniz; atarak bitirmelisiniz!';
                    } else if (resLay.reason === 'pair_max_2_per_meld') {
                        errMsg = 'Çift açan oyuncu aynı pere bir turda en fazla 2 taş işleyebilir!';
                    } else if (resLay.reason === 'pair_only_others_meld') {
                        errMsg = 'Çift açan oyuncu yalnızca diğer oyuncuların açtığı perlere taş işleyebilir.';
                    }
                    this.sendError(clientId, errMsg);
                    return;
                }
                engine.turnHasUndoableActions = true;
                if (resLay.swappedOkey) {
                    const targetSeat = resLay.okeyTakePenaltyTarget;
                    if (targetSeat !== null && targetSeat !== undefined && engine.players[targetSeat]) {
                        const targetName = engine.players[targetSeat].name;
                        room.lastMessage = `${player.name}, ${targetName}'in elinden OKEY aldı! (${targetName} +101 ceza)`;
                    } else {
                        room.lastMessage = `${player.name} yerdeki perden OKEY aldı!`;
                    }
                } else {
                    room.lastMessage = `${player.name} açık pere taş işledi.`;
                }
                this.broadcastRoom(room, 'move');
                return;
            }

            if (actionType === 'discard') {
                if (engine.turnPhase !== 'discard') {
                    this.sendError(clientId, 'Taş atmak için önce taş çekmelisiniz.');
                    return;
                }
                if (player.mustOpenThisTurn && !player.hasOpened) {
                    this.sendError(clientId, 'Yerden taş aldınız! Bu tur el açmalı veya "Taşı Bırak" ile taşı geri bırakmalısınız.');
                    return;
                }

                const tileId = Number(payload.tileId);

                if (player.hasOpened && player.tiles.length === 1) {
                    const winRes = engine.finishRoundWithWinner(seat, tileId, 'normal');
                    if (!winRes) return;
                    this.clearTurnTimer(room);
                    if (winRes.winType === 'elden_okey') {
                        room.lastMessage = `${player.name} ELDEN OKEY atarak 101 elini bitirdi!`;
                    } else if (winRes.winType === 'elden') {
                        room.lastMessage = `${player.name} ELDEN 101 elini bitirdi!`;
                    } else if (winRes.winType === 'pairs_okey') {
                        room.lastMessage = `${player.name} ÇİFT + OKEY atarak 101 elini bitirdi!`;
                    } else if (winRes.winType === 'pairs') {
                        room.lastMessage = `${player.name} ÇİFT ile 101 elini bitirdi!`;
                    } else if (winRes.discardedOkey) {
                        room.lastMessage = `${player.name} OKEY atarak 101 elini bitirdi!`;
                    } else {
                        room.lastMessage = `${player.name} 101 elini bitirdi!`;
                    }
                    this.broadcastRoom(room, 'win');
                    return;
                }

                const discarded = engine.discardTile(seat, tileId);
                if (!discarded) {
                    this.sendError(clientId, 'Taş atılamadı.');
                    return;
                }

                if (engine.deck.length === 0) {
                    engine.finishRoundByDeckExhaustion();
                    this.clearTurnTimer(room);
                    room.lastMessage = `Destede taş kalmadı! ${player.name} son taşı attı, el sona erdi.`;
                    this.broadcastRoom(room, 'win');
                    return;
                }

                const nextName = engine.players[engine.turn].name;
                if (discarded._penaltyReason === 'okey_discard_penalty') {
                    room.lastMessage = `${player.name} OKEY attı! (+101 ceza) · Sıra: ${nextName}`;
                } else if (discarded._penaltyReason === 'islek_tile_penalty') {
                    room.lastMessage = `${player.name} işlek taş attı! (+101 ceza) · Sıra: ${nextName}`;
                } else {
                    room.lastMessage = `${player.name} taş attı. Sıra: ${nextName}`;
                }
                this.scheduleTurnTimer(room);
                this.broadcastRoom(room, 'discard');
                this.runBotTurnsIfNeeded(room, room.roundToken);
            }
        }

        sleep(ms) {
            return new Promise(resolve => setTimeout(resolve, ms));
        }

        checkDeckExhaustedForHuman(room) {
            const engine = room.engine;
            if (engine.gameOver) return false;
            const cur = engine.players[engine.turn];
            const canUseLeft = cur && (cur.hasOpened
                ? engine.canDrawFromDiscard(engine.turn).allowed
                : engine.canOpenWithLeftDiscard(engine.turn).allowed);
            if (cur && cur.isHuman && engine.turnPhase === 'draw' && engine.deck.length === 0 && !canUseLeft) {
                engine.finishRoundByDeckExhaustion();
                this.clearTurnTimer(room);
                room.lastMessage = 'Deste bitti! Kalan taşlar ceza puanlarına eklendi.';
                this.broadcastRoom(room, 'win');
                return true;
            }
            return false;
        }

        async runBotTurnsIfNeeded(room, expectedToken) {
            if (room.aiRunning || room.phase !== 'playing') return;
            const engine = room.engine;
            if (engine.gameOver) return;

            room.aiRunning = true;
            try {
                while (room.phase === 'playing' && !engine.gameOver && expectedToken === room.roundToken) {
                    const seat = engine.turn;
                    const bot = engine.players[seat];
                    if (!bot || bot.isHuman) break;

                    await this.sleep(600);
                    if (room.phase !== 'playing' || engine.gameOver || expectedToken !== room.roundToken) return;

                    if (engine.turnPhase === 'draw') {
                        const drawChoice = engine.decideAiDraw(seat);
                        if (drawChoice === 'discard') {
                            const botDrawn = engine.drawFromDiscard(seat);
                            const penSuffix = (botDrawn && botDrawn._leftTakePenalty)
                                ? ` (${engine.players[botDrawn._leftTakePenalty.targetSeat].name} +${botDrawn._leftTakePenalty.amount} ceza)`
                                : '';
                            room.lastMessage = `${bot.name} yerden taş çekti.${penSuffix}`;
                        } else {
                            if (engine.deck.length === 0) {
                                engine.finishRoundByDeckExhaustion();
                                this.clearTurnTimer(room);
                                room.lastMessage = 'Deste bitti! Kalan taşlar ceza puanlarına eklendi.';
                                this.broadcastRoom(room, 'win');
                                return;
                            }
                            engine.drawFromDeck(seat);
                            room.lastMessage = `${bot.name} ortadan taş çekti.`;
                        }
                        this.broadcastRoom(room, 'draw');
                        await this.sleep(500);
                        if (room.phase !== 'playing' || engine.gameOver || expectedToken !== room.roundToken) return;
                    }

                    if (!bot.hasOpened) {
                        const chosenOpenType = typeof engine.decideAiOpen === 'function'
                            ? engine.decideAiOpen(seat)
                            : null;
                        if (chosenOpenType) {
                            const res = engine.open101Hand(seat, chosenOpenType);
                            if (res.success) {
                                if (res.allPairsCancelled) {
                                    this.clearTurnTimer(room);
                                    room.lastMessage = '4 oyuncu da çift açtı! El ceza puanı yazılmadan iptal edildi.';
                                    this.broadcastRoom(room, 'win');
                                    return;
                                }
                                const label = chosenOpenType === 'runs' ? `${res.score} puan` : `${res.pairs} çift`;
                                room.lastMessage = `${bot.name} elini masaya açtı! (${label})`;
                                this.broadcastRoom(room, 'move');
                                await this.sleep(600);
                                if (room.phase !== 'playing' || engine.gameOver || expectedToken !== room.roundToken) return;
                            }
                        }

                        // Güvenlik ağı: yandan taş çekip kurallara göre açamadıysa taşı geri bırakıp desteden çek (asla kilitlenme!)
                        if (bot.mustOpenThisTurn && !bot.hasOpened) {
                            if (engine.canReturnDrawnDiscard(seat)) {
                                engine.returnDrawnDiscard(seat);
                                if (engine.deck.length === 0) {
                                    engine.finishRoundByDeckExhaustion();
                                    this.clearTurnTimer(room);
                                    room.lastMessage = 'Deste bitti! Kalan taşlar ceza puanlarına eklendi.';
                                    this.broadcastRoom(room, 'win');
                                    return;
                                }
                                engine.drawFromDeck(seat);
                                room.lastMessage = `${bot.name} ortadan taş çekti.`;
                                this.broadcastRoom(room, 'draw');
                                await this.sleep(450);
                                if (room.phase !== 'playing' || engine.gameOver || expectedToken !== room.roundToken) return;
                            } else {
                                bot.mustOpenThisTurn = false;
                            }
                        }
                    }

                    if (bot.hasOpened) {
                        const diff = engine.getBotDifficulty();
                        let totalMeldsAdded = 0;
                        let totalTilesLaid = 0;
                        // Okey çalma -> yeni per açma -> taş işleme zincirini sonuna kadar uygula
                        for (let iter = 0; iter < 8; iter++) {
                            const laid = (diff === 'easy' && iter === 0 && Math.random() < 0.35)
                                ? 0
                                : engine.autoLayOffAllPossible(seat, true);
                            const extra = engine.openAdditional101Melds(seat);
                            const addedCount = extra && extra.success ? (extra.count || 0) : 0;
                            totalMeldsAdded += addedCount;
                            totalTilesLaid += laid;
                            if (laid === 0 && addedCount === 0) break;
                            if (bot.tiles.length <= 1) break;
                        }
                        if (totalMeldsAdded > 0 || totalTilesLaid > 0) {
                            room.lastMessage = totalMeldsAdded > 0 && totalTilesLaid > 0
                                ? `${bot.name} masaya ${totalMeldsAdded} yeni per açtı, ${totalTilesLaid} taş işledi.`
                                : (totalMeldsAdded > 0
                                    ? `${bot.name} masaya ${totalMeldsAdded} yeni per açtı.`
                                    : `${bot.name} masaya ${totalTilesLaid} taş işledi.`);
                            this.broadcastRoom(room, 'move');
                            await this.sleep(450);
                            if (room.phase !== 'playing' || engine.gameOver || expectedToken !== room.roundToken) return;
                        }
                    }

                    if (bot.hasOpened && bot.tiles.length === 1) {
                        const lastTile = bot.tiles[0];
                        const winRes = engine.finishRoundWithWinner(seat, lastTile.id, 'normal');
                        this.clearTurnTimer(room);
                        if (winRes && winRes.winType === 'elden_okey') {
                            room.lastMessage = `${bot.name} ELDEN OKEY atarak 101 elini bitirdi!`;
                        } else if (winRes && winRes.winType === 'elden') {
                            room.lastMessage = `${bot.name} ELDEN 101 elini bitirdi!`;
                        } else if (winRes && winRes.winType === 'pairs_okey') {
                            room.lastMessage = `${bot.name} ÇİFT + OKEY atarak 101 elini bitirdi!`;
                        } else if (winRes && winRes.winType === 'pairs') {
                            room.lastMessage = `${bot.name} ÇİFT ile 101 elini bitirdi!`;
                        } else if (winRes && winRes.discardedOkey) {
                            room.lastMessage = `${bot.name} OKEY atarak 101 elini bitirdi!`;
                        } else {
                            room.lastMessage = `${bot.name} 101 elini bitirdi!`;
                        }
                        this.broadcastRoom(room, 'win');
                        return;
                    }

                    const discardTileId = engine.decideAiDiscard(seat);
                    const discarded = engine.discardTile(seat, discardTileId);
                    if (!discarded) {
                        // Son çare güvenlik ağı: eğer bir sebeple taş atılamadıysa turu kilitleme
                        bot.mustOpenThisTurn = false;
                        if (bot.tiles.length > 0) {
                            engine.discardTile(seat, bot.tiles[0].id);
                        }
                    }

                    if (engine.deck.length === 0) {
                        engine.finishRoundByDeckExhaustion();
                        this.clearTurnTimer(room);
                        room.lastMessage = `Destede taş kalmadı! ${bot.name} son taşı attı, el sona erdi.`;
                        this.broadcastRoom(room, 'win');
                        return;
                    }

                    const nextName = engine.players[engine.turn].name;
                    if (discarded && discarded._penaltyReason === 'okey_discard_penalty') {
                        room.lastMessage = `${bot.name} OKEY attı! (+101 ceza) · Sıra: ${nextName}`;
                    } else if (discarded && discarded._penaltyReason === 'islek_tile_penalty') {
                        room.lastMessage = `${bot.name} işlek taş attı! (+101 ceza) · Sıra: ${nextName}`;
                    } else {
                        room.lastMessage = `${bot.name} taş attı. Sıra: ${nextName}`;
                    }
                    this.scheduleTurnTimer(room);
                    this.broadcastRoom(room, 'discard');
                    await this.sleep(400);
                }
            } finally {
                room.aiRunning = false;
            }

            if (room.phase === 'playing' && !engine.gameOver && expectedToken === room.roundToken) {
                this.checkDeckExhaustedForHuman(room);
            }
        }
    }

    return { Okey101RoomAuthority, BOT_REMOVAL_ORDER, BOT_ADD_ORDER };
});
