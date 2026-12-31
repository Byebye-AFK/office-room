// Every number the design doc calls a "setting" lives here.
export const DEFAULTS = {
  desks: 6,
  agentBudgetUsd: 2, // per agent, per day
  dailyCapUsd: 10, // whole office, per day
  sliceUsd: 0.5, // set aside per agent at a time; topped up while the caps allow
  hitsToKnockout: 3, // two whacks boost, the third knocks out
  boostMs: 5 * 60 * 1000,
  managerModel: 'opus',
  deskModel: 'sonnet',
  baseEffort: 'medium',
};

export const EFFORT_STEPS = ['low', 'medium', 'high', 'xhigh'];

export const MANAGER_NAMES = ['Morgan', 'Sofia', 'Dante', 'Ingrid'];
export const DESK_NAMES = [
  'Ada', 'Bo', 'Cleo', 'Dean', 'Esme', 'Finn', 'Grace', 'Hugo', 'Iris', 'Jude',
  'Kai', 'Lena', 'Milo', 'Naomi', 'Otto', 'Paige', 'Quinn', 'Remy', 'Sadie', 'Theo',
];

export const WEAPONS = {
  bat: { label: 'Bat', maxTargets: 1, damage: 1 },
  hammer: { label: 'Hammer', maxTargets: Infinity, damage: Infinity },
  gun: { label: 'Gun', maxTargets: 1, damage: Infinity },
};
