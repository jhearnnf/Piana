import type { Difficulty, Note } from "../core/types.ts";

/**
 * Real-time scoring.
 *
 * A {@link ScoringSession} is fed the notes the player is expected to hit, then receives
 * their key presses (`registerHit`) and the advancing playhead (`update`). It judges each
 * hit as perfect / good / wrong and marks notes whose window closed as missed, keeping
 * running totals for a final {@link ScoreResult}.
 *
 * It's deliberately free of audio, canvas, and timers so it can be driven deterministically
 * from tests.
 */

export interface ScoringOptions {
  /** |timing error| ≤ this (seconds) is a "perfect" hit. */
  perfectSec: number;
  /** |timing error| ≤ this (seconds) is at least a "good" hit; beyond it there's no match. */
  goodSec: number;
  /** Point penalty for each wrong (unexpected) note. */
  wrongPenalty: number;
}

export const DEFAULT_SCORING: ScoringOptions = {
  perfectSec: 0.06,
  goodSec: 0.15,
  wrongPenalty: 20,
};

/** Score multiplier per difficulty (harder = worth more for the same accuracy). */
export const DIFFICULTY_MULTIPLIER: Record<Difficulty, number> = {
  easy: 1,
  medium: 1.25,
  hard: 1.5,
};

export type HitResult = "perfect" | "good" | "wrong";

export interface ScoreResult {
  totalNotes: number;
  perfect: number;
  good: number;
  missed: number;
  wrong: number;
  maxCombo: number;
  /**
   * Fraction of note events that were right, 0-1.
   *
   * Counted over everything that happened *and* everything that should have: the
   * denominator is the expected notes plus the wrong ones you played. Scoring only the
   * expected notes would make wait mode — which holds the song until you play each note —
   * report 100% on every run, since nothing there can ever go unhit.
   */
  accuracy: number;
  /** Mean absolute timing error of hits, in milliseconds. */
  avgTimingMs: number;
  /** Final points (after difficulty multiplier and wrong-note penalty, floored at 0). */
  score: number;
  /**
   * How close to full speed the run was played, 0-1: the passage's length at the song's own
   * tempo over the wall-clock time it actually took. Absent on runs saved before pace was
   * measured, which are treated as full speed.
   */
  pace?: number;
  /** 0-{@link MAX_STARS} star rating derived from accuracy and pace. See {@link starsFor}. */
  stars: number;
}

const POINTS = { perfect: 100, good: 60 } as const;

interface Tracked {
  note: Note;
  matched: boolean;
  missed: boolean;
}

export class ScoringSession {
  private readonly tracked: Tracked[];
  private readonly opts: ScoringOptions;

  private perfect = 0;
  private good = 0;
  private missed = 0;
  private wrong = 0;
  private combo = 0;
  private maxCombo = 0;
  private timingErrorSum = 0;
  private hits = 0;
  /** Notes before this index have been resolved (matched or missed). */
  private cursor = 0;

  /** Fired for each note as its window closes on it unplayed. */
  onMiss?: (note: Note) => void;

  constructor(expected: readonly Note[], opts: ScoringOptions = DEFAULT_SCORING) {
    // Sorted by time so we can advance a cursor for miss detection.
    this.tracked = [...expected]
      .sort((a, b) => a.time - b.time)
      .map((note) => ({ note, matched: false, missed: false }));
    this.opts = opts;
  }

  /** Register a played note at `timeSec`. Returns how it was judged. */
  registerHit(midi: number, timeSec: number): HitResult {
    return this.judge(midi, timeSec).result;
  }

  /** {@link registerHit}, also saying which expected note was hit (null for a wrong one). */
  judge(midi: number, timeSec: number): { result: HitResult; note: Note | null } {
    const best = this.findMatch(midi, timeSec);
    if (best === null) {
      this.wrong++;
      this.combo = 0;
      return { result: "wrong", note: null };
    }

    const target = this.tracked[best]!;
    target.matched = true;
    const errorSec = Math.abs(timeSec - target.note.time);
    this.timingErrorSum += errorSec;
    this.hits++;
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);

