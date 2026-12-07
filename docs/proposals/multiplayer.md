# Multiplayer: a second player in the same world

Status: step 1 done (the world server and a client worker, in single player).

## Goal

A second person joins a running world from another computer, by its address (`192.168.1.20:8800`): both see the same
blocks, animals, water and falling blocks, each other walking about, and each other's edits. A LAN or a few friends:
no accounts, no cheating protection, a handful of players.

## How Minecraft does it

- **A server owns the world.** A dedicated server (a program, no window), or the game itself opening its world to the
  LAN ("Open to LAN": the single player's own integrated server takes other players). Clients connect over TCP by
  address and port.
- **The server is the truth, the client predicts.** A client moves its player itself and tells the server where it is
  (the server checks it isn't impossible); block edits are applied at once on the client and confirmed or corrected by
  the server; everything else (animals, water, falling blocks) the client only shows.
- **Chunks are sent as blocks, not meshes.** A chunk's 16³ sections with a palette and packed indices, compressed,
  and their light; the client meshes them itself. Each player has its own view distance: the chunks around it.
- **Simulated around every player.** The chunks within each player's simulation distance are ticked (the union of
  them): animals, crops, water, everything.
- **Entities as updates:** spawn, position and rotation changes (small deltas), metadata, removal; the client
  interpolates between them.

## Where things are now

- **One authoritative world, already a server.** The world worker (now `worker/worldServer.js`) owns the blocks, the
  light, the water, the animals, the falling blocks and the save; the page (`world/worldClient.js`) talks to it only by
  messages (`worker/common.js`): `ChunkRequest`, `ChunkCancel`, `ChunkLoadCenter`, `BlockEdit`, `PlayerBox`,
  `WorldSave`, `StartPoint` from the page; `ChunkResponse`, `EntityUpdate`, `WorldChange`, `WorldSaved`, `StartPoint`
  back.
- **Clients:** the worker keeps a `Client` per connection (its acknowledged edits, its player's box); chunk updates go
  to all of them; the animals bump into every player's box.
- **Edits predicted** on the page (`ChunkEditor`: applied at once, sent, kept until acknowledged), the world worker's
  own changes shown in step with the entities (`WorldChange`).
- **Entities interpolated** on the page a few ticks behind, coping with late, irregular updates (`EntityView`).
- **But one load center:** `ChunkLoadCenter` sets the worker's one center, and the chunk loading (its scheduler's
  order and range), `isLoaded`, the animals' simulated columns, the random ticks and the water's range all use it.
- **Chunk responses carry their mesh** (the worker meshes, the page only uploads): a few hundred KB a chunk, fine
  between threads, far too much over a network.
- **Browser only:** the worker is a browser worker (IndexedDB for saving, browser workers for its generators, wasm
  loaded by `fetch`).

## Design

### 0. The world worker split: a world server and a client worker

The world worker does two jobs: the world (generating, lighting, the edits as the truth, water, animals, falling
blocks, random ticks, saving, the start point, the world changes and entity updates) and the page's chunks (meshing
them, its chunk requests, cancels, load center; edits, player state, entity updates passed through). Split:

- **The world server** (`worker/worldServer.js`): the world, one per world. Sends a chunk as its blocks (with its 1
  block border from the neighbours: `ChunkDataExt`) and its light (the border's too), no mesh.
- **A client worker** (`worker/clientWorker.js`): one per player, in its browser. To the page it's what the world
  worker is now (the same messages: `ChunkResponse` with its mesh); it meshes each chunk as it comes (on its own: the
  border is in it), passes the rest through both ways.
- **The connection between them:** a message port in single player (the server another browser worker: the chunk data
  moved, not copied), a WebSocket in multiplayer (the server in Node). The page doesn't know which.

So the split is done and tested in single player first, no network at all.

### 1. A connection the world client doesn't care about

`WorldClient` talks to a `Connection`: `post(message, transfer)`, `onmessage`. Two kinds: the browser worker's port (as
now, single player) and a WebSocket (to a server). The worker's side the same (`WorkerServer` endpoints over a port,
or a WebSocket per player).

### 2. Binary messages

Every message class already turns itself into a plain tree (`toMessage`: `{type, data}`, `MessageTransportData`) and
back (`from`): numbers, strings, booleans, null, arrays, plain objects (a `Vec3` by its fields, rebuilt: `toVec3`),
typed arrays. That's what the structured clone carries between threads, so one generic encoder at the transport does
it, no class changed: the tree as bytes (a tag per value; a typed array its kind and its bytes as they are,
little-endian; an object its keys and values). A WebSocket connection then acts as a port: `post` encodes the message
and sends the bytes, a message received is decoded to the same `{type, data}` the handlers read. The keys repeat in
every message (fine on a LAN; a field order per type later if it matters, measured). The connection handshake
(`WorkerConnectRequest`) hands over a `MessagePort`, which can't cross a network: over a WebSocket, connecting is the
handshake. Between threads messages stay as they are (structured clone, transfer).

