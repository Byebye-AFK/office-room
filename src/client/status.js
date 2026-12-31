const LABELS = {
  idle: 'Ready', working: 'Working', approval: 'Needs your OK', waiting: 'Waiting for a boss',
  done: 'Finished', down: 'Knocked out', broke: 'Out of budget', paused: 'Office paused',
};
const COLORS = {
  idle: '#8fa3b8', working: '#38b26b', approval: '#ff8a1f', waiting: '#b48be0',
  done: '#3fa7e0', down: '#e4472b', broke: '#f2c500', paused: '#f2c500',
};

export function statusLabel(agent) {
  if (agent.status === 'done' && agent.merged) return 'Finished and merged';
  if (agent.status === 'idle' && agent.interrupted) return 'Paused mid-task';
  return LABELS[agent.status] ?? agent.status;
}
export const statusColor = (agent) => COLORS[agent.status] ?? '#8fa3b8';
