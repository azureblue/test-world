/**
 * Runs an animal's behaviours (docs/proposals/entities.md, the library), one at a time: when it's done, the one that
 * wants most next (by what ended) starts; one that can't (say no spot to walk to) passes it on to the next. One that
 * interrupts takes over as soon as it wants more than the running one.
 */
export class Brain {
    #animal;
    /** @type {Array<import("./behaviours.js").Behaviour>} */
    #behaviours;
    /** the running one, how much it wanted when it started, its data */
    #current;
    #priority = 0;
    #data = {};
    /** the one it rests with (rest) */
    #idle;

    /**
     * @param {import("./animal.js").Animal} animal
     * @param {Array<import("./behaviours.js").Behaviour>} behaviours the kind's
     * @param {import("./behaviours.js").Behaviour} first the one it starts with (a second of it)
     */
    constructor(animal, behaviours, first) {
        this.#animal = animal;
        this.#behaviours = behaviours;
        this.#current = this.#idle = first;
        this.#data = { left: 1 };
    }

    /** the running behaviour ended, the first one (idle) started, as when it was made */
    rest() {
        this.#current.end?.(this.#animal, this.#data);
        this.#current = this.#idle;
        this.#priority = 0;
        this.#data = { left: 1 };
    }

    /** what it's doing, for the clients (the running behaviour's state) */
    get state() {
        return this.#current.state;
    }

    /** the running behaviour */
    get current() {
        return this.#current;
    }

    /** @param {number} tickTime seconds */
    tick(tickTime) {
        const a = this.#animal;
        for (const b of this.#behaviours)
            if (b.interrupts && b !== this.#current && b.wants(a, null) > this.#priority) {
                this.switchTo(b);
                break;
            }
        const running = this.#current;
        if (!running.tick(a, this.#data, tickTime)) {
            running.end?.(a, this.#data);
            this.#next(running);
        }
    }

    /** it ran into something: the running behaviour's to react (Behaviour.bumped) */
    bumped(other) {
        this.#current.bumped?.(this.#animal, this.#data, other);
    }

    /** the running behaviour stopped, another started (one that can't: the next after it, by what wants most) */
    switchTo(behaviour) {
        const a = this.#animal, ended = this.#current;
        ended.end?.(a, this.#data);
        if (!this.#start(behaviour, behaviour.wants(a, ended)))
            this.#next(ended);
    }

    /** the running one stopped: the one that wants most next starts (those that can't skipped) */
    #next(ended) {
        const a = this.#animal;
        const wanting = this.#behaviours.map(b => ({ b, want: b.wants(a, ended) })).filter(w => w.want > 0)
            .sort((p, q) => q.want - p.want);
        for (const { b, want } of wanting)
            if (this.#start(b, want))
                return;
    }

    #start(behaviour, priority) {
        const data = {};
        if (behaviour.start(this.#animal, data) === false)
            return false;
        this.#current = behaviour;
        this.#priority = priority;
        this.#data = data;
        return true;
    }
}
