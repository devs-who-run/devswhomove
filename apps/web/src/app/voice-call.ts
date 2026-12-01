import { Injectable, computed, signal } from '@angular/core';
import type { VoiceConversation } from '@elevenlabs/client';

/** ElevenLabs conversational agent that helps signed-in members plan their moves. */
export const VOICE_AGENT_ID = 'agent_6301m8sr4b26e329ps941bv2bw93';

export type VoiceCallState = 'idle' | 'connecting' | 'listening' | 'speaking';

/** One voice conversation at a time with the planning agent. */
@Injectable({ providedIn: 'root' })
export class VoiceCall {
  private conversation: VoiceConversation | null = null;
  readonly state = signal<VoiceCallState>('idle');
  readonly error = signal('');
  readonly active = computed(() => this.state() !== 'idle');
  readonly status = computed(
    () =>
      ({
        idle: '',
        connecting: 'Connecting to your planning coach…',
        listening: 'Listening',
        speaking: 'Coach is speaking',
      })[this.state()],
  );

  async toggle(): Promise<void> {
    if (this.state() === 'connecting') return;
    if (this.conversation) return this.end();
    this.error.set('');
    this.state.set('connecting');
    try {
      // Ask in the click itself so the browser shows its prompt, and fail clearly if blocked.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      // Loaded on demand: the SDK is only needed once someone starts a call.
      const { VoiceConversation } = await import('@elevenlabs/client');
      const conversation = await VoiceConversation.startSession({
        agentId: VOICE_AGENT_ID,
        connectionType: 'websocket',
        onModeChange: ({ mode }) => {
          if (this.conversation) this.state.set(mode);
        },
        onDisconnect: () => this.reset(),
        onError: (message) => this.error.set(message || 'The call dropped. Try again.'),
      });
      // The call was ended (e.g. the user left the profile) while it was still connecting.
      if (this.state() !== 'connecting') return void (await conversation.endSession());
      this.conversation = conversation;
      this.state.set('listening');
    } catch (error) {
      this.reset();
      this.error.set(
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Allow microphone access to plan your moves.'
          : 'Couldn’t reach your planning coach. Try again.',
      );
    }
  }

  async end(): Promise<void> {
    const conversation = this.conversation;
    this.reset();
    await conversation?.endSession();
  }

  private reset(): void {
    this.conversation = null;
    this.state.set('idle');
  }
}
