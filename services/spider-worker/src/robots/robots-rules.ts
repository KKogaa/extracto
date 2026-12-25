export interface RobotsRules {
  crawlDelaySeconds: number;
  allows(path: string): boolean;
}

interface Group {
  agents: string[];
  rules: { allow: boolean; pattern: string }[];
  delays: number[];
}

const UNRESERVED = /[A-Za-z0-9\-._~]/;

function normalize(value: string): string {
  return value
    .replace(/[^\x00-\x7f]+/g, encodeURIComponent)
    .replace(/%[0-9a-f]{2}/gi, (escaped) => {
      const character = String.fromCharCode(parseInt(escaped.slice(1), 16));
      return UNRESERVED.test(character) ? character : escaped.toUpperCase();
    });
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const [head, ...parts] = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(head)) {
    return false;
  }
  if (parts.length === 0) {
    return !anchored || path === head;
  }
  const tail = anchored ? parts.pop()! : '';
  const end = parts.reduce((from, part) => {
    const at = from < 0 ? -1 : path.indexOf(part, from);
    return at < 0 ? -1 : at + part.length;
  }, head.length);
  return end >= 0 && path.length - tail.length >= end && path.endsWith(tail);
}

function parseGroups(text: string): Group[] {
  const groups: Group[] = [];
  let naming = false;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const [, field = '', rest = ''] = /^([^:#]+):([^#]*)/.exec(line) ?? [];
    const name = field.trim().toLowerCase();
    const value = rest.trim();
    if (name === 'user-agent' && !naming) {
      groups.push({ agents: [], rules: [], delays: [] });
    }
    const group = groups[groups.length - 1];
    if (name === 'user-agent') {
      group.agents.push(value === '*' ? '*' : (/^[a-z_-]+/i.exec(value)?.[0] ?? '').toLowerCase());
      naming = true;
      continue;
    }
    if (!['allow', 'disallow', 'crawl-delay'].includes(name)) {
      continue;
    }
    naming = false;
    if (name === 'crawl-delay') {
      group?.delays.push(Number(value));
      continue;
    }
    if (value) {
      group?.rules.push({ allow: name === 'allow', pattern: normalize(value) });
    }
  }
  return groups;
}

export function parseRobots(text: string, agent: string): RobotsRules {
  const groups = parseGroups(text);
  const named = groups.filter(({ agents }) => agents.includes(agent));
  const applying = named.length > 0 ? named : groups.filter(({ agents }) => agents.includes('*'));
  const rules = applying
    .flatMap((group) => group.rules)
    .sort((a, b) => b.pattern.length - a.pattern.length || Number(b.allow) - Number(a.allow));

  return {
    crawlDelaySeconds: Math.max(0, ...applying.flatMap(({ delays }) => delays).filter((delay) => delay > 0)),
    allows: (path) => {
      const normalized = normalize(path);
      return rules.find(({ pattern }) => matches(pattern, normalized))?.allow ?? true;
    },
  };
}
