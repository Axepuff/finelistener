import { Box, Button, Divider, Group, Loader, Text } from '@mantine/core';
import { IconPlayerStopFilled, IconUpload } from '@tabler/icons-react';
import { formatRecordingClock, useSystemAudioRecorder } from '@~/recorder';
import { observer } from 'mobx-react-lite';
import React, { useLayoutEffect, useRef } from 'react';
import { useAppStore } from 'renderer/src/AppContext';
import appIcon from 'renderer/src/icon.svg';
import { SHELL_SIZES } from '../model/shellSizes';
import './TitleBar.css';

// Room for the macOS traffic-light buttons drawn over the hidden-inset title bar.
const MAC_WINDOW_CONTROLS_INSET = 84;

const languageLabel = (language: string) => {
    if (language === 'auto') return 'Auto';
    try {
        return new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ?? language;
    } catch {
        return language;
    }
};

const RecordingDot: React.FC = () => (
    <Box component="span" style={{ width: 10, height: 10, borderRadius: '50%', background: 'var(--brand-color-error)' }} />
);

export const TitleBar: React.FC = observer(() => {
    const store = useAppStore();
    const session = store.workspace.activeSession;
    const { controls: recorder } = useSystemAudioRecorder();
    const stopButton = useRef<HTMLButtonElement>(null);
    const isRecording = store.recordingInProgress;
    const isAnalyzing = store.operations.kind === 'analyzing-speakers';
    const lockReason = store.operationBlockReason;
    const importReason = store.operations.kind === 'recording' ? 'Stop recording to import audio.' : lockReason;
    const recordingLabel = store.operations.kind === 'processing-recording' ? 'Saving recording…' :
        recorder.isRecordingActive ? `Recording ${formatRecordingClock(recorder.recordingDurationMs)}` : 'Starting recording…';
    const isTranscribing = store.operations.kind === 'transcribing';
    const progress = store.transcription.reportedProgress;
    const transcriptionLabel = store.transcription.recognitionStarted ?
        `Transcribing…${progress === null ? '' : ` ${Math.round(progress)}%`}` : 'Preparing audio…';

    useLayoutEffect(() => {
        if (recorder.canStopRecording && document.activeElement === document.body) stopButton.current?.focus();
    }, [recorder.canStopRecording]);

    const handleImport = async () => {
        const result = await store.importAudio();

        if (!result.ok) {
            store.activityLog.appendEvent(result.message);
        }
    };

    return (
        <Group
            component="header"
            className="workspace-title-bar"
            gap={12}
            wrap="nowrap"
            h={SHELL_SIZES.titleBarHeight}
            pr={16}
            pl={store.runtimePlatform === 'darwin' ? MAC_WINDOW_CONTROLS_INSET : 16}
            style={{
                flex: `0 0 ${SHELL_SIZES.titleBarHeight}px`,
                background: 'var(--brand-color-bg-container)',
                borderBottom: 'var(--brand-line-width) solid var(--brand-color-border)',
            }}
        >
            <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
                <img src={appIcon} width={22} height={22} alt="" draggable={false} />
                <Text size="sm" fw={600}>{'FineListener'}</Text>
            </Group>
            {session || isRecording ? (
                <>
                    <Divider orientation="vertical" my={16} />
                    <Group className="workspace-title-bar__session" gap={8} wrap="nowrap">
                        {session && !isRecording ? <Text size="sm" fw={600} truncate="end" title={session.title}>{session.title}</Text> : null}
                        {isRecording || isTranscribing || isAnalyzing ? (
                            <Box component="span" role="status" className="workspace-title-bar__status" data-recording={isRecording || undefined}>
                                {isRecording ? <RecordingDot /> : <Loader size={12} />}
                                {isRecording ? recordingLabel : isAnalyzing ? 'Identifying speakers…' : transcriptionLabel}
                            </Box>
                        ) : session ? (
                            <>
                                <Box component="span" className="workspace-title-bar__language">
                                    {languageLabel(session.transcription?.language ?? 'auto')}
                                </Box>
                                <Text className="workspace-title-bar__saved" size="xs" c="var(--brand-color-text-secondary)">
                                    {`Saved · ${new Date(session.updatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}`}
                                </Text>
                            </>
                        ) : null}
                    </Group>
                </>
            ) : null}
            {!session && !isRecording ? <Box style={{ flex: 1 }} /> : null}
            <Button
                variant="default"
                leftSection={<IconUpload size={16} />}
                onClick={() => void handleImport()}
                disabled={store.operations.isBusy}
                title={importReason}
                aria-description={importReason}
                style={{ flexShrink: 0 }}
            >
                {'Import audio'}
            </Button>
            {isRecording || recorder.isRecordingActive ? (
                <Button
                    leftSection={<IconPlayerStopFilled size={12} color="var(--brand-color-error)" />}
                    ref={stopButton}
                    onClick={recorder.onStopRecording}
                    disabled={!recorder.canStopRecording}
                    title={!recorder.canStopRecording ? recordingLabel : undefined}
                    aria-description={!recorder.canStopRecording ? recordingLabel : undefined}
                    style={{ flexShrink: 0 }}
                >
                    {'Stop recording'}
                </Button>
            ) : (
                <Button
                    leftSection={<RecordingDot />}
                    onClick={recorder.onStartRecording}
                    disabled={!recorder.canStartRecording}
                    title={lockReason}
                    aria-description={lockReason}
                    style={{ flexShrink: 0 }}
                >
                    {'Start recording'}
                </Button>
            )}
        </Group>
    );
});
