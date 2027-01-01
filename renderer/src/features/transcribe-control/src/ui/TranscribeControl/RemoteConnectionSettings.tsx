import { Button, Group, PasswordInput, Stack, Text, TextInput } from '@mantine/core';
import type { RemoteConnectionTestResult } from 'electron/src/types/transcription';
import { observer } from 'mobx-react-lite';
import React, { useState } from 'react';
import { useAppStore } from 'renderer/src/AppContext';
import { InlineAlert } from 'renderer/src/shared/InlineAlert';
import { getRemoteBaseUrlError, isNonLocalHttpUrl } from '../../model/transcriptionControlStore';

type Props = Record<never, never>;

/** Edits the single saved remote connection without exposing its encrypted key. */
export const RemoteConnectionSettings: React.FC<Props> = observer(() => {
    const store = useAppStore();
    const control = store.transcriptionControl;
    const [apiKeyInput, setApiKeyInput] = useState<string | null>(null);
    const [testResult, setTestResult] = useState<RemoteConnectionTestResult | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const baseUrl = control.remoteBaseUrl.trim();
    const urlError = getRemoteBaseUrlError(baseUrl);
    const disabled = Boolean(store.connectionSettingsBlockReason || store.settingsActionPending);
    const status = control.remoteConnectionStatus;

    const updateBaseUrl = (value: string) => {
        setTestResult(null);
        setActionError(null);
        const result = store.updateTranscriptionSettingsDraft((draft) => draft.setRemoteBaseUrl(value));
        if (!result.ok) setActionError(result.message);
    };

    const updateApiKey = (value: string) => {
        setApiKeyInput(value);
        setTestResult(null);
        setActionError(null);
    };

    const runAction = async (test: boolean) => {
        if (disabled || urlError) return;
        setActionError(null);
        setTestResult(null);
        const key = apiKeyInput ?? undefined;
        if (test) {
            const result = await store.testRemoteConnection(baseUrl, key);
            if (!result.ok) {
                setActionError(result.message);
                return;
            }
            setTestResult(result.value);
            return;
        }

        const result = await store.saveRemoteConnection(baseUrl, key);
        if (!result.ok) {
            setActionError(result.message);
            return;
        }
        setApiKeyInput(null);
    };

    return <Stack gap={12}>
        <TextInput
            label="Base URL"
            description="HTTP(S) inference server, for example http://127.0.0.1:8000"
            placeholder="http://127.0.0.1:8000"
            value={control.remoteBaseUrl}
            onChange={(event) => updateBaseUrl(event.currentTarget.value)}
            disabled={disabled}
            error={urlError ?? undefined}
            aria-description={store.connectionSettingsBlockReason}
        />
        <PasswordInput
            label="Bearer key (optional)"
            description="Leave empty to keep the saved key. Use Remove saved key to delete it."
            placeholder="Bearer key"
            value={apiKeyInput ?? ''}
            onChange={(event) => updateApiKey(event.currentTarget.value)}
            disabled={disabled}
            autoComplete="new-password"
            aria-description={store.connectionSettingsBlockReason}
        />
        <Group gap={8}>
            <Button size="compact-sm" variant="light" disabled={disabled || Boolean(urlError)}
                loading={store.settingsActionPending} onClick={() => { void runAction(true); }}>
                Test connection
            </Button>
            <Button size="compact-sm" variant="default" disabled={disabled || Boolean(urlError)}
                loading={store.settingsActionPending} onClick={() => { void runAction(false); }}>
                Save without testing
            </Button>
            {status?.hasApiKey || apiKeyInput !== null ? (
                <Button size="compact-sm" variant="subtle" disabled={disabled}
                    onClick={() => {
                        setApiKeyInput(null);
                        void store.saveRemoteConnection(baseUrl, '');
                    }}>Remove saved key</Button>
            ) : null}
            {apiKeyInput !== null ? (
                <Button size="compact-sm" variant="subtle" disabled={disabled}
                    onClick={() => {
                        setApiKeyInput(null);
                        setTestResult(null);
                        setActionError(null);
                    }}>Keep saved key</Button>
            ) : null}
        </Group>
        <Text size="xs" c="dimmed">Remote transcription sends the complete prepared WAV audio to this server. Audio leaves this computer.</Text>
        {isNonLocalHttpUrl(baseUrl) ? (
            <InlineAlert severity="warning" title="Unencrypted HTTP">Audio and any Bearer key may be visible on the network. Use HTTPS for a non-local server.</InlineAlert>
        ) : null}
        {status?.encryptionAvailable === false ? (
            <InlineAlert severity="warning" title="Secure key storage unavailable">You can save the server URL, but a Bearer key cannot be stored on this computer.</InlineAlert>
        ) : null}
        {status ? <Text size="xs" c="dimmed" role="status">
            Saved connection: {status.baseUrl}. {status.hasApiKey ? 'A Bearer key is saved.' : 'No Bearer key is saved.'}
        </Text> : null}
        {actionError ? <InlineAlert severity="warning" title="Remote connection action failed">{actionError}</InlineAlert> : null}
        {testResult?.ok ? <Text size="sm" role="status">{testResult.message}</Text> : null}
        {testResult && !testResult.ok ? <InlineAlert severity="warning" title="Connection test failed">{testResult.message}</InlineAlert> : null}
    </Stack>;
});
