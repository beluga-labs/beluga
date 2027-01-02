/** A file's language for the phone's colours, from its name (the computer and the phone both ask). Browser-safe. */
const BY_EXT: Readonly<Record<string, string>> = {
  ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
  json: 'json', jsonc: 'json', json5: 'json', py: 'py', rb: 'rb', go: 'go', rs: 'rs', swift: 'swift', kt: 'kt', java: 'java',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', m: 'c', mm: 'cpp', cs: 'cs',
  sh: 'sh', bash: 'sh', zsh: 'sh', fish: 'sh', css: 'css', scss: 'css', less: 'css', html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html',
  md: 'md', markdown: 'md', mdx: 'md', yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'toml', sql: 'sql', lua: 'lua', php: 'php',
};

export function langOf(name: string): string | undefined {
  const base = name.toLowerCase();
  if (base === 'dockerfile') return 'docker';
  if (base === 'makefile') return 'make';
  return BY_EXT[/.\.([^.]+)$/.exec(base)?.[1] ?? ''];
}