    const result: HitResult = errorSec <= this.opts.perfectSec ? "perfect" : "good";
    if (result === "perfect") this.perfect++;
    else this.good++;
    return { result, note: target.note };
  }

  /**
   * The outstanding note a stray press was most likely a try at: the closest in pitch
   * within `reachSec` of `timeSec`, and the closest in time among equals.
   */
  nearestPending(midi: number, timeSec: number, reachSec: number): Note | null {
    let best: Note | null = null;
    for (let i = this.cursor; i < this.tracked.length; i++) {
      const { note, matched, missed } = this.tracked[i]!;
      if (note.time > timeSec + reachSec) break;
      if (matched || missed || note.time < timeSec - reachSec) continue;
      const closer =
        best === null ||
        Math.abs(note.midi - midi) < Math.abs(best.midi - midi) ||
        (Math.abs(note.midi - midi) === Math.abs(best.midi - midi) &&
          Math.abs(note.time - timeSec) < Math.abs(best.time - timeSec));
      if (closer) best = note;
    }
    return best;
  }

  /** Advance the playhead to `nowSec`, marking notes whose window has closed as missed. */
  update(nowSec: number): void {
    const deadline = nowSec - this.opts.goodSec;
    while (this.cursor < this.tracked.length) {
      const t = this.tracked[this.cursor]!;
      if (t.note.time > deadline) break; // still within a hittable window
      if (!t.matched && !t.missed) {
        t.missed = true;
        this.missed++;
        this.combo = 0;
        this.onMiss?.(t.note);
      }
      this.cursor++;
    }
  }

  /** Mark every remaining unhit note as missed (call when playback ends). */
  finalize(): void {
    this.update(Infinity);
  }

  /** Find the nearest unmatched expected note of this pitch within the good window. */
  private findMatch(midi: number, timeSec: number): number | null {
    let bestIndex: number | null = null;
    let bestError = this.opts.goodSec + 1e-9;
    for (let i = this.cursor; i < this.tracked.length; i++) {
      const t = this.tracked[i]!;
      if (t.note.time > timeSec + this.opts.goodSec) break; // sorted: no later note can match
      if (t.matched || t.missed || t.note.midi !== midi) continue;
      const error = Math.abs(timeSec - t.note.time);
      if (error <= bestError) {
        bestError = error;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  result(difficulty: Difficulty = "easy"): ScoreResult {
    const totalNotes = this.tracked.length;
    const rawPoints = this.perfect * POINTS.perfect + this.good * POINTS.good;
    const penalty = this.wrong * this.opts.wrongPenalty;
    const multiplier = DIFFICULTY_MULTIPLIER[difficulty];
    const score = Math.max(0, Math.round((rawPoints - penalty) * multiplier));
    const judged = totalNotes + this.wrong;
    const accuracy = judged === 0 ? 0 : (this.perfect + this.good) / judged;

    return {
      totalNotes,
      perfect: this.perfect,
      good: this.good,
      missed: this.missed,
      wrong: this.wrong,
      maxCombo: this.maxCombo,
      accuracy,
      avgTimingMs: this.hits === 0 ? 0 : (this.timingErrorSum / this.hits) * 1000,
      score,
      stars: starsFor(accuracy),
    };
  }
}

/** The most stars a run can earn. */
export const MAX_STARS = 5;

/**
 * 0-5 stars from accuracy and pace (both 0-1).
 *
 * The two are multiplied, so a clean run at half speed rates like a half-right run at full
 * speed: slowing the music down (or leaning on wait mode) is how you learn a passage, and
 * the stars are there to say how far you still have to go before you can play it as written.
 * Five stars needs both near-perfect notes and near-full speed.
 */
export function starsFor(accuracy: number, pace = 1): number {
  const rating = accuracy * Math.min(1, Math.max(0, pace));
  if (rating >= 0.95) return 5;
  if (rating >= 0.85) return 4;
  if (rating >= 0.7) return 3;
  if (rating >= 0.5) return 2;
  if (rating >= 0.25) return 1;
  return 0;
}

/**
 * Fraction of full speed a passage was played at: its length in song seconds over the
 * wall-clock seconds it took, capped at 1. A lap with no measured time counts as full speed
 * rather than as infinitely fast or infinitely slow.
 */
export function paceFor(passageSec: number, lapSec: number): number {
  if (!(lapSec > 0) || !(passageSec > 0)) return 1;
  return Math.min(1, passageSec / lapSec);
}

/** `result` with its pace recorded and its stars re-rated to take it into account. */
export function withPace(result: ScoreResult, passageSec: number, lapSec: number): ScoreResult {
  const pace = paceFor(passageSec, lapSec);
  return { ...result, pace, stars: starsFor(result.accuracy, pace) };
}
