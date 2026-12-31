// First-class slash command catalog for Motion Studio's built-in harness & UI.
// Commands are deterministic client/runtime actions (or structured prompts)
// modeled on OpenCode's composer command palette UX.

export const SLASH_COMMANDS = [
  { name: 'plan', description: 'Switch session to read-only Plan mode', kind: 'mode', value: 'plan' },
  { name: 'build', description: 'Switch session to executable Build mode', kind: 'mode', value: 'build' },
  { name: 'ask', description: 'Require digest-bound approval before writes/renders', kind: 'permission', value: 'ask' },
  { name: 'workspace', description: 'Auto-allow local workspace writes & renders (still asks for paid/MCP)', kind: 'permission', value: 'allow-workspace' },
  { name: 'validate', description: 'Validate the active project Canonical Video IR', kind: 'prompt', template: 'Validate the active project IR and report any schema errors or warnings concisely.' },
  { name: 'route', description: 'Compute engine routing across motion-render, EffectCraft, Blender, Three.js, and FFmpeg', kind: 'prompt', template: 'Route all scenes in the active project and summarize which engine handles each layer.' },
  { name: 'qa', description: 'Run deterministic QA and inspect defects', kind: 'prompt', template: 'Run deterministic QA on the active project and list defects ranked by severity with fix suggestions.' },
  { name: 'effects', description: 'Search EffectCraft built-in effects (308 total)', kind: 'prompt', template: 'List relevant EffectCraft built-in effects matching: ' },
  { name: 'doctor', description: 'Check installed engines (FFmpeg, motion-render, EffectCraft, FilmCraft, Blender)', kind: 'action', action: 'doctor' },
  { name: 'compact', description: 'Compact older tool outputs in the current session', kind: 'action', action: 'compact' },
  { name: 'fork', description: 'Fork the current chat session into a new branch', kind: 'action', action: 'fork' },
  { name: 'providers', description: 'Open Providers & API Keys settings', kind: 'view', view: 'providers' },
  { name: 'models', description: 'Open Optional Audio & Music Models', kind: 'view', view: 'models' },
  { name: 'help', description: 'List all available slash commands', kind: 'action', action: 'help' }
];

const COMMAND_MAP = new Map(SLASH_COMMANDS.map(c => [c.name, c]));

export function parseSlashCommand(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;
  const match = /^\/([a-z][a-z0-9-]{0,31})(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const def = COMMAND_MAP.get(match[1].toLowerCase());
  if (!def) return null;
  return { command: def, arg: (match[2] || '').trim() };
}

export function formatCommandHelp() {
  return SLASH_COMMANDS.map(c => `/${c.name} — ${c.description}`).join('\n');
}
