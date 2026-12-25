/* eslint-disable @typescript-eslint/no-explicit-any */
import type { FSWatcher } from 'node:fs';
import type { WatchrStats } from '../watchr-stats';
import type { InodeNumber, Stats } from './stats';
import type { NodeTargetEvent, FileSystemEvent, DirectoryEvent, FileEvent } from '../constants';

interface Closable extends Disposable { close: Callable };

type Expand<T> = { [K in keyof T]: T[K] } & {};
type MergeConstTypes<T, U> = Expand<{ readonly [K in keyof T & keyof U]: T[K] | U[K] } & Partial<Omit<T, keyof U>> & Partial<Omit<U, keyof T>>>;

type Function<P = any, R = any> = (...args: P[]) => R;
type Producer<R> = Function<never, R>;
type Callable = Function<never, void>;
type AsyncCallable = Function<never, Promise<void>>;
type Resolver = Function<never, void>;
type WatchIgnoreEntry = string | RegExp | ((path: string) => boolean);
/** Library-owned ignore rules; callbacks receive an absolute path. */
type WatchIgnore = WatchIgnoreEntry | readonly WatchIgnoreEntry[];
/** A precompiled ignore predicate produced from a {@link WatchIgnore}. */
type IgnoreMatcher = (targetPath: Path) => boolean;

type Event = [ FileSystemEvent, Path, WatchrStats, Path? ];
/** A derived event paired with the stats it should be emitted with (previous stats for removals, next stats otherwise). */
type StateEvent = { type: FileSystemEvent, stats: WatchrStats };
type TargetEventEmitter = (event: FileSystemEvent, targetPath: Path, stats: WatchrStats, targetPathNext?: string) => void;
type NodeEventHandler = (event: NodeTargetEvent, targetPath?: Path, isInitial?: boolean) => Promise<void>;

/** Lifecycle state of a watcher. */
type WatchrState = 'idle' | 'starting' | 'watching' | 'closed';
/** Ordinary filesystem event payload. */
type PathEvent<K extends FileSystemEvent> = Readonly<{ type: K, path: Path, stats: WatchrStats, initial: boolean }>;
/** Rename payload with explicit source and destination paths. */
type RenameEvent<K extends FileSystemEvent> = Readonly<{ type: K, from: Path, to: Path, stats: WatchrStats, initial: false }>;
type WatchrAddEvent = PathEvent<'add'>;
type WatchrAddDirEvent = PathEvent<'addDir'>;
type WatchrChangeEvent = PathEvent<'change'>;
type WatchrUnlinkEvent = PathEvent<'unlink'>;
type WatchrUnlinkDirEvent = PathEvent<'unlinkDir'>;
type WatchrRenameFileEvent = RenameEvent<'rename'>;
type WatchrRenameDirectoryEvent = RenameEvent<'renameDir'>;
type WatchrPathEvent = WatchrAddEvent | WatchrAddDirEvent | WatchrChangeEvent | WatchrUnlinkEvent | WatchrUnlinkDirEvent;
type WatchrRenameEvent = WatchrRenameFileEvent | WatchrRenameDirectoryEvent;
type WatchrEvent = WatchrPathEvent | WatchrRenameEvent;
/** Payloads keyed by configured handler name. */
type WatchrEventMap = {
	add: WatchrAddEvent;
	addDir: WatchrAddDirEvent;
	change: WatchrChangeEvent;
	unlink: WatchrUnlinkEvent;
	unlinkDir: WatchrUnlinkDirEvent;
	rename: WatchrRenameFileEvent;
	renameDir: WatchrRenameDirectoryEvent;
	all: WatchrEvent;
	error: Error;
	close: undefined;
};
/** A filesystem event callback; returned promises are observed but never awaited. */
type WatchrEventHandler<Payload extends WatchrEvent = WatchrEvent> = (event: Payload) => void | PromiseLike<void>;
/** Reports operational failures and application callback failures. */
type WatchrErrorHandler = (error: Error) => void | PromiseLike<void>;
/** Runs when the watcher closes. */
type WatchrCloseHandler = () => void | PromiseLike<void>;
/** Options for a callback consumed before its first invocation when `once` is true. */
type WatchrHandlerOptions<Payload extends WatchrEvent = WatchrEvent> = { handler: WatchrEventHandler<Payload>, once?: boolean };
/** Options for an error callback. */
type WatchrErrorHandlerOptions = { handler: WatchrErrorHandler, once?: boolean };
/** Options for a close callback. */
type WatchrCloseHandlerOptions = { handler: WatchrCloseHandler, once?: boolean };
/** Optional callbacks for filesystem events and lifecycle notifications. */
type WatchrHandlers = { [K in WatchrEvent['type'] | 'all']?: WatchrEventHandler<WatchrEventMap[K]> | WatchrHandlerOptions<WatchrEventMap[K]> } & {
	error?: WatchrErrorHandler | WatchrErrorHandlerOptions;
	close?: WatchrCloseHandler | WatchrCloseHandlerOptions;
};

type Path = string;
type NodeError = NodeJS.ErrnoException;
type NodeErrorCode = NodeError['code'];

type DirectoryReadOptions = {
  ignore?: (targetPath: string) => boolean;
  signal?: AbortSignal;
	recursive?: boolean;
	/** Whether symlinked files/directories are included (resolved with one `stat` each). Defaults to `true`. */
	followSymlinks?: boolean;
};

