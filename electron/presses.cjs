'use strict';

/**
 * Where the press-by-press record of a song is kept.
 *
 * One file per song in the settings folder, one take per line, only ever added to. Not in
 * localStorage with the scores, which holds about 10 MB in all: a take runs to tens of
 * kilobytes, and filling that up would stop the scores and the practice log saving too.
 * Adding a line also costs the same on the thousandth take as on the first.
 *
 * Pure, for the reason library.cjs is: the caller does the writing.
 */

const crypto = require('crypto');

/** Far more than any take, and small enough that a mistake cannot fill the disk at once. */
const MAX_LINE = 8 * 1024 * 1024;

/**
 * The file a song's takes live in.
 *
 * A song's name is whatever its MIDI file was called, so it can hold characters no file
 * name may. The readable part is for a person looking in the folder; the hash of the exact
 * name is what keeps two songs apart, including two that differ only in what was stripped.
 */
function pressFileName(song) {
  const readable = song
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  const hash = crypto.createHash('sha256').update(song).digest('hex').slice(0, 12);
  return `${readable || 'song'}-${hash}.jsonl`;
}

/** The line to append for a take, or null if what arrived is not one. */
function pressLine(take) {
  if (typeof take !== 'object' || take === null) return null;
  if (typeof take.song !== 'string' || take.song === '' || !Array.isArray(take.presses)) return null;
  const line = `${JSON.stringify(take)}\n`;
  return line.length <= MAX_LINE ? line : null;
}

module.exports = { pressFileName, pressLine };
