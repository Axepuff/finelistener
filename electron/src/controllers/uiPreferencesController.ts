import type { BrowserWindow, IpcMain } from 'electron';
import Store from 'electron-store';
import {
    UI_PREFERENCE_DEFAULTS,
    isUiPreferenceKey,
    isUiPreferenceValue,
    type UiPreferenceKey,
    type UiPreferenceValueMap,
} from '../types/uiPreferences';
import { normalizeTranscriptionSettings } from '../types/transcription';

const uiPreferencesStore = new Store<UiPreferenceValueMap>({
    name: 'ui-preferences',
    defaults: UI_PREFERENCE_DEFAULTS,
});

export const getUiPreferenceValue = <K extends UiPreferenceKey>(key: K): UiPreferenceValueMap[K] => {
    const value = uiPreferencesStore.get(key);
    if (key === 'transcriptionSettings') {
        const normalized = normalizeTranscriptionSettings(value);
        if (normalized && normalized !== value) uiPreferencesStore.set(key, normalized);
        return (normalized ?? UI_PREFERENCE_DEFAULTS.transcriptionSettings) as UiPreferenceValueMap[K];
    }
    return value;
};

export const setUiPreferenceValue = <K extends UiPreferenceKey>(key: K, value: UiPreferenceValueMap[K]): UiPreferenceValueMap[K] => {
    if (!isUiPreferenceValue(key, value)) throw new Error(`Invalid ui preference value for key "${key}"`);
    const stored = key === 'transcriptionSettings' ? normalizeTranscriptionSettings(value)! : value;
    uiPreferencesStore.set(key, stored);
    return uiPreferencesStore.get(key);
};

export function registerUiPreferencesController(ipc: IpcMain, _getMainWindow: () => BrowserWindow | null): void {
    // IPC channel to read a persisted UI preference from electron-store.
    ipc.handle('ui-preferences:get', (_event, key: unknown) => {
        if (!isUiPreferenceKey(key)) {
            throw new Error('Invalid ui preference key');
        }

        return uiPreferencesStore.get(key);
    });

    // IPC channel to persist a validated UI preference value into electron-store.
    ipc.handle('ui-preferences:set', (_event, key: unknown, value: unknown) => {
        if (!isUiPreferenceKey(key)) {
            throw new Error('Invalid ui preference key');
        }
        if (!isUiPreferenceValue(key, value)) {
            throw new Error(`Invalid ui preference value for key "${key}"`);
        }

        uiPreferencesStore.set(key, value);

        return uiPreferencesStore.get(key);
    });
}
