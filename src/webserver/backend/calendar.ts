const DAY = 86400000;

/**
 * Which days have chat messages. Days begin at a different moment for everyone
 * who looks, so this keeps the first and last message of each UTC day. A UTC
 * day is never more than two days long anywhere, and those two messages are on
 * both of them.
 */
export default class Calendar {
  #days = new Map<number, [first: number, last: number]>();

  addDate(time: number) {
    const key = Math.floor(time / DAY);
    const day = this.#days.get(key);
    if (!day) this.#days.set(key, [time, time]);
    else if (time < day[0]) day[0] = time;
    else if (time > day[1]) day[1] = time;
  }

  /** a time on every day that has messages, in any time zone */
  get times(): number[] {
    return [...this.#days.values()].flatMap(([first, last]) =>
      first === last ? [first] : [first, last],
    );
  }
}
