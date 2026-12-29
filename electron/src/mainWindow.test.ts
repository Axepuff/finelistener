import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';

interface FrameDetails {
    isMainFrame: boolean;
}

type Check = (sender: object, permission: string, origin: string, details: FrameDetails) => boolean;
type Request = (sender: object, permission: string, callback: (allowed: boolean) => void, details: FrameDetails) => void;

class TestWindow extends EventEmitter {
    static getAllWindows = () => [];
    webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: vi.fn<(handler: (details: { url: string }) => object) => void>(),
        session: {
            setPermissionCheckHandler: vi.fn<(handler: Check) => void>(),
            setPermissionRequestHandler: vi.fn<(handler: Request) => void>(),
        },
    });
    loadFile = vi.fn().mockResolvedValue(undefined);
    loadURL = vi.fn().mockResolvedValue(undefined);
}

vi.mock('./controllers/ipc', () => ({ registerIpcHandlers: vi.fn() }));
vi.mock('./services/AudioPreprocessor', () => ({ cleanupAudioTempDirs: vi.fn() }));

it.each([true, false])('protects initial and recreated workspaces before loading (packaged: %s)', async (isPackaged) => {
    vi.resetModules();
    const app = Object.assign(new EventEmitter(), {
        isPackaged,
        whenReady: () => Promise.resolve(),
        requestSingleInstanceLock: () => true,
        quit: vi.fn(),
    });
    const windows: TestWindow[] = [];
    const openExternal = vi.fn().mockResolvedValue(undefined);
    vi.doMock('electron', () => ({
        app,
        BrowserWindow: class extends TestWindow {
            constructor() {
                super();
                windows.push(this);
            }
        },
        shell: { openExternal },
        screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1200, height: 900 } }) },
        protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
    }));

    await import('../main.js');
    expect(windows).toHaveLength(1);
    windows[0].emit('closed');
    app.emit('activate');
    expect(windows).toHaveLength(2);
    for (const window of windows) {
        const load = isPackaged ? window.loadFile : window.loadURL;
        expect(load).toHaveBeenCalledOnce();
        const contents = window.webContents;
        const { setPermissionCheckHandler, setPermissionRequestHandler } = contents.session;
        expect(contents.setWindowOpenHandler).toHaveBeenCalledBefore(load);
        expect(setPermissionCheckHandler).toHaveBeenCalledBefore(load);
        expect(setPermissionRequestHandler).toHaveBeenCalledBefore(load);

        const preventDefault = vi.fn();
        contents.emit('will-navigate', { preventDefault });
        expect(preventDefault).toHaveBeenCalledOnce();

        const [check] = setPermissionCheckHandler.mock.calls[0];
        const [request] = setPermissionRequestHandler.mock.calls[0];
        for (const [permission, isMainFrame, allowed] of [
            ['clipboard-sanitized-write', true, true],
            ['clipboard-sanitized-write', false, false],
            ['clipboard-read', true, false],
            ['media', true, false],
            ['openExternal', true, false],
        ] as const) {
            expect(check(contents, permission, '', { isMainFrame })).toBe(allowed);
            const callback = vi.fn();
            request(contents, permission, callback, { isMainFrame });
            expect(callback).toHaveBeenCalledWith(allowed);
        }

        const [open] = contents.setWindowOpenHandler.mock.calls[0];
        openExternal.mockClear();
        for (const url of ['invalid', 'file:///test', 'obsidian://open', 'javascript:void(0)', 'http://example.org']) {
            expect(open({ url })).toEqual({ action: 'deny' });
        }
        expect(openExternal).not.toHaveBeenCalled();
        const error = new Error('Browser unavailable');
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        openExternal.mockRejectedValueOnce(error);
        expect(open({ url: 'https://example.org' })).toEqual({ action: 'deny' });
        expect(openExternal).toHaveBeenCalledWith('https://example.org/');
        await Promise.resolve();
        expect(log).toHaveBeenCalledWith('Failed to open external link', error);
        log.mockRestore();
    }
});