### 3. Chunks compact on the wire

The server's chunk (0: blocks and light, no mesh; the client worker meshes it) is small between threads already; over
the network it's packed: the blocks as the save format's palette and runs (`save/chunkCodec.js`, a few KB), the light
run-length coded. Between threads it stays as it is (moved, not copied).

### Who does what

The server generates (its generator pool), simulates (water, animals, falling blocks, random ticks) and lights the
chunks: the world is there, light depends on the chunks round a chunk and the columns above it. The clients mesh and
draw (each its own chunks, spread over the players' machines) and predict their own player and edits. Generating on
the clients (the generators are deterministic: the server sending only the chunks that differ from the seed's) would
save bandwidth, but every client would need exactly the server's generator (a world quietly different otherwise: a hash
per chunk to catch it), the server still generates every chunk it simulates, and a compressed chunk is a few KB (a
thousand a few MB: nothing on a LAN). Later, maybe, over the internet.

### 4. The world worker in Node (the server)

The same `worldServer.js` run by Node: a small entry (`server/server.js`) listens for WebSockets on a port, makes a
`Client` per connection; `worker_threads` instead of browser workers for the generators; the save in files instead of
IndexedDB (a `WorldStore` with the same methods: `loadChunks`, `putChunks`, `loadAnimals`); the wasm read from disk. The
host starts it (`node server/server.js --world <id> --port 8800`) and plays too, connecting to `localhost`.

Alternative: the host's browser as the server, the other player connected peer to peer (WebRTC data channel). No
install, but a connection needs a signalling step (a tiny relay, or copying an offer and an answer by hand), and the
world stops when the host's tab sleeps. Not "by address"; maybe later.

### 5. More than one load center

Each `Client` has its own load center and range (`ChunkLoadCenter` per client): the scheduler serves each client's
requests by its own distance (round robin between clients), `isLoaded` is "within any client's range", and the
simulated area is the union: the animals' simulated columns (any player's simulation distance), the random ticks
around each player, the water and falling blocks within any range. The animals' spawning (herds appearing) near each
player, the cap per player.

### 6. Seeing each other

Each client's player state (position, facing, walking, head pitch) sent to the server (`PlayerBox` grown into
`PlayerState`, a few times a second), the server sends the others' to everyone as entities: a player look (a model of
boxes, `entities/playerModel.js`, drawn by the entity renderer like the animals, its own texture), interpolated like
them. Joining and leaving (a name, given when connecting), the start point for a new player (`StartPoint`), the saved
position per player (by name).

### 7. Smaller things

- **Saving:** the server saves (as the world worker does now); a player's own state (position, items) per name in the
  world record.
- **The host leaving:** with a dedicated server nothing happens; the server stopping, the clients told and back to the
  menu.
- **Trust:** none (a LAN): the server takes a player's position as sent (no checks), edits as sent.
- **Latency:** edits already predicted; the player's own physics local; entities interpolated. Nothing more needed for
  a LAN.

## Order of work

1. The split (0): the world server and a client worker, in single player (two browser workers, a port between them);
   the page unchanged. The connection (1): the client worker and the server over an interface, the port the only kind
   so far.
2. Binary messages (2): the generic encoder, tested round trip on every message type's `toMessage`; a WebSocket
   connection kind.
3. Chunks compact on the wire (3): the blocks and the light packed over a WebSocket.
4. The server in Node (4): one player connecting to it over a WebSocket on the same machine.
5. More than one load center (5): two clients of one server, far apart, both loading, both with animals.
6. Players as entities (6), joining and leaving, names, their saved state.
7. Docs: worker-pipeline.md (the server), world-saving.md (files, players).

## Open questions

- Node server (by address, an install) or browser host (WebRTC, no install, a signalling step)? Proposed: Node first.
- The server sending meshes anyway on a LAN (no meshing on the client, much more data): measure both.
- How often the players' states go out (the entities' 30 a second, ENTITY_GROUPS: fine on a LAN).
- Players hitting each other, chat, a player list: later.

## Done (step 1)

- **The split:** `worker/worldWorker.js` is `worker/worldServer.js` (the world, no meshing: it sends `ServerChunk`,
  a chunk's blocks with their border and its light); `worker/clientWorker.js` is new: the page's `WorldClient` starts
  it, it starts the server (its worker, the same settings), connects to it once per page connection, meshes the
  server's chunks (the meshers moved there) into `ChunkResponse`, passes everything else through both ways (the
  page's messages kept until its connection to the server is up). The page unchanged but for the worker it starts.
- Checked in a browser: chunks requested by the page come back meshed by the client worker, with their light; the
  start point answered through both.

