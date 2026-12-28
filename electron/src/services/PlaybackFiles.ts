import { createReadStream, type ReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { playbackUrl } from '../types/playback';
import { getFileByteRange } from '../utils/fileByteRange';

interface PlaybackRead {
    filePath: string;
    stop: AbortController;
    closed: Promise<void>;
}

interface PlaybackResource {
    directory: string;
    filePath: string;
    resolve: (filePath: string) => Promise<string>;
}

const isInside = (directory: string, filePath: string): boolean => {
    const relative = path.relative(directory, filePath);
    return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

export class PlaybackFiles {
    private readonly resources = new Map<string, PlaybackResource>();
    private readonly reads = new Set<PlaybackRead>();
    private readonly unconfirmedClosures = new Set<string>();
    private readonly blockedDirectories = new Set<string>();

    public authorize(directory: string, resolve: PlaybackResource['resolve'], original: string, optimized?: string): void {
        const id = path.basename(directory);
        this.resources.set(playbackUrl(id, 'original'), { directory, filePath: original, resolve });
        const optimizedUrl = playbackUrl(id, 'optimized');
        if (optimized) this.resources.set(optimizedUrl, { directory, filePath: optimized, resolve });
        else this.resources.delete(optimizedUrl);
    }

    public async handle(request: Request): Promise<Response> {
        if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
        // Only URLs issued for opened sessions can resolve to files. Never interpret a request path as a native path.
        const resource = this.resources.get(request.url);
        if (!resource) return new Response(null, { status: 404 });
        if (this.blockedDirectories.has(resource.directory)) return new Response(null, { status: 409 });
        try {
            const filePath = await resource.resolve(resource.filePath);
            if (this.resources.get(request.url)?.filePath !== filePath) return new Response(null, { status: 404 });
            return await this.serve(filePath, request);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Failed to serve session audio', error);
            return new Response(null, { status: 404 });
        }
    }

    public async serve(filePath: string, request: Request): Promise<Response> {
        if (Array.from(this.blockedDirectories).some((directory) => isInside(directory, filePath))) {
            return new Response(null, { status: 409 });
        }

        const closed = Promise.withResolvers<void>();
        const read = { filePath, stop: new AbortController(), closed: closed.promise };
        this.reads.add(read);
        const signal = AbortSignal.any([read.stop.signal, request.signal]);
        const finish = () => {
            this.reads.delete(read);
            closed.resolve();
        };
        let stream: ReadStream | undefined;

        try {
            const file = await stat(filePath);
            signal.throwIfAborted();
            if (!file.isFile()) return new Response(null, { status: 404 });
            const rangeHeader = request.headers.get('Range');
            const range = rangeHeader ? getFileByteRange(rangeHeader, file.size) : null;
            const headers = new Headers({ 'Accept-Ranges': 'bytes', 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
            if (rangeHeader && !range) {
                headers.set('Content-Range', `bytes */${file.size}`);
                return new Response(null, { status: 416, headers });
            }
            if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
            headers.set('Content-Length', String(range ? range.end - range.start + 1 : file.size));
            const status = range ? 206 : 200;
            if (request.method === 'HEAD') return new Response(null, { status, headers });

            stream = createReadStream(filePath, { ...range, signal });
            stream.on('error', (error: NodeJS.ErrnoException) => {
                if (error.syscall === 'close') {
                    // The player can detach before delete IPC. Keep the failure after the stream ends.
                    this.unconfirmedClosures.add(filePath);
                    console.error('Failed to close the playback file', error);
                }
            });
            // The close event follows descriptor release, including when a read was in flight.
            stream.once('close', finish);
            const body = Readable.toWeb(stream, {
                strategy: { highWaterMark: stream.readableHighWaterMark, size: (chunk: Buffer) => chunk.byteLength },
            });
            // Node and DOM declare the same Web Stream with different reader result types.
            return new Response(body as unknown as ReadableStream<Uint8Array>, { status, headers });
        } catch (error) {
            stream?.destroy();
            if (signal.aborted) return new Response(null, { status: 409 });
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Response(null, { status: 404 });
            throw error;
        } finally {
            if (!stream) finish();
        }
    }

    public async withFilesReleased(directory: string, action: () => Promise<void>): Promise<void> {
        if (this.blockedDirectories.has(directory)) throw new Error('Session playback is already being released.');
        this.blockedDirectories.add(directory);
        try {
            const reads = Array.from(this.reads).filter(({ filePath }) => isInside(directory, filePath));
            for (const read of reads) read.stop.abort();
            await Promise.all(reads.map((read) => read.closed));
            if (Array.from(this.unconfirmedClosures).some((filePath) => isInside(directory, filePath))) {
                throw new Error('Playback file could not be released.');
            }
            await action();
            this.resources.delete(playbackUrl(path.basename(directory), 'original'));
            this.resources.delete(playbackUrl(path.basename(directory), 'optimized'));
        } finally {
            this.blockedDirectories.delete(directory);
        }
    }
}
