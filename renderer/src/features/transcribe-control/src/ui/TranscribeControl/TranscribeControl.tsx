import { TranscriptionError } from './TranscriptionError';
import { InlineAlert } from 'renderer/src/shared/InlineAlert';
import { Box, Button, Checkbox, Group, Loader, Progress, Select, Stack, Switch, Text } from '@mantine/core';
import { observer } from 'mobx-react-lite';
import React, { useCallback, useState } from 'react';
import { useAppStore } from '../../../../../AppContext';
import { AudioSourceBar } from '../AudioSourceBar/AudioSourceBar';
import { TranscribeAdvancedSettings } from '../TranscribeAdvancedSettings/TranscribeAdvancedSettings';
import { TranscriptionProgress } from './TranscriptionProgress';
import { RecordingSettings } from './RecordingSettings';
import { RemoteConnectionSettings } from './RemoteConnectionSettings';
import './Settings.css';
import { WhisperModelSelect } from '../WhisperModelSelect/WhisperModelSelect';

const LANGS = [
    { code: 'auto', label: 'Auto' },
    { code: 'en', label: 'English' },
    { code: 'ru', label: 'Russian' },
    { code: 'es', label: 'Spanish' },
    { code: 'de', label: 'German' },
    { code: 'fr', label: 'French' },
];

const langData = LANGS.map(({ code, label }) => ({ value: code, label }));

