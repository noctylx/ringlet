import { notifyHook } from '../notify.mjs';

await notifyHook('claude-code', input => {
  if (typeof input?.session_id !== 'string' || !input.session_id) return;
  const { hook_event_name: event, session_id: session } = input;
  if (event === 'Stop' && !input.stop_hook_active) {
    return {
      identity: [event, session, input.turn_id ?? process.env.RINGLET_RUN_ID ?? input.last_assistant_message ?? ''],
      type: 'agent.run.completed',
      title: 'Claude Code turn finished',
      body: 'The local Claude Code agent reached a Stop hook.',
    };
  }
  if (event === 'Notification') {
    return {
      identity: [event, session, input.notification_type, input.message],
      type: 'agent.notification',
      title: 'Claude Code notification',
      body: 'The local Claude Code agent raised a notification.',
    };
  }
});
