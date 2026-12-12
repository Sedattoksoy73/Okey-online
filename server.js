'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const game = require('./game');
const bot = require('./bot');

const PORT = Number(process.env.PORT) || 3000;
const TURN_SECONDS = 30;
const ROOM_DELETE_DELAY_MS = 10 * 60 * 1000; // 10 dakika

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size });
});

/**
 * Aktif odalar: code -> roomObj
 */
const rooms = new Map();

function generateRoomCode() {
  for (let attempt = 0; attempt < 100; attempt++) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
  return String(Math.floor(1000 + Math.random() * 9000));
}

function normalizeName(name) {
  return String(name || '').trim().slice(0, 18);
}

function getConnectedHumanCount(room) {
  return room.seats.filter((s) => s && !s.isBot && s.connected).length;
}

function clearRoomTimers(room) {
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }
}

function scheduleRoomCleanupIfEmpty(room) {
  if (getConnectedHumanCount(room) > 0) {
    if (room.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
    }
    return;
  }
  if (room.cleanupTimer) return;
  room.cleanupTimer = setTimeout(() => {
    clearRoomTimers(room);
    rooms.delete(room.code);
  }, ROOM_DELETE_DELAY_MS);
}

function cancelRoomCleanup(room) {
  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }
}

function buildLobbyPayload(room) {
  return {
    code: room.code,
    mode: room.mode,
    timerEnabled: room.timerEnabled,
    botDifficulty: room.botDifficulty,
    hostSeat: room.hostSeat,
    started: room.started,
    seats: room.seats.map((s, idx) =>
      s
        ? {
            seat: idx,
            name: s.name,
            isBot: s.isBot,
            connected: s.connected,
            isTempBot: !!s.isTempBot,
          }
        : null
    ),
  };
}

/**
 * GÜVENLİK: Her oyuncuya YALNIZCA kendi taşlarını gönderir.
 * Diğer oyuncuların taşları asla gönderilmez; sadece taş sayısı gönderilir.
 */
function buildPlayerGamePayload(room, viewerSeat, lastAction = null) {
  const g = room.game;
  return {
    code: room.code,
    mode: room.mode,
    roundNumber: room.roundNumber,
    timerEnabled: room.timerEnabled,
    turnDeadline: room.turnDeadline,
    mySeat: viewerSeat,
    myHand: g.hands[viewerSeat],
    indicator: g.indicator,
    okeyInfo: g.okeyInfo,
    deckCount: g.deck.length,
    currentTurn: g.currentTurn,
    turnPhase: g.turnPhase,
    status: g.status,
    scores: g.scores,
    teamScores: g.teamScores,
    winnerInfo: g.winnerInfo,
    lastAction,
    players: room.seats.map((s, idx) => ({
      seat: idx,
      name: s.name,
      isBot: s.isBot,
      connected: s.connected,
      isTempBot: !!s.isTempBot,
      tileCount: g.hands[idx].length,
      lastDiscard: g.discards[idx].length > 0 ? g.discards[idx][g.discards[idx].length - 1] : null,
      discardCount: g.discards[idx].length,
      score: g.scores[idx],
    })),
  };
}

function emitLobbyState(room) {
  const payload = buildLobbyPayload(room);
  for (const s of room.seats) {
    if (s && !s.isBot && s.connected && s.socketId) {
      io.to(s.socketId).emit('lobbyState', { ...payload, mySeat: s.seat });
    }
  }
}

function emitGameState(room, lastAction = null) {
  if (!room.game) return;
  for (const s of room.seats) {
    if (s && !s.isBot && s.connected && s.socketId) {
      io.to(s.socketId).emit('gameState', buildPlayerGamePayload(room, s.seat, lastAction));
    }
  }
}

function startTurnManagement(room) {
  clearRoomTimers(room);
  if (!room.game || room.game.status !== 'playing') {
    room.turnDeadline = null;
    return;
  }

  const currentSeatIndex = room.game.currentTurn;
  const seatObj = room.seats[currentSeatIndex];
  const actsAsBot = seatObj.isBot || seatObj.isTempBot;

  if (actsAsBot) {
    room.turnDeadline = null;
    const delay = 1100 + Math.floor(Math.random() * 800); // 1.1 - 1.9 sn
    room.botTimer = setTimeout(() => {
      executeBotStep(room, currentSeatIndex);
    }, delay);
  } else if (room.timerEnabled) {
    room.turnDeadline = Date.now() + TURN_SECONDS * 1000;
    room.turnTimer = setTimeout(() => {
      handleTurnTimeout(room, currentSeatIndex);
    }, TURN_SECONDS * 1000);
  } else {
    room.turnDeadline = null;
  }
}