const TranscribeControl: React.FC = observer(() => {
    const store = useAppStore();
    const control = store.transcriptionControl;
    const [isCustomModelImporting, setIsCustomModelImporting] = useState(false);
    const {
        activeLanguage: lang,
        model,
        useCustomModelFile,
        customModelFile,
        activeMaxContext: maxContext,
        activeMaxLen: maxLen,
        activeSplitOnWord: splitOnWord,
        activeUseVad: useVad,
        activeMicrophoneGateEnabled: microphoneGateEnabled,
    } = control;

    const appendLog = useCallback((message: string) => {
        store.activityLog.appendEvent(message);
    }, [store]);

    const updateSettings = useCallback((update: (draft: typeof control) => void) => {
        void store.updateTranscriptionSettings(update).then((result) => {
            if (!result.ok) appendLog(result.message);
        });
    }, [appendLog, store]);

    const handleImportCustomModel = async () => {
        if (isCustomModelImporting) return;
        setIsCustomModelImporting(true);
        try {
            const result = await store.whisperModels.importCustomModel();
            if (!result.ok) {
                appendLog(result.message);
            } else if (result.value) {
                const imported = result.value;
                const saved = await store.updateTranscriptionSettings((draft) => {
                    draft.setCustomModelFile(imported);
                    draft.setUseCustomModelFile(true);
                });
                if (!saved.ok) appendLog(saved.message);
                appendLog(`Imported model file: ${result.value.fileName}`);
            }
        } finally {
            setIsCustomModelImporting(false);
        }
    };

    const handlePrepareSpeakerComponent = async () => {
        const result = await store.prepareSpeakerAssets();
        if (!result.ok) appendLog(result.message);
    };

    const handleCancelSpeakerPreparation = async () => {
        const result = await store.stopSpeakerAnalysis();
        if (!result.ok) appendLog(result.message);
    };

    const showProgress = store.operations.kind === 'transcribing' || store.operations.kind === 'analyzing-speakers';
    const hasSystemAudio = store.workspace.activeSession?.sourceKind === 'imported'
        || store.workspace.activeSession?.tracks?.some((track) => track.source === 'system');
    const preparingSpeakerAssets = store.operations.kind === 'preparing-speaker-assets';
    const hasTranscript = Boolean(store.transcription.savedTranscript?.segments.length);
    const canPrepareSpeakerComponent = hasSystemAudio && !store.speakers.componentReady
        && (preparingSpeakerAssets || store.speakers.enabled || (hasTranscript && store.speakers.status === 'error'));

    if (showProgress) return <TranscriptionProgress />;

    return (
        <Box className="settings-panel">
            <AudioSourceBar />
            <Stack gap={20} className="settings-panel__scroll">
                <Text component="h2" size="lg" fw={600} m={0}>Settings</Text>
                {store.recordingInProgress ? <Text size="xs" c="dimmed">These settings apply to the next transcription.</Text> : null}
                <RecordingSettings />
                <Select
                    w="100%"
                    label="API type"
                    data={[{ value: 'whisper-cpp', label: 'whisper.cpp' }]}
                    value={control.apiType}
                    disabled={Boolean(store.connectionSettingsBlockReason)}
                    onChange={(value) => {
                        if (value !== 'whisper-cpp') return;
                        updateSettings((draft) => draft.setApiType(value));
                    }}
                />
                <Select
                    w="100%"
                    label="Transcription mode"
                    data={[{ value: 'local', label: 'Local' }, { value: 'remote', label: 'Remote' }]}
                    value={control.mode}
                    disabled={Boolean(store.connectionSettingsBlockReason)}
                    aria-description={store.connectionSettingsBlockReason}
                    onChange={(value) => {
                        if (value !== 'local' && value !== 'remote') return;
                        void store.setTranscriptionMode(value).then((result) => {
                            if (!result.ok) appendLog(result.message);
                        });
                    }}
                />
                <Select
                    w="100%"
                    label="Language"
                    data={langData}
                    value={lang}
                    disabled={Boolean(store.transcriptionSettingsBlockReason)}
                    onChange={(value) => {
                        if (!value) return;
                        updateSettings((draft) => draft.setActiveLanguage(value));
                    }}
                />

                {control.mode === 'local' ? <>
                    <WhisperModelSelect
                        value={useCustomModelFile ? null : model}
                        disabled={Boolean(store.transcriptionSettingsBlockReason)}
                        onChange={(value) => updateSettings((draft) => {
                            draft.setModel(value);
                            draft.setUseCustomModelFile(false);
                        })}
                    />

                    <Stack gap={8}>
                        <Button variant="subtle" className="settings-link" size="compact-xs" onClick={() => { void handleImportCustomModel(); }} disabled={isCustomModelImporting || Boolean(store.transcriptionSettingsBlockReason)}>
                            Use a local model file instead
                        </Button>
                        {useCustomModelFile ? (
                            <Group gap={8} align="center">
                                <Button
                                    variant="outline"
                                    onClick={handleImportCustomModel}
                                    disabled={isCustomModelImporting || Boolean(store.transcriptionSettingsBlockReason)}
                                >
                                    {'Choose file...'}
                                </Button>
                                <Text
                                    size="xs"
                                    c={customModelFile ? 'dimmed' : 'red'}
                                    style={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}
                                >
                                    {customModelFile?.fileName ?? 'No file selected'}
                                </Text>
                                {customModelFile ? (
                                    <Button
                                        variant="subtle"
                                        onClick={() => updateSettings((draft) => draft.setCustomModelFile(null))}
                                        disabled={isCustomModelImporting || Boolean(store.transcriptionSettingsBlockReason)}
                                    >
                                        {'Clear'}
                                    </Button>
                                ) : null}
                            </Group>
                        ) : null}
                    </Stack>
                </> : <RemoteConnectionSettings />}

                <Switch
                    checked={store.speakers.enabled}
                    disabled={store.operations.isBusy && !store.recordingInProgress}
                    onChange={(event) => { void store.speakers.setEnabled(event.currentTarget.checked); }}
                    label="Identify speakers"
                    description="Runs after transcription. The transcript is saved first."
                    className="settings-speakers"
                />
                {store.speakers.enabled ? (
                    <Select label="Speaker analysis device" data={store.speakers.computeOptions}
                        value={store.speakers.compute} onChange={(value) => { void store.speakers.setCompute(value); }}
                        disabled={store.operations.isBusy && !store.recordingInProgress}
                        description="Nemotron 3 counts speakers automatically. Auto uses CPU when no GPU is available." />
                ) : null}
                {hasTranscript && store.speakers.status === 'cancelled' ? (
                    <Text size="xs" c="dimmed" role="status">Identify speakers · Skipped. You can run speaker analysis from Speakers.</Text>
                ) : null}
                {store.speakers.enabled && hasSystemAudio && store.speakers.compute === 'gpu' && store.speakers.assets?.gpuAvailable === false ? (
                    <InlineAlert severity="warning" title="GPU unavailable" actions={<Button size="compact-sm" disabled={store.operations.isBusy} onClick={() => { void store.speakers.setCompute('cpu'); }}>Select CPU</Button>}>Select CPU or update your graphics driver.</InlineAlert>
                ) : null}
                {canPrepareSpeakerComponent ? (
                    <Stack gap={6}>
                        <Text size="xs" c="dimmed">Nemotron 3 runs locally. Its component is downloaded on first use; recognition is saved first.</Text>
                        {store.speakers.assets?.downloadBytes ? <Text size="xs">Download size: {(store.speakers.assets.downloadBytes / 1_000_000).toFixed(0)} MB</Text> : <Text size="xs">The release component is unavailable in this build.</Text>}
                        <Group gap={8}>
                            <Button size="compact-sm" variant="light" disabled={store.operations.isBusy} title={store.operationBlockReason} aria-description={store.operationBlockReason} onClick={() => { void handlePrepareSpeakerComponent(); }}>
                                Prepare speaker component
                            </Button>
                            {preparingSpeakerAssets ? (
                                <Button size="compact-sm" variant="default" onClick={() => { void handleCancelSpeakerPreparation(); }}>
                                    {hasTranscript ? 'Skip speakers' : 'Cancel'}
                                </Button>
                            ) : null}
                        </Group>
                        {preparingSpeakerAssets ? (
                            <Group gap={8} wrap="nowrap" role="status">
                                <Text size="xs">{store.speakers.phase === 'downloading' ? 'Downloading speaker component' : 'Preparing speaker component'}</Text>
                                {store.speakers.phase === 'downloading' && store.speakers.totalBytes > 0 ? (
                                    <Progress value={100 * store.speakers.downloadedBytes / store.speakers.totalBytes} size="sm" style={{ flex: 1 }} />
                                ) : <Loader size="xs" />}
                            </Group>
                        ) : null}
                        {store.speakers.status === 'error' && store.speakers.errorMessage ? (
                            <InlineAlert title="Component preparation failed" actions={<Group gap={6}>
                                <Button size="compact-sm" disabled={store.operations.isBusy} onClick={() => { void handlePrepareSpeakerComponent(); }}>Retry download</Button>
                                {hasTranscript ? <Button size="compact-sm" variant="default" disabled={store.operations.isBusy} onClick={() => store.speakers.cancel()}>Skip speakers</Button> : null}
                            </Group>}>{store.speakers.errorMessage}</InlineAlert>
                        ) : null}
                    </Stack>
                ) : null}
                <TranscribeAdvancedSettings
                    maxContext={maxContext}
                    onChangeMaxContext={(value) => updateSettings((draft) => draft.setActiveMaxContext(value))}
                    maxLen={maxLen}
                    onChangeMaxLen={(value) => updateSettings((draft) => draft.setActiveMaxLen(value))}
                    splitOnWord={splitOnWord}
                    onChangeSplitOnWord={(value) => updateSettings((draft) => draft.setActiveSplitOnWord(value))}
                    useVad={useVad}
                    onChangeUseVad={(value) => updateSettings((draft) => draft.setActiveUseVad(value))}
                    microphoneGateEnabled={microphoneGateEnabled}
                    onChangeMicrophoneGateEnabled={(value) => updateSettings((draft) => draft.setActiveMicrophoneGateEnabled(value))}
                />
                <TranscriptionError />
            </Stack>
            {store.operations.kind === 'recording' ? (
                <Box className="settings-panel__footer">
                    <Checkbox label="Transcribe when recording stops"
                        checked={store.recording.transcribeWhenRecordingStops}
                        onChange={(event) => void store.recording.setTranscribeWhenRecordingStops(event.currentTarget.checked)} />
                </Box>
            ) : null}
        </Box>
    );
});

export { TranscribeControl };
