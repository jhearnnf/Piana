import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";
import type { AudioPlayer } from "../src/audio/Player.ts";
import type { Note, Song } from "../src/core/types.ts";
import { AutoPlayer } from "../src/game/AutoPlayer.ts";
import { Conductor } from "../src/game/Conductor.ts";
import { GameSession, type SessionConfig } from "../src/game/GameSession.ts";
import type { Take } from "../src/game/pressLog.ts";

const require = createRequire(import.meta.url);
const { pressFileName, pressLine } = require("../electron/presses.cjs") as {
  pressFileName: (song: string) => string;
  pressLine: (take: unknown) => string | null;
};

class SilentPlayer implements AudioPlayer {
  async ensureStarted() {}
  triggerNote() {}
  previewNote() {}
  noteOn() {}
  noteOff() {}
  setSustain() {}
  setMuted() {}
  setVolume() {}
}

function note(midi: number, time: number): Note {
  return { midi, time, duration: 0.3, velocity: 0.8, hand: "right" };
}

function song(notes: Note[], name = "test"): Song {
  return {
    name,
    notes,
    tracks: [],
    tempoMap: [{ time: 0, bpm: 120 }],
    timeSignature: { numerator: 4, denominator: 4 },
    durationSec: 4,
  };
}

describe("recording every press", () => {
  let conductor: Conductor;
  let session: GameSession;
  let takes: Omit<Take, "v" | "at">[];
  let wallMs: number;

  /** Run frames of 10ms for `ms`. */
  function run(ms: number): void {
    for (let i = 0; i < ms / 10; i++) {
      wallMs += 10;
      session.update(conductor.tick(wallMs), wallMs);
    }
  }
  const hit = (midi: number) => session.handleHit(midi, wallMs);

  function begin(config: Partial<SessionConfig> = {}): void {
    session.configure({
      song: song([note(60, 1), note(62, 2), note(64, 3)]),
      hand: "both",
      difficulty: "easy",
      range: null,
      waitMode: false,
      loop: false,
      ...config,
    });
    session.start();
  }

  /** Run until the song is at `sec`, as near as a frame allows. */
  function runTo(sec: number): void {
    while (conductor.time < sec - 0.005) run(10);
  }

  beforeEach(() => {
    wallMs = 1000;
    takes = [];
    conductor = new Conductor();
    session = new GameSession(conductor, new AutoPlayer(new SilentPlayer()));
    session.onTake = (take) => takes.push(take);
  });

  it("says which note was hit, how early or late, and what was missed", () => {
    begin();
    runTo(0.9);
    hit(60);
    runTo(2.05);
    hit(62);
    run(3000);

    expect(takes).toHaveLength(1);
    const take = takes[0]!;
    expect(take).toMatchObject({ song: "test", complete: true, from: 0, to: 4, wait: false });
    expect(take.presses.map((p) => [p[0], p[2], p[3]])).toEqual([
      ["good", 60, 1],
      ["perfect", 62, 2],
      ["missed", 64, 3],
    ]);
    expect(take.presses[0]![4]).toBeCloseTo(-100, -1.5);
    expect(take.presses[1]![4]).toBeCloseTo(50, -1.5);
    // The gap between the two keys.
    expect(take.presses[1]![1] - take.presses[0]![1]).toBeCloseTo(1150, -1.5);
  });

  it("measures lateness in real time at half speed", () => {
    conductor.rate = 0.5;
    begin();
    runTo(1.05);
    hit(60);
    session.endTake(false);
    expect(takes[0]!.speed).toBe(0.5);
    expect(takes[0]!.presses[0]![4]).toBeCloseTo(100, -1.5);
  });

  it("pairs a wrong key with the note it was meant to be", () => {
    begin();
    runTo(1);
    hit(61);
    runTo(1.7);
    hit(62); // the right key, far too early
    runTo(2.6);
    session.endTake(false);
    const wrong = takes[0]!.presses.filter((p) => p[0] === "wrong");
    expect(wrong.map((p) => [p[2], p[4], p[5]])).toEqual([
      [61, 60, 1],
      [62, 62, 2],
    ]);
  });

  it("counts the wait as lateness in wait mode, and judges the wrong key against the chord", () => {
    begin({ waitMode: true });
    run(1700); // reaches the note at 1s and holds
    hit(59);
    hit(60);
    session.endTake(false);
    const [wrong, right] = takes[0]!.presses;
    expect(wrong!.slice(2)).toEqual([59, 1, 60, 1]);
    expect(right![0]).toBe("perfect");
    expect(right![4]).toBeGreaterThan(600);
    expect(right![4]).toBeLessThan(750);
  });

  it("does not carry one chord's wait over to the next", () => {
    begin({ waitMode: true });
    run(2000);
    hit(60);
    run(1300);
    hit(62);
    session.endTake(false);
    expect(takes[0]!.presses[1]![4]).toBeLessThan(400);
  });

  it("leaves time spent paused, and keys tried while paused, out of it", () => {
    begin({ waitMode: true });
    run(1100);
    conductor.pause();
    run(5000);
    hit(59);
    conductor.play();
    run(100);
    hit(60);
    session.endTake(false);
    expect(takes[0]!.presses).toHaveLength(1);
    expect(takes[0]!.presses[0]![4]).toBeLessThan(300);
  });

  it("keeps an abandoned lap, without calling what was never reached missed", () => {
    begin();
    runTo(1);
    hit(60);
    session.reset();
    expect(takes).toHaveLength(1);
    expect(takes[0]!.complete).toBe(false);
    expect(takes[0]!.presses).toHaveLength(1);
  });

  it("starts afresh after a scroll: nothing skipped is missed, nothing replayed is wrong", () => {
    begin();
    runTo(1);
    hit(60);
    session.seek(2.5); // over the note at 2
    runTo(3);
    hit(64);
    session.seek(0.5); // back to the first
    runTo(1);
    hit(60);
    session.endTake(false);
    expect(takes.map((t) => t.presses.map((p) => [p[0], p[2]]))).toEqual([
      [["perfect", 60]],
      [["perfect", 64]],
      [["perfect", 60]],
    ]);
  });

  it("files a take under the song it was played on when another is opened", () => {
    begin();
    runTo(1);
    hit(60);
    begin({ song: song([note(70, 1)], "next"), hand: "left" });
    expect(takes[0]).toMatchObject({ song: "test", hand: "both" });
  });

  it("records each lap of a loop separately, and none that nobody played", () => {
    begin({ loop: true, range: { start: 0.5, end: 1.5 } });
    runTo(1);
    hit(60);
    run(1000); // into lap two, untouched
    run(1000); // into lap three
    expect(takes).toHaveLength(1);
    expect(takes[0]).toMatchObject({ complete: true, from: 0.5, to: 1.5 });
  });

  it("asks for a note doubled across two tracks only once", () => {
    begin({ song: song([note(60, 1), note(60, 1), note(62, 2)]) });
    runTo(1);
    hit(60);
    runTo(2);
    hit(62);
    run(3000);
    expect(takes[0]!.presses.map((p) => p[0])).toEqual(["perfect", "perfect"]);
  });
});

describe("where takes are kept", () => {
  it("makes a safe file name out of any song name", () => {
    for (const name of ["../../evil", "a*b?c:d|e", "CON", "月光", "x".repeat(400)]) {
      expect(pressFileName(name)).toMatch(/^[a-zA-Z0-9-]{1,80}\.jsonl$/);
    }
  });

  it("keeps songs apart that read the same once stripped", () => {
    expect(pressFileName("Étude #1")).not.toBe(pressFileName("Etude 1"));
    expect(pressFileName("Song")).not.toBe(pressFileName("song"));
  });

  it("writes one line per take and refuses anything else", () => {
    const line = pressLine({ song: "a\nb", presses: [] })!;
    expect(line.trimEnd()).not.toContain("\n");
    expect(line.endsWith("\n")).toBe(true);
    for (const junk of [null, "x", {}, { song: "", presses: [] }, { song: "a" }]) {
      expect(pressLine(junk)).toBeNull();
    }
  });
});
