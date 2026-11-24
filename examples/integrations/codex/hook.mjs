import { notifyHook } from '../notify.mjs';

await notifyHook('codex', input => {
  if (input?.hook_event_name !== 'Stop' || input.stop_hook_active) return;
  if (typeof input.session_id !== 'string' || !input.session_id || typeof input.turn_id !== 'string' || !input.turn_id) return;
  return {
    identity: [input.session_id, input.turn_id],
    type: 'agent.run.completed',
    title: 'Codex turn finished',
    body: 'The local Codex agent reached a Stop hook.',
  };
});

// An empty result lets Codex conclude the turn.
console.log('{}');
