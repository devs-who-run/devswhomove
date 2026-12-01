import { Component, CUSTOM_ELEMENTS_SCHEMA, DOCUMENT, inject, type OnInit } from '@angular/core';

/** ElevenLabs conversational agent shown to signed-in members. */
export const VOICE_AGENT_ID = 'agent_6301m8sr4b26e329ps941bv2bw93';
const WIDGET_SCRIPT = 'https://elevenlabs.io/convai-widget/index.js';

@Component({
  selector: 'app-voice-agent',
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<elevenlabs-convai [attr.agent-id]="agentId"></elevenlabs-convai>`,
})
export class VoiceAgent implements OnInit {
  private readonly document = inject(DOCUMENT);
  readonly agentId = VOICE_AGENT_ID;

  /** Load the widget script once, and only after someone signs in. */
  ngOnInit(): void {
    if (this.document.querySelector(`script[src="${WIDGET_SCRIPT}"]`)) return;
    const script = this.document.createElement('script');
    script.src = WIDGET_SCRIPT;
    script.async = true;
    script.type = 'text/javascript';
    this.document.body.appendChild(script);
  }
}
