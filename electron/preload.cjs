'use strict';

/**
 * The whole bridge. Everything else the app does — MIDI input, audio, canvas,
 * high scores — is plain web API that works the same in a tab, so the desktop
 * build only has to add the two things a tab has no way to do: put up a native
 * file picker, and be handed a `.mid` by the operating system.
 *
 * `window.piana` is deliberately absent in the browser build, and the renderer
 * treats it as optional. One codebase, two ways to run it.
 *
 * The song list is the same two things again rather than a third: reading a folder is
 * filesystem work, and the list it produces is how the OS hands over a `.mid` without a
 * file dialog in the way.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('piana', {
  /** Native "Open MIDI…" picker. Any chosen file arrives via `onOpenSong`. */
  pickSong: () => ipcRenderer.invoke('song:pick'),

  /**
   * A song opened from the menu, the picker, or the command line.
   * Payload is `{ name, data }` with `data` an ArrayBuffer of the raw file.
   */
  onOpenSong: (cb) => ipcRenderer.on('song:open', (_event, song) => cb(song)),

  /** The `.mid` files in the remembered song folder: `{ folder, files, error? }`. */
  listSongs: () => ipcRenderer.invoke('songs:list'),

  /** Native folder picker for the song folder. Resolves to the new listing. */
  chooseSongFolder: () => ipcRenderer.invoke('songs:folder'),

  /** Open a listed song by file name. It arrives via `onOpenSong` like any other. */
  openSongNamed: (name) => ipcRenderer.invoke('songs:open', name),

  /**
   * The bytes of a listed song, without opening it — what the list's hover preview plays.
   * Resolves to `{ name, data }`, or null if that file cannot be read.
   */
  readSongNamed: (name) => ipcRenderer.invoke('songs:read', name),

  /** File ▸ Songs… (Ctrl+L) — the shell asking the app to show its song list. */
  onShowSongs: (cb) => ipcRenderer.on('songs:show', () => cb()),

  /**
   * Add a take to the song's press record. Sent rather than invoked, because the last one
   * goes out as the window closes and there is nobody left to hear an answer.
   */
  recordTake: (take) => ipcRenderer.send('presses:record', take),

  /** The latest of a song's takes, as lines of JSON, or null if it has none. */
  readTakes: (song) => ipcRenderer.invoke('presses:read', song),

  /** The instruments in the sample library folder: `{ folder, names, error? }`. */
  listInstruments: () => ipcRenderer.invoke('instruments:list'),

  /** Native folder picker for the sample library. Resolves to the new listing. */
  chooseInstrumentFolder: () => ipcRenderer.invoke('instruments:folder'),

  /** Which notes an instrument has recordings of: `{ instrument, samples }`, or null. */
  instrumentMap: (name) => ipcRenderer.invoke('instruments:map', name),

  /**
   * One sample's bytes, as an ArrayBuffer, or null.
   *
   * A file at a time rather than the whole instrument at once: a sampled piano is well
   * over a hundred megabytes, and asked for in one reply it would be a hundred megabytes
   * of silence before the first note.
   */
  readSample: (name, file) => ipcRenderer.invoke('instruments:sample', name, file),
});
