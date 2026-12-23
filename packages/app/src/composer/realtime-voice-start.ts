export interface RealtimeVoiceStarter {
  startVoice: (serverId: string, agentId: string) => Promise<unknown>;
}

export interface StartRealtimeVoiceIfAvailableArgs {
  voice: RealtimeVoiceStarter;
  serverId: string;
  agentId: string;
  unavailableMessage?: string | null;
  logPrefix: string;
  formatError: (error: unknown) => string | null | undefined;
  onErrorToast: (message: string) => void;
  beforeStart?: () => void;
}

/**
 * Starts realtime voice when the host advertises it as available; when disabled in Settings,
 * notifies the owner via toast without throwing or emitting a console.error.
 */
export function startRealtimeVoiceIfAvailable(args: StartRealtimeVoiceIfAvailableArgs): boolean {
  const {
    voice,
    serverId,
    agentId,
    unavailableMessage,
    logPrefix,
    formatError,
    onErrorToast,
    beforeStart,
  } = args;
  const trimmedUnavailable = unavailableMessage?.trim();
  if (trimmedUnavailable) {
    onErrorToast(trimmedUnavailable);
    return false;
  }
  beforeStart?.();
  void voice.startVoice(serverId, agentId).catch((error) => {
    console.error(logPrefix, error);
    const message = formatError(error);
    if (message && message.trim().length > 0) {
      onErrorToast(message);
    }
  });
  return true;
}