function executeBotStep(room, seatIndex) {
  if (!room.game || room.game.status !== 'playing') return;
  if (room.game.currentTurn !== seatIndex) return;

  const g = room.game;
  const seatObj = room.seats[seatIndex];
  if (!seatObj.isBot && !seatObj.isTempBot) return;

  if (g.turnPhase === 'draw') {
    const leftSeat = game.getLeftSeat(seatIndex);
    const leftDiscards = g.discards[leftSeat];
    const leftTile = leftDiscards.length > 0 ? leftDiscards[leftDiscards.length - 1] : null;
    const choice = bot.decideDraw(g.hands[seatIndex], leftTile, g.okeyInfo, room.botDifficulty);

    let res;
    if (choice === 'discard' && leftTile) {
      res = game.drawFromDiscard(g, seatIndex);
    } else {
      res = game.drawFromDeck(g, seatIndex);
    }

    if (res.drawEmpty) {
      clearRoomTimers(room);
      emitGameState(room, { type: 'drawEmpty', seat: seatIndex });
      return;
    }

    emitGameState(room, {
      type: 'draw',
      seat: seatIndex,
      source: res.source,
      fromSeat: res.fromSeat ?? null,
    });

    // Kısa bekleme sonrası taş at
    const discardDelay = 900 + Math.floor(Math.random() * 700);
    room.botTimer = setTimeout(() => {
      executeBotStep(room, seatIndex);
    }, discardDelay);
    return;
  }

  if (g.turnPhase === 'discard') {
    const decision = bot.decideDiscard(g.hands[seatIndex], g.okeyInfo, room.botDifficulty);
    if (decision.action === 'finish') {
      const fin = game.finishRound(g, seatIndex, decision.tileId);
      if (fin.ok) {
        clearRoomTimers(room);
        emitGameState(room, { type: 'finish', seat: seatIndex, tile: fin.winnerInfo.discardedTile });
        return;
      }
    }

    const disc = game.discardTile(g, seatIndex, decision.tileId);
    if (disc.ok) {
      emitGameState(room, { type: 'discard', seat: seatIndex, tile: disc.tile });
      startTurnManagement(room);
    }
  }
}

function handleTurnTimeout(room, seatIndex) {
  if (!room.game || room.game.status !== 'playing') return;
  if (room.game.currentTurn !== seatIndex) return;

  const g = room.game;
  if (g.turnPhase === 'draw') {
    const drawRes = game.drawFromDeck(g, seatIndex);
    if (drawRes.drawEmpty) {
      clearRoomTimers(room);
      emitGameState(room, { type: 'drawEmpty', seat: seatIndex });
      return;
    }
  }

  if (g.turnPhase === 'discard') {
    // Süre dolunca en az işe yarayan veya son taşı otomatik at
    const decision = bot.decideDiscard(g.hands[seatIndex], g.okeyInfo, 1);
    const tileId = decision.action === 'discard' ? decision.tileId : g.hands[seatIndex][g.hands[seatIndex].length - 1].id;
    const disc = game.discardTile(g, seatIndex, tileId);
    if (disc.ok) {
      emitGameState(room, { type: 'timeoutDiscard', seat: seatIndex, tile: disc.tile });
      startTurnManagement(room);
    }
  }
}

function startNewRound(room, isFirstRound = false) {
  const prevScores = room.game ? room.game.scores : [0, 0, 0, 0];
  const prevTeamScores = room.game ? room.game.teamScores : [0, 0];
  const startingSeat = isFirstRound
    ? 0
    : (room.game.startingSeat + 1) % 4;

  room.roundNumber = isFirstRound ? 1 : room.roundNumber + 1;
  room.started = true;
  room.game = game.createRoundState({
    startingSeat,
    mode: room.mode,
    scores: prevScores,
    teamScores: prevTeamScores,
  });

  startTurnManagement(room);
  emitGameState(room, { type: 'roundStart', seat: startingSeat });
}

