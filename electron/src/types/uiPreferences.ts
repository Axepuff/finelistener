import { isUserSummaryPresets, type SummaryPromptPreset } from './summaryPresets';
import { DEFAULT_TRANSCRIPTION_SETTINGS, normalizeTranscriptionSettings, type TranscriptionSettings } from './transcription';

export const UI_PREFERENCE_KEYS = [
    'homeSidebarWidth', 'homeRightSidebarWidth', 'recordingSystemDevice', 'recordingMicrophoneDevice',
    'recordingRecoveryWarningDays', 'recordingRecoveryQuotaBytes', 'recordingDerivedCacheBudgetBytes',
    'transcriptDuplicateFilterEnabled', 'transcribeWhenRecordingStops',
    'speakerLabelsEnabled', 'speakerCompute', 'summaryPromptPresets', 'transcriptionSettings',
] as const;

export type UiPreferenceKey = (typeof UI_PREFERENCE_KEYS)[number];

export interface UiPreferenceValueMap {
    recordingSystemDevice: string | null;
    recordingMicrophoneDevice: string | null;
    homeSidebarWidth: number;
    homeRightSidebarWidth: number;
    recordingRecoveryWarningDays: number;
    recordingRecoveryQuotaBytes: number;
    recordingDerivedCacheBudgetBytes: number;
    transcriptDuplicateFilterEnabled: boolean;
    transcribeWhenRecordingStops: boolean;
    speakerLabelsEnabled: boolean;
    speakerCompute: 'auto' | 'cpu' | 'gpu';
    summaryPromptPresets: SummaryPromptPreset[];
    transcriptionSettings: TranscriptionSettings;
}

export const UI_PREFERENCE_DEFAULTS: UiPreferenceValueMap = {
    recordingSystemDevice: '',
    recordingMicrophoneDevice: '',
    homeSidebarWidth: 420,
    homeRightSidebarWidth: 360,
    recordingRecoveryWarningDays: 14,
    recordingRecoveryQuotaBytes: 2 * 1024 * 1024 * 1024,
    recordingDerivedCacheBudgetBytes: 1024 * 1024 * 1024,
    transcriptDuplicateFilterEnabled: true,
    transcribeWhenRecordingStops: false,
    speakerLabelsEnabled: true,
    speakerCompute: 'auto',
    summaryPromptPresets: [],
    transcriptionSettings: DEFAULT_TRANSCRIPTION_SETTINGS,
};

export const isUiPreferenceKey = (value: unknown): value is UiPreferenceKey => {
    return typeof value === 'string' && (UI_PREFERENCE_KEYS as readonly string[]).includes(value);
};

export const isUiPreferenceValue = <K extends UiPreferenceKey>(
    key: K,
    value: unknown,
): value is UiPreferenceValueMap[K] => {
    if (key === 'homeSidebarWidth' || key === 'homeRightSidebarWidth'
        || key === 'recordingRecoveryWarningDays' || key === 'recordingRecoveryQuotaBytes'
        || key === 'recordingDerivedCacheBudgetBytes') {
        return typeof value === 'number' && Number.isFinite(value) && value > 0;
    }

    if (key === 'recordingSystemDevice' || key === 'recordingMicrophoneDevice') {
        return value === null || typeof value === 'string';
    }

    if (key === 'transcriptDuplicateFilterEnabled' || key === 'speakerLabelsEnabled' || key === 'transcribeWhenRecordingStops') return typeof value === 'boolean';
    if (key === 'speakerCompute') return value === 'auto' || value === 'cpu' || value === 'gpu';
    if (key === 'summaryPromptPresets') return isUserSummaryPresets(value);
    if (key === 'transcriptionSettings') return normalizeTranscriptionSettings(value) !== null;

    return false;
};
