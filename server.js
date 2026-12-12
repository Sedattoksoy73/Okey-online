const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Okey101RoomAuthority } = require('./room-authority.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    },
    transports: ['websocket', 'polling']
});

const authority = new Okey101RoomAuthority({
    deliver: (clientId, data) => {
        if (!clientId) return;
        io.to(clientId).emit('okey_msg', data);
    }
});

app.get('/', (req, res) => {
    res.json({
        ok: true,
        service: 'okey-101-online-server',
        version: '2.0.0',
        activeRooms: authority.rooms.size
    });
});

app.get('/health', (req, res) => {
    res.status(200).send('OK');
});

io.on('connection', (socket) => {
    const forward = (type, data = {}) => {
        authority.handleIncomingMessage({
            ...data,
            type,
            clientId: socket.id
        });
    };

    socket.on('okey_msg', (msg) => {
        if (!msg || !msg.type) return;
        authority.handleIncomingMessage({
            ...msg,
            clientId: socket.id
        });
    });

    socket.on('createRoom', (data) => forward('create_room', data));
    socket.on('create_room', (data) => forward('create_room', data));
    socket.on('joinRoom', (data) => forward('join_room', data));
    socket.on('join_room', (data) => forward('join_room', data));
    socket.on('join', (data) => forward('join_room', data));
    socket.on('updateSettings', (data) => forward('update_settings', data));
    socket.on('update_settings', (data) => forward('update_settings', data));
    socket.on('changeSeat', (data) => forward('change_seat', data));
    socket.on('change_seat', (data) => forward('change_seat', data));
    socket.on('startGame', (data) => forward('start', data));
    socket.on('start', (data) => forward('start', data));
    socket.on('nextRound', (data) => forward('next_round', data));
    socket.on('next_round', (data) => forward('next_round', data));
    socket.on('backToLobby', (data) => forward('back_to_lobby', data));
    socket.on('back_to_lobby', (data) => forward('back_to_lobby', data));
    socket.on('leaveRoom', (data) => forward('leave', data));
    socket.on('leave', (data) => forward('leave', data));
    socket.on('gameAction', (data) => forward('action', data));
    socket.on('action', (data) => forward('action', data));

    socket.on('disconnect', () => {
        authority.handleIncomingMessage({
            type: 'client_disconnected',
            clientId: socket.id
        });
    });
});

const PORT = Number(process.env.PORT) || 3000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Okey 101 Online server listening on port ${PORT}`);
});