io.on('connection', (socket) => {
  socket.data.roomCode = null;
  socket.data.seat = null;

  socket.on('createRoom', ({ name, mode, timerEnabled, botDifficulty } = {}, cb) => {
    const playerName = normalizeName(name);
    if (!playerName) {
      return cb?.({ ok: false, error: 'Lütfen geçerli bir isim girin.' });
    }

    const validMode = mode === 'esli' ? 'esli' : 'tekli';
    const code = generateRoomCode();

    const room = {
      code,
      mode: validMode,
      timerEnabled: timerEnabled !== false,
      botDifficulty: Number(botDifficulty) || 1,
      hostSeat: 0,
      started: false,
      roundNumber: 0,
      seats: [
        { seat: 0, name: playerName, isBot: false, connected: true, isTempBot: false, socketId: socket.id },
        null,
        null,
        null,
      ],
      game: null,
      botTimer: null,
      turnTimer: null,
      cleanupTimer: null,
      turnDeadline: null,
    };

    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.data.seat = 0;

    emitLobbyState(room);
    cb?.({ ok: true, code, seat: 0 });
  });

  socket.on('joinRoom', ({ name, code } = {}, cb) => {
    const playerName = normalizeName(name);
    const roomCode = String(code || '').trim();
    if (!playerName) {
      return cb?.({ ok: false, error: 'Lütfen adınızı girin.' });
    }
    if (!/^\d{4}$/.test(roomCode)) {
      return cb?.({ ok: false, error: 'Oda kodu 4 haneli olmalıdır.' });
    }

    const room = rooms.get(roomCode);
    if (!room) {
      return cb?.({ ok: false, error: 'Bu kodla bir oda bulunamadı.' });
    }

    cancelRoomCleanup(room);

    // 1) Aynı isimle kopmuş bir oyuncu geri mi dönüyor?
    const existingSeat = room.seats.find(
      (s) => s && !s.isBot && s.name.toLowerCase() === playerName.toLowerCase()
    );

    if (existingSeat) {
      if (existingSeat.connected && existingSeat.socketId !== socket.id) {
        return cb?.({ ok: false, error: 'Bu isimle bağlı başka bir oyuncu zaten var.' });
      }
      existingSeat.connected = true;
      existingSeat.isTempBot = false;
      existingSeat.socketId = socket.id;
      socket.data.roomCode = room.code;
      socket.data.seat = existingSeat.seat;

      if (room.started && room.game) {
        emitGameState(room, { type: 'reconnected', seat: existingSeat.seat });
        // Eğer sıra bu oyuncudaysa bot zamanlayıcısını gerçek oyuncu zamanlayıcısına çevir
        if (room.game.currentTurn === existingSeat.seat) {
          startTurnManagement(room);
        }
      } else {
        emitLobbyState(room);
      }
      return cb?.({ ok: true, code: room.code, seat: existingSeat.seat, reconnected: true });
    }

    // 2) Oyun başlamışsa yeni oyuncu giremez
    if (room.started) {
      return cb?.({ ok: false, error: 'Oyun zaten başlamış. Geri dönmek için önceki adınızı girin.' });
    }

    // 3) En fazla 2 gerçek oyuncu
    const humanCount = room.seats.filter((s) => s && !s.isBot).length;
    if (humanCount >= 2) {
      return cb?.({ ok: false, error: 'Oda dolu (2 gerçek oyuncu mevcut).' });
    }

    // Eşli modda 2. gerçek oyuncu karşıya (koltuk 2), Tekli modda koltuk 1'e oturur
    const targetSeat = room.mode === 'esli' ? (room.seats[2] ? 1 : 2) : (room.seats[1] ? 2 : 1);
    room.seats[targetSeat] = {
      seat: targetSeat,
      name: playerName,
      isBot: false,
      connected: true,
      isTempBot: false,
      socketId: socket.id,
    };

    socket.data.roomCode = room.code;
    socket.data.seat = targetSeat;

    emitLobbyState(room);
    cb?.({ ok: true, code: room.code, seat: targetSeat });
  });

  socket.on('updateRoomSettings', ({ mode, timerEnabled } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.started || socket.data.seat !== room.hostSeat) return;

    if (mode === 'esli' || mode === 'tekli') {
      room.mode = mode;
      // Eğer 2. gerçek oyuncu varsa eşli modda karşıya (koltuk 2) al
      const guest = room.seats.find((s, i) => s && !s.isBot && i !== room.hostSeat);
      if (guest) {
        const desiredSeat = mode === 'esli' ? 2 : 1;
        if (guest.seat !== desiredSeat && !room.seats[desiredSeat]) {
          room.seats[guest.seat] = null;
          guest.seat = desiredSeat;
          room.seats[desiredSeat] = guest;
          const guestSock = io.sockets.sockets.get(guest.socketId);
          if (guestSock) guestSock.data.seat = desiredSeat;
        }
      }
    }
    if (typeof timerEnabled === 'boolean') {
      room.timerEnabled = timerEnabled;
    }

    emitLobbyState(room);
  });

  socket.on('startGame', (_payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: 'Oda bulunamadı.' });
    if (socket.data.seat !== room.hostSeat) {
      return cb?.({ ok: false, error: 'Sadece oda kurucusu oyunu başlatabilir.' });
    }
    if (room.started) return cb?.({ ok: false, error: 'Oyun zaten başladı.' });

    // Boş koltukları botlarla doldur
    let botNum = 1;
    for (let i = 0; i < 4; i++) {
      if (!room.seats[i]) {
        room.seats[i] = {
          seat: i,
          name: `Bot ${botNum++}`,
          isBot: true,
          connected: true,
          isTempBot: false,
          socketId: null,
        };
      }
    }

    startNewRound(room, true);
    cb?.({ ok: true });
  });

  socket.on('drawDeck', (_payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.game) return cb?.({ ok: false, error: 'Aktif oyun yok.' });
    const seat = socket.data.seat;
    const res = game.drawFromDeck(room.game, seat);
    if (!res.ok) return cb?.({ ok: false, error: res.reason });

    if (res.drawEmpty) {
      clearRoomTimers(room);
      emitGameState(room, { type: 'drawEmpty', seat });
      return cb?.({ ok: true });
    }

    emitGameState(room, { type: 'draw', seat, source: 'deck' });
    cb?.({ ok: true, tile: res.tile });
  });

  socket.on('drawDiscard', (_payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.game) return cb?.({ ok: false, error: 'Aktif oyun yok.' });
    const seat = socket.data.seat;
    const res = game.drawFromDiscard(room.game, seat);
    if (!res.ok) return cb?.({ ok: false, error: res.reason });

    emitGameState(room, { type: 'draw', seat, source: 'discard', fromSeat: res.fromSeat });
    cb?.({ ok: true, tile: res.tile });
  });

  socket.on('discardTile', ({ tileId } = {}, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.game) return cb?.({ ok: false, error: 'Aktif oyun yok.' });
    const seat = socket.data.seat;
    const res = game.discardTile(room.game, seat, tileId);
    if (!res.ok) return cb?.({ ok: false, error: res.reason });

    emitGameState(room, { type: 'discard', seat, tile: res.tile });
    startTurnManagement(room);
    cb?.({ ok: true });
  });

  socket.on('finishRound', ({ tileId } = {}, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.game) return cb?.({ ok: false, error: 'Aktif oyun yok.' });
    const seat = socket.data.seat;
    const res = game.finishRound(room.game, seat, tileId);
    if (!res.ok) return cb?.({ ok: false, error: res.reason });

    clearRoomTimers(room);
    emitGameState(room, { type: 'finish', seat, tile: res.winnerInfo.discardedTile });
    cb?.({ ok: true, winnerInfo: res.winnerInfo });
  });

  socket.on('nextRound', (_payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.game) return cb?.({ ok: false, error: 'Oda bulunamadı.' });
    if (socket.data.seat !== room.hostSeat) {
      return cb?.({ ok: false, error: 'Yeni eli sadece oda kurucusu başlatabilir.' });
    }
    if (room.game.status === 'playing') {
      return cb?.({ ok: false, error: 'Mevcut el henüz bitmedi.' });
    }

    startNewRound(room, false);
    cb?.({ ok: true });
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    const seatIdx = socket.data.seat;
    if (!code || seatIdx === null || seatIdx === undefined) return;

    const room = rooms.get(code);
    if (!room) return;

    const seatObj = room.seats[seatIdx];
    if (!seatObj || seatObj.isBot) return;

    seatObj.connected = false;
    seatObj.socketId = null;

    if (room.started && room.game) {
      // Geçici bot devralsın
      seatObj.isTempBot = true;
      emitGameState(room, { type: 'disconnected', seat: seatIdx });
      if (room.game.status === 'playing' && room.game.currentTurn === seatIdx) {
        startTurnManagement(room);
      }
    } else {
      // Lobideyken çıkarsa koltuğu boşalt (host çıktıysa kalan gerçek oyuncuya devret)
      room.seats[seatIdx] = null;
      if (seatIdx === room.hostSeat) {
        const nextHuman = room.seats.find((s) => s && !s.isBot && s.connected);
        if (nextHuman) room.hostSeat = nextHuman.seat;
      }
      emitLobbyState(room);
    }

    scheduleRoomCleanupIfEmpty(room);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Okey sunucusu http://localhost:${PORT} adresinde çalışıyor.`);
  });
}

module.exports = { app, server, io, rooms };
