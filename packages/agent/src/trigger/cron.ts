/**
 * A small five-field cron parser (minute hour day-of-month month day-of-week), local time.
 * Supports "*", numbers, ranges a-b, steps like "every 15" (written star-slash-15) and a-b/n, and comma lists.
 * As in Vixie cron, when both day fields are restricted a day matches if either one does.
 */
export class CronError extends Error {}

interface Field {
  values: Set<number>;
  any: boolean;
}

const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];
const NAMES = ["minute", "hour", "day of month", "month", "day of week"];

function parseField(src: string, i: number): Field {
  const [lo, hi] = RANGES[i]!;
  const values = new Set<number>();
  for (const part of src.split(",")) {
    const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!m) throw new CronError(`bad ${NAMES[i]} field "${src}"`);
    const step = m[3] ? Number(m[3]) : 1;
    if (step < 1) throw new CronError(`bad step in "${part}"`);
    let a: number;
    let b: number;
    if (m[1] === "*") {
      if (m[2]) throw new CronError(`bad ${NAMES[i]} field "${src}"`);
      [a, b] = [lo, hi];
    } else {
      a = Number(m[1]);
      b = m[2] ? Number(m[2]) : m[3] ? hi : a;
    }
    if (a < lo || b > hi || a > b) throw new CronError(`${NAMES[i]} "${part}" is outside ${lo}-${hi}`);
    for (let v = a; v <= b; v += step) values.add(i === 4 && v === 7 ? 0 : v);
  }
  return { values, any: src === "*" };
}

export interface Cron {
  source: string;
  matches(d: Date): boolean;
  /** The first matching minute strictly after `from`. */
  next(from?: Date): Date;
}

export function parseCron(expr: string): Cron {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new CronError(`cron "${expr}" needs 5 fields (minute hour day month weekday)`);
  const [min, hour, dom, mon, dow] = parts.map(parseField) as [Field, Field, Field, Field, Field];
  const dayOk = (d: Date) => {
    const a = dom.values.has(d.getDate());
    const b = dow.values.has(d.getDay());
    if (dom.any && dow.any) return true;
    if (dom.any) return b;
    if (dow.any) return a;
    return a || b;
  };
  const matches = (d: Date) => min.values.has(d.getMinutes()) && hour.values.has(d.getHours()) && mon.values.has(d.getMonth() + 1) && dayOk(d);
  return {
    source: expr,
    matches,
    next(from = new Date()) {
      const d = new Date(from.getTime());
      d.setSeconds(0, 0);
      d.setMinutes(d.getMinutes() + 1);
      // At most about 4 years of minutes; a valid expression always matches well before that.
      for (let i = 0; i < 4 * 366 * 24 * 60; i++) {
        if (matches(d)) return d;
        d.setMinutes(d.getMinutes() + 1);
      }
      throw new CronError(`cron "${expr}" never matches`);
    },
  };
}
