import { WorldInfo } from "./worldInfo.js";

const DB_NAME = "test-world";
// 2: the "animals" store
const DB_VERSION = 2;

/**
 * The saved worlds, in the browser's IndexedDB (works in the page and in workers). Three stores: "worlds", the records
 * (WorldInfo) by id; "chunks", the saved chunks (save/chunkCodec.js) by [world id, cx, cy, cz]; "animals", per chunk
 * column its animals and used herd spots (entities/entities.js AnimalsRecord) by [world id, cx, cy]. The page writes the
 * records, the world worker the chunks and the animals.
 */
export class WorldStore {
    /** @type {IDBDatabase} */
    #db;

    /** @param {IDBDatabase} db */
    constructor(db) {
        this.#db = db;
    }

    /** @returns {Promise<WorldStore>} */
    static async open() {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("worlds"))
                db.createObjectStore("worlds", { keyPath: "id" });
            if (!db.objectStoreNames.contains("chunks"))
                db.createObjectStore("chunks");
            if (!db.objectStoreNames.contains("animals"))
                db.createObjectStore("animals");
        };
        // a page or worker with an older version's connection open: this one waits until it's closed (below), said so
        request.onblocked = () => console.warn(`the world database is open at an older version elsewhere (another tab, a page ` +
            `not reloaded since the game was updated): waiting for it to close; reload or close it`);
        const db = await done(request);
        // a newer version opening it (the game updated, another tab reloaded): this connection out of its way, so it
        // isn't stuck waiting; this page's saving stops working until it's reloaded too
        db.onversionchange = () => {
            db.close();
            console.warn("the world database was upgraded by a newer version of the game: reload this page to keep saving");
        };
        return new WorldStore(db);
    }

    /**
     * Every world, the last played first. One stored by a newer version of the game is left out (and logged).
     * @returns {Promise<WorldInfo[]>}
     */
    async listWorlds() {
        const records = await done(this.#db.transaction("worlds").objectStore("worlds").getAll());
        const worlds = [];
        for (const record of records) {
            try {
                worlds.push(WorldInfo.fromRecord(record));
            } catch (err) {
                console.warn(`world "${record.name}": ${err.message}`);
            }
        }
        return worlds.sort((a, b) => b.lastPlayed - a.lastPlayed);
    }

    /**
     * @param {string} id
     * @returns {Promise<WorldInfo | null>}
     * @throws if it was stored by a newer version of the game
     */
    async getWorld(id) {
        const record = await done(this.#db.transaction("worlds").objectStore("worlds").get(id));
        return record === undefined ? null : WorldInfo.fromRecord(record);
    }

    /** @param {WorldInfo} info */
    async putWorld(info) {
        const transaction = this.#db.transaction("worlds", "readwrite");
        transaction.objectStore("worlds").put(info.toRecord());
        await committed(transaction);
    }

    /** a world and all its chunks and animals */
    async deleteWorld(id) {
        const transaction = this.#db.transaction(["worlds", "chunks", "animals"], "readwrite");
        transaction.objectStore("worlds").delete(id);
        transaction.objectStore("chunks").delete(chunkRange(id));
        transaction.objectStore("animals").delete(chunkRange(id));
        await committed(transaction);
    }

    /**
     * A world's saved chunks.
     * @param {string} worldId
     * @returns {Promise<Map<string, import("./chunkCodec.js").SavedChunk>>} chunk key ("cx,cy,cz") -> saved chunk
     */
    async loadChunks(worldId) {
        const store = this.#db.transaction("chunks").objectStore("chunks");
        const [keys, values] = await Promise.all([done(store.getAllKeys(chunkRange(worldId))), done(store.getAll(chunkRange(worldId)))]);
        const chunks = new Map();
        keys.forEach((key, i) => chunks.set(`${key[1]},${key[2]},${key[3]}`, values[i]));
        return chunks;
    }

    /**
     * A world's saved animals, by chunk column.
     * @param {string} worldId
     * @returns {Promise<Array<{cx: number, cy: number, record: import("../entities/entities.js").AnimalsRecord}>>}
     */
    async loadAnimals(worldId) {
        const store = this.#db.transaction("animals").objectStore("animals");
        const [keys, values] = await Promise.all([done(store.getAllKeys(chunkRange(worldId))), done(store.getAll(chunkRange(worldId)))]);
        return keys.map((key, i) => ({ cx: key[1], cy: key[2], record: values[i] }));
    }

    /**
     * Writes chunks of a world and its animals' columns (Entities.save: put, gone deleted), all or none: blocks and
     * animals saved together.
     * @param {string} worldId
     * @param {Array<{position: {x: number, y: number, z: number}, saved: import("./chunkCodec.js").SavedChunk}>} chunks
     * @param {ReturnType<import("../entities/entities.js").Entities["save"]> | null} [animals]
     */
    async putChunks(worldId, chunks, animals = null) {
        const transaction = this.#db.transaction(["chunks", "animals"], "readwrite");
        const store = transaction.objectStore("chunks");
        for (const { position, saved } of chunks)
            store.put(saved, [worldId, position.x, position.y, position.z]);
        if (animals !== null) {
            const animalStore = transaction.objectStore("animals");
            for (const { cx, cy, record } of animals.put)
                animalStore.put(record, [worldId, cx, cy]);
            for (const { cx, cy } of animals.gone)
                animalStore.delete([worldId, cx, cy]);
        }
        await committed(transaction);
    }
}

/** the keys of a world's chunks: [id, numbers...] sort after [id] and before [id, []] (arrays after numbers) */
function chunkRange(worldId) {
    return IDBKeyRange.bound([worldId], [worldId, []]);
}

/** @returns {Promise<any>} the request's result */
function done(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

/** @returns {Promise<void>} when the transaction is committed */
function committed(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = transaction.onabort = () => reject(transaction.error ?? new Error("transaction aborted"));
    });
}
