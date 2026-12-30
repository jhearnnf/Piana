import type { Difficulty, HandSelection, Note } from "../core/types.ts";
import { ScoringSession } from "./Scoring.ts";

/**
 * The record of every key pressed, and every note that should have been and wasn't.
 *
 * The practice log says how a lap went; it cannot say *where* it went wrong, because all
 * that survives of a lap there is its totals. This keeps the presses themselves, which is
 * what it takes to point at the one note you always fluff, or the pair you always hesitate
 * between. Nothing here draws a conclusion: it writes down what happened, and what counts
 * as a trouble spot is worked out later by whoever reads it.
 *
 * The unit is a *take*: a stretch played straight through, from wherever it began to
 * wherever it stopped. Usually that is a lap. Unlike the practice log it also keeps the
 * laps you gave up on, since giving up is mostly what you do just after a slip, and it
 * starts a fresh take when you scroll, so notes jumped over are not mistaken for missed.
 */

/** A press that landed on a note it was meant for. */
export type HitEntry = [
  kind: "perfect" | "good",
  /** Milliseconds of playing since the take began. Differences between these are the gaps
   * between keys. Time spent paused is not in it; time held by wait mode is. */
  atMs: number,
  midi: number,
  /** Which note of the song: its written start, in seconds to the nearest millisecond. */
  noteSec: number,
  /**
   * How late it was in real milliseconds, negative for early.
   *
   * Real rather than song time, so a slip at half speed is as long as your hands made it.
   * In wait mode this includes the time the music stood waiting, which the score forgives
   * and which is the best sign there is of a note you do not know yet.
   */
  lateMs: number,
];

/** A press that matched nothing. */
export type WrongEntry = [
  kind: "wrong",
  atMs: number,
  midi: number,
  /** Where the song was when it was pressed. */
  songSec: number,
  /**
   * The outstanding note it was probably a try at, or null if none was near. The same
   * pitch as the one pressed means the right key at the wrong time.
   */
  meantMidi: number | null,
  meantSec: number | null,
];

/** A note that went by unplayed. `atMs` is when its window closed, not when it was due. */
export type MissEntry = [kind: "missed", atMs: number, midi: number, noteSec: number];

export type PressEntry = HitEntry | WrongEntry | MissEntry;

/** One take, as it is written to disk: a line of JSON. */
export interface Take {
  /** Version of this shape. */
  v: 1;
  /** Epoch ms the take ended. */
  at: number;
  song: string;
  difficulty: Difficulty;
  hand: HandSelection;
  wait: boolean;
  /** Playback speed when the take began, as a multiple of the written tempo. */
  speed: number;
  /** The stretch of song it covered, in seconds. */
  from: number;
  to: number;
  /** Whether it was the whole passage being practised, played start to finish. */
  complete: boolean;
  /** Seconds of playing it took. */
  seconds: number;
  presses: PressEntry[];
}

/** A key press, with everything the session knows about the moment it happened. */
export interface Press {
  midi: number;
  /** The session's playing-time clock. */
  clockMs: number;
  songSec: number;
  rate: number;
  /** How long wait mode has been holding the music, or 0. */
  heldMs: number;
  /** The song time to judge the press at, or null if it is already known to be wrong. */
  judgeSec: number | null;
  /** Where in the song to look for what a wrong press meant, and how far either side. */
  aimSec: number;
  reachSec: number;
}

/** Copies of a pitch closer than this are one key to press, however many tracks hold it. */
const SAME_PRESS_SEC = 0.03;

/**
 * Collects one take.
 *
 * It judges for itself, with a {@link ScoringSession} of its own, rather than listening in
 * on the run's. The run's score spans scrolling about, so a passage scrolled back to and
 * played again correctly is all wrong notes to it; a take begins where the scroll ended.
 */
export class TakeRecorder {
  private readonly scoring: ScoringSession;
  private readonly entries: PressEntry[] = [];
  private clockMs: number;
  private played = false;

  constructor(
    required: readonly Note[],
    readonly fromSec: number,
    readonly speed: number,
    private readonly startMs: number,
  ) {
    this.clockMs = startMs;
    this.scoring = new ScoringSession(withoutDoubles(required.filter((n) => n.time >= fromSec)));
    this.scoring.onMiss = (note) =>
      this.entries.push(["missed", this.elapsed(), note.midi, round3(note.time)]);
  }

  press(press: Press): void {
    this.clockMs = press.clockMs;
    this.played = true;
    const { midi, songSec, judgeSec } = press;
    const hit = judgeSec === null ? null : this.scoring.judge(midi, judgeSec);
    if (hit?.note) {
      const lateMs = ((songSec - hit.note.time) / press.rate) * 1000 + press.heldMs;
      const kind = hit.result === "perfect" ? "perfect" : "good";
      this.entries.push([kind, this.elapsed(), midi, round3(hit.note.time), Math.round(lateMs)]);
      return;
    }
    const meant = this.scoring.nearestPending(midi, press.aimSec, press.reachSec);
    this.entries.push([
      "wrong",
      this.elapsed(),
      midi,
      round3(songSec),
      meant?.midi ?? null,
      meant ? round3(meant.time) : null,
    ]);
  }

  /** Let the song reach `songSec`, noting anything that has now gone by unplayed. */
  advance(songSec: number, clockMs: number): void {
    this.clockMs = clockMs;
    this.scoring.update(songSec);
  }

  /** What was collected, or null if no key was pressed: that was listening, not playing. */
  finish(clockMs: number): { seconds: number; presses: PressEntry[] } | null {
    this.clockMs = clockMs;
    if (!this.played) return null;
    return { seconds: round3(this.elapsed() / 1000), presses: this.entries };
  }

  private elapsed(): number {
    return Math.max(0, Math.round(this.clockMs - this.startMs));
  }
}

/**
 * The notes with doubled pitches collapsed to one.
 *
 * Files often write the same key into two tracks at once. One press can only ever play one
 * of them, so the other would be recorded as missed on every take for ever.
 */
function withoutDoubles(notes: readonly Note[]): Note[] {
  const lastAt = new Map<number, number>();
  return [...notes]
    .sort((a, b) => a.time - b.time)
    .filter((note) => {
      const last = lastAt.get(note.midi);
      if (last !== undefined && note.time - last <= SAME_PRESS_SEC) return false;
      lastAt.set(note.midi, note.time);
      return true;
    });
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