type StatOptions = {
	/** Cancels the stat (including pending retries). */
	signal?: AbortSignal | undefined;
	/** Upper bound in milliseconds for the stat; when omitted the stat is bounded only by `signal`. */
	timeout?: number | undefined;
	/** Tries a blocking `statSync` first (no thread-pool round-trip); retryable errors fall back to the async path. */
	sync?: boolean | undefined;
};

/** Options for one `FileSystemStateManager.update()` poll. */
type StateUpdateOptions = StatOptions & {
	/** Whether to retain event-specific inode history. Defaults to true. */
	trackEventInodes?: boolean;
	/** When `false`, an untracked path that turns out to be a symlink (one extra `lstat`) is dropped instead of added. */
	followSymlinks?: boolean | undefined;
	/** Marks the resulting stats as a symlink; set by the initial scan, which knows the entry type from `readdir`. */
	isSymbolicLink?: boolean | undefined;
};

type LockEvent = MergeConstTypes<typeof DirectoryEvent, typeof FileEvent>;

/**
 * Per-root watcher wiring owned by `Watchr`.
 * @internal
 */
export type WatchrConfig = {
	folderPath: Path;
	options: NormalizedWatchrOptions;
	watcher: FSWatcher;
	filePath?: Path;
	initial?: boolean;
	nodeHandler?: NodeEventHandler;
	eventManager?: Closable;
};

type WatchrOptions = {
	persistent?: boolean;
	/**
	 * Whether to watch (and initially scan) nested directories.
	 * Defaults to `true`; `false` limits both the initial scan and live events to direct children of the root.
	 */
	recursive?: boolean;
	ignore?: WatchIgnore;
	/** Whether initial inventory is delivered before startup resolves, bypassing rename correlation. Defaults to false. */
	emitInitial?: boolean;
	/** Callbacks copied at construction and released on close. */
	handlers?: WatchrHandlers;
	/**
	 * Rename correlation timeout in milliseconds. Defaults to 0 (no correlation wait).
	 * Zero matches only unambiguous one-to-one removal/addition pairs within the same completed batch,
	 * with the same inode and kind (file or directory) and different paths. Same-path replacements,
	 * hard-link cases and ambiguous pairs remain unpaired. Pairs split across batches emit separate
	 * removal/addition events, without a later post-hoc rename notification.
	 * Start with 25 ms for timed cross-batch correlation and increase it if your workload needs a longer window.
	 * A positive value opts into timed cross-batch correlation: unmatched removals
	 * are delayed and additions with recently vacated inodes can be held; brand-new inodes are not held.
	 * Changes during a held addition fold into it; a transient addition removed before delivery can be suppressed.
	 * Native notification coalescing and inode reuse limit reliability. Initial inventory bypasses correlation.
	 */
  renameTimeout?: number;
	/**
	 * Timeout in milliseconds for each stat performed while polling live watcher events.
	 * The initial scan is not time-limited (it is bounded only by the watcher's abort signal).
	 * Defaults to 1000.
	 */
	statTimeout?: number;
	/**
	 * Minimum interval in milliseconds between fallback snapshot scans of a watched root.
	 * A fallback scan (a full directory read) runs when the native watcher reports an event without a usable file name;
	 * this bounds how often that can happen under event storms. Defaults to 50.
	 */
	fallbackScanInterval?: number;
	/**
	 * Whether symbolic links are followed. When `true` (the default) a link whose target is a file or directory is
	 * reported under the link's own path with the target's stats and `WatchrStats.isSymbolicLink()` set; symlinked
	 * directories are scanned unless they point at an ancestor. When `false` symlinks are skipped by the initial scan
	 * and ignored by live events.
	 */
	followSymlinks?: boolean;
};

/** Watch options after `Watchr.normalizeWatchOptions()`: defaults applied and the ignore option precompiled. */
type NormalizedWatchrOptions = WatchrOptions & {
	recursive: boolean;
	renameTimeout: number;
	statTimeout: number;
	fallbackScanInterval: number;
	followSymlinks: boolean;
	/** Precompiled form of `ignore`; absent when no ignore option was given. */
	ignoreMatcher?: IgnoreMatcher;
};

export type {
	Closable,
	NodeError,
	NodeErrorCode,
	DirectoryReadOptions,
	FileSystemEvent,
	Callable,
	AsyncCallable,
	Resolver,
	Event,
	StateEvent,
	TargetEventEmitter,
	NodeEventHandler,
	WatchIgnore,
	IgnoreMatcher,
	InodeNumber,
	LockEvent,
	Path,
	Stats,
	StatOptions,
	StateUpdateOptions,
	WatchrEventMap,
	WatchrState,
	WatchrEvent,
	WatchrPathEvent,
	WatchrRenameEvent,
	WatchrAddEvent,
	WatchrAddDirEvent,
	WatchrChangeEvent,
	WatchrUnlinkEvent,
	WatchrUnlinkDirEvent,
	WatchrRenameFileEvent,
	WatchrRenameDirectoryEvent,
	WatchrEventHandler,
	WatchrHandlerOptions,
	WatchrErrorHandler,
	WatchrErrorHandlerOptions,
	WatchrCloseHandler,
	WatchrCloseHandlerOptions,
	WatchrHandlers,
	WatchrOptions,
	NormalizedWatchrOptions,
	Producer
};
