#!/usr/bin/env node
// Generates the event and API catalogs of the central documentation:
//
//   docs/EVENTS.md  from the AsyncAPI document of the contracts package
//                   (packages/ais-its-contracts/packages/contracts/asyncapi.json,
//                   itself generated from EVENT_CATALOG, STREAMS, CONSUMERS,
//                   ORDERED_CONSUMERS and CORE_SUBSCRIPTIONS) and its JSON schemas
//   docs/API.md     from the committed openapi*.json of every service, mapped onto
//                   the gateway routers of infra/traefik/dynamic/routes.yml
//
// Usage:
//   node scripts/gen-catalogs.mjs           write both files
//   node scripts/gen-catalogs.mjs --check   exit 1 when a file is out of date (CI drift)
//
// The output is formatted with the workspace's Prettier (resolved through the e2e
// package of this repository), so the generated files pass `prettier --check`.
// Never edit the generated files by hand: change the contracts, the service or the
// route and run `pnpm docs:catalogs`.

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACTS_DIR = 'packages/ais-its-contracts/packages/contracts';
const ASYNCAPI = `${CONTRACTS_DIR}/asyncapi.json`;
const SCHEMAS_DIR = `${CONTRACTS_DIR}/schemas`;
const ROUTES = 'infra/traefik/dynamic/routes.yml';
const SERVICES_DIR = 'services';
const OUT_EVENTS = 'docs/EVENTS.md';
const OUT_API = 'docs/API.md';
const GENERATOR = 'scripts/gen-catalogs.mjs';

/** Service order of docs/PLATFORM_SPEC.md §1; services not listed follow alphabetically. */
const SERVICE_ORDER = [
  'auth',
  'ais-pipeline',
  'fleet',
  'telemetry',
  'emission',
  'geo',
  'safety',
  'surveillance',
  'notification',
];

const check = process.argv.includes('--check');
const unknownArgs = process.argv.slice(2).filter((arg) => arg !== '--check');
if (unknownArgs.length > 0) {
  console.error(`gen-catalogs: unknown argument(s) ${unknownArgs.join(' ')}`);
  console.error('usage: node scripts/gen-catalogs.mjs [--check]');
  process.exit(2);
}

const warnings = [];

// --- helpers -------------------------------------------------------------------

function readJson(path) {
  const file = join(ROOT, path);
  if (!existsSync(file)) {
    throw new Error(
      `${path} not found (run pnpm bootstrap to check out the submodules)`,
    );
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Relative link from a generated file in docs/ to a repository path. */
function linkFromDocs(path) {
  return relative(join(ROOT, 'docs'), join(ROOT, path)).split('\\').join('/');
}

const code = (value) => `\`${value}\``;

/** Escapes prose taken from a contract or an OpenAPI document (no HTML, no line breaks). */
function text(value) {
  return String(value ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();
}

/** Escapes a value for a Markdown table cell. */
function cell(value) {
  return text(value).replace(/\|/g, '\\|');
}

function table(headers, rows) {
  const lines = [
    `| ${headers.map(cell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.map((value) => (value === '' ? ' ' : value)).join(' | ')} |`,
    );
  }
  return lines.join('\n');
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function formatDuration(ms) {
  if (!ms) return '∞';
  const day = 24 * 60 * 60 * 1000;
  const hour = 60 * 60 * 1000;
  if (ms % day === 0) return `${ms / day} d`;
  if (ms % hour === 0) return `${ms / hour} h`;
  if (ms % 60000 === 0) return `${ms / 60000} min`;
  return `${ms / 1000} s`;
}

function unique(values) {
  return [...new Set(values)];
}

/** Short type label of a JSON schema (payload summaries). */
function typeLabel(schema) {
  if (!schema || typeof schema !== 'object') return 'any';
  if (schema.$ref) return schema.$ref.split('/').pop();
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.map((value) => JSON.stringify(value));
    return values.length > 8
      ? `${values.slice(0, 8).join(' | ')} | …`
      : values.join(' | ');
  }
  const alternatives = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(alternatives)) {
    const nonNull = alternatives.filter(
      (alternative) => alternative.type !== 'null',
    );
    const label = unique(nonNull.map(typeLabel)).join(' | ');
    return nonNull.length === alternatives.length ? label : `${label} | null`;
  }
  if (Array.isArray(schema.type)) return schema.type.join(' | ');
  if (schema.type === 'array') return `${typeLabel(schema.items)}[]`;
  if (schema.type === 'string' && schema.format)
    return `string (${schema.format})`;
  if (schema.type === 'integer' || schema.type === 'number') {
    const min = schema.minimum ?? schema.exclusiveMinimum;
    const max = schema.maximum ?? schema.exclusiveMaximum;
    const bounded =
      min !== undefined && max !== undefined && max < Number.MAX_SAFE_INTEGER;
    return bounded ? `${schema.type} ${min}…${max}` : schema.type;
  }
  return schema.type ?? 'any';
}

function schemaDescription(schema) {
  if (!schema || typeof schema !== 'object') return '';
  if (schema.description) return schema.description;
  const alternatives = schema.anyOf ?? schema.oneOf ?? [];
  for (const alternative of alternatives) {
    if (alternative.description) return alternative.description;
  }
  return '';
}

function fieldsTable(schema) {
  const properties = Object.entries(schema?.properties ?? {});
  if (properties.length === 0) return '_No fields._';
  const required = new Set(schema.required ?? []);
  return table(
    ['Field', 'Type', 'Required', 'Description'],
    properties.map(([name, property]) => [
      code(name),
      cell(typeLabel(property)),
      required.has(name) ? 'yes' : 'no',
      cell(schemaDescription(property)),
    ]),
  );
}

async function loadPrettier() {
  const require = createRequire(join(ROOT, 'e2e', 'package.json'));
  let entry;
  try {
    entry = require.resolve('prettier');
  } catch {
    throw new Error(
      'prettier is not installed in the workspace (devDependency of e2e/); run pnpm install at the repository root',
    );
  }
  const prettier = await import(pathToFileURL(entry).href);
  return typeof prettier.format === 'function' ? prettier : prettier.default;
}

// --- events ------------------------------------------------------------------------

function resolveRef(document, ref) {
  if (!ref?.startsWith('#/')) return undefined;
  return ref
    .slice(2)
    .split('/')
    .reduce(
      (node, key) => node?.[key.replace(/~1/g, '/').replace(/~0/g, '~')],
      document,
    );
}

/** Resolves a message reference of an operation or channel to the component message. */
function resolveMessage(document, ref) {
  let message = resolveRef(document, ref);
  while (message?.$ref) message = resolveRef(document, message.$ref);
  return message;
}

function buildEvents(asyncapi) {
  const channels = Object.entries(asyncapi.channels ?? {});
  const operations = Object.entries(asyncapi.operations ?? {});
  const messages = asyncapi.components?.messages ?? {};
  const schemas = asyncapi.components?.schemas ?? {};

  /** channel key → channel */
  const channelOf = (operation) =>
    resolveRef(asyncapi, operation.channel?.$ref);
  const messageNamesOf = (operation) =>
    (operation.messages ?? [])
      .map((ref) => resolveMessage(asyncapi, ref.$ref)?.name)
      .filter(Boolean);

  const streams = channels
    .map(([, channel]) => channel['x-ais-its-stream'])
    .filter(Boolean);
  const eventMessages = Object.entries(messages).filter(([, message]) =>
    /\.v\d+$/.test(message.name ?? ''),
  );

  const producersOf = (type) =>
    unique(
      operations
        .filter(([, operation]) => operation.action === 'send')
        .filter(([, operation]) => messageNamesOf(operation).includes(type))
        .flatMap(([, operation]) => operation['x-ais-its-producers'] ?? []),
    );
  const consumersOf = (type) =>
    operations
      .filter(([, operation]) => operation.action === 'receive')
      .filter(([, operation]) => messageNamesOf(operation).includes(type))
      .map(([, operation]) => operation['x-ais-its-consumer'] ?? {});
  const channelOfMessage = (key) =>
    channels.find(([, channel]) =>
      Object.values(channel.messages ?? {}).some(
        (ref) => ref.$ref === `#/components/messages/${key}`,
      ),
    );

  const consumerLabel = (consumer) =>
    consumer.kind === 'durable'
      ? `${code(consumer.durableName)} (${consumer.service})`
      : `${consumer.service} (${consumer.kind})`;

  const out = [];
  out.push('# Katalog event / Event catalog');
  out.push('');
  out.push(
    `<!-- Generated by ${GENERATOR} from ${ASYNCAPI} — do not edit; run \`pnpm docs:catalogs\`. -->`,
  );
  out.push('');
  out.push(
    `> **Dihasilkan otomatis / generated.** Sumber / source: [\`asyncapi.json\`](${linkFromDocs(ASYNCAPI)}) ` +
      `of \`@darmawanweb/ais-its-contracts\` **${asyncapi.info?.version ?? '?'}** ` +
      `(AsyncAPI ${asyncapi.asyncapi}), which the contracts package generates from \`EVENT_CATALOG\`, ` +
      `\`STREAMS\`, \`CONSUMERS\`, \`ORDERED_CONSUMERS\` and \`CORE_SUBSCRIPTIONS\`. ` +
      `Run \`pnpm docs:catalogs\` after a contracts release; CI runs \`pnpm docs:catalogs:check\`.`,
  );
  out.push('');
  out.push(
    '**Bahasa Indonesia.** Semua komunikasi asinkron antarlayanan melewati NATS JetStream. Setiap pesan adalah ' +
      '_envelope_ JSON; `data` divalidasi dengan skema zod dari paket contracts. Produsen menerbitkan melalui ' +
      '_transactional outbox_; konsumen _durable_ wajib idempoten, dan pesan yang gagal `max_deliver` kali ' +
      'disalin ke `dlq.<stream>.<consumer>`. Arsitektur: [ARCHITECTURE.md](ARCHITECTURE.md); operasi: ' +
      '[RUNBOOK.md](RUNBOOK.md).',
  );
  out.push('');
  out.push(
    '**English.** All asynchronous communication between services goes through NATS JetStream. Every message ' +
      'is a JSON envelope whose `data` is validated with the zod schema of the contracts package. Producers ' +
      'publish through a transactional outbox; durable consumers are idempotent, and a message that fails ' +
      '`max_deliver` times is copied to `dlq.<stream>.<consumer>`. Normative rules: ' +
      '[PLATFORM_SPEC.md §7](PLATFORM_SPEC.md#7-events-nats-jetstream).',
  );
  out.push('');

  out.push('## Envelope');
  out.push('');
  out.push(
    'Every JetStream message has this envelope (JSON schema [`event-envelope.json`](' +
      `${linkFromDocs(`${SCHEMAS_DIR}/event-envelope.json`)})).`,
  );
  out.push('');
  out.push(fieldsTable(schemas.EventEnvelope));
  out.push('');
  out.push('NATS headers:');
  out.push('');
  out.push(fieldsTable(schemas.NatsHeaders).replace('| Field |', '| Header |'));
  out.push('');

  out.push('## Streams');
  out.push('');
  out.push(
    'Producers ensure (create or update) their streams on boot; consumers ensure their durable consumers.',
  );
  out.push('');
  out.push(
    table(
      [
        'Stream',
        'Subjects',
        'Retention',
        'Max age',
        'Per subject',
        'Dedup window',
        'Description',
      ],
      streams.map((stream) => [
        code(stream.name),
        stream.subjects.map(code).join(', '),
        stream.retention,
        formatDuration(stream.maxAgeMs),
        stream.maxMsgsPerSubject === -1
          ? '∞'
          : String(stream.maxMsgsPerSubject),
        formatDuration(stream.duplicateWindowMs),
        cell(stream.description),
      ]),
    ),
  );
  out.push('');

  out.push('## Events');
  out.push('');
  out.push(
    table(
      ['Type', 'Subject', 'Stream', 'Producers', 'Consumers'],
      eventMessages.map(([key, message]) => {
        const [, channel] = channelOfMessage(key) ?? [];
        const type = message.name;
        return [
          `[${code(type)}](#${slug(type)})`,
          code(channel?.address ?? '?'),
          code(channel?.['x-ais-its-stream']?.name ?? '?'),
          producersOf(type).join(', '),
          consumersOf(type).map(consumerLabel).join(', '),
        ];
      }),
    ),
  );
  out.push('');

  for (const [key, message] of eventMessages) {
    const type = message.name;
    const [, channel] = channelOfMessage(key) ?? [];
    const stream = channel?.['x-ais-its-stream'];
    const payloadSchema = schemas[key];
    const schemaFile = `${SCHEMAS_DIR}/${type}.json`;
    const consumers = consumersOf(type);
    out.push(`### ${code(type)}`);
    out.push('');
    out.push(text(message.summary));
    out.push('');
    out.push(`- **Subject:** ${code(channel?.address ?? '?')}`);
    for (const [name, parameter] of Object.entries(channel?.parameters ?? {})) {
      const values = parameter.enum
        ? ` One of ${parameter.enum.map(code).join(', ')}.`
        : parameter.examples
          ? ` Known values: ${parameter.examples.map(code).join(', ')}.`
          : '';
      out.push(
        `  - ${code(`{${name}}`)}: ${text(parameter.description)}${values}`,
      );
    }
    out.push(
      `- **Stream:** ${code(stream?.name ?? '?')} (${stream?.retention ?? '?'}, max age ${formatDuration(stream?.maxAgeMs)}` +
        `${stream && stream.maxMsgsPerSubject !== -1 ? `, ${stream.maxMsgsPerSubject} per subject` : ''})`,
    );
    out.push(`- **Producers:** ${producersOf(type).join(', ') || '—'}`);
    out.push(
      `- **Payload:** ${code(message.title ?? key)}` +
        (existsSync(join(ROOT, schemaFile))
          ? ` — JSON schema [${code(`${type}.json`)}](${linkFromDocs(schemaFile)})`
          : ''),
    );
    out.push('');
    if (consumers.length > 0) {
      out.push(
        table(
          [
            'Consumer',
            'Kind',
            'Service',
            'Filter',
            'Max deliver',
            'Dead letters',
          ],
          consumers.map((consumer) => [
            consumer.durableName ? code(consumer.durableName) : '—',
            consumer.kind ?? '',
            consumer.service ?? '',
            (consumer.filterSubjects ?? []).map(code).join(', '),
            consumer.maxDeliver ? String(consumer.maxDeliver) : '—',
            consumer.deadLetterSubject ? code(consumer.deadLetterSubject) : '—',
          ]),
        ),
      );
    } else {
      out.push('_No consumer declared in contracts._');
    }
    out.push('');
    out.push(
      `<details><summary>Payload fields of ${code(message.title ?? key)}</summary>`,
    );
    out.push('');
    out.push(fieldsTable(payloadSchema));
    out.push('');
    out.push('</details>');
    out.push('');
  }

  // Core subjects and the dead-letter channel: channels without an event message.
  const coreChannels = channels.filter(
    ([, channel]) =>
      !Object.values(channel.messages ?? {}).some((ref) =>
        /\.v\d+$/.test(resolveMessage(asyncapi, ref.$ref)?.name ?? ''),
      ),
  );
  out.push('## Core NATS subjects and dead letters');
  out.push('');
  out.push(
    'Core NATS subjects are not persisted: a message published while nobody listens is lost. ' +
      'Delivery `queue` shares the messages among the replicas of a service (queue group), `fanout` delivers ' +
      'every message to every replica.',
  );
  out.push('');
  out.push(
    table(
      ['Subject', 'Kind', 'Subscribers', 'Payload', 'Description'],
      coreChannels.map(([, channel]) => {
        const stream = channel['x-ais-its-stream'];
        const receivers = operations
          .filter(
            ([, operation]) =>
              operation.action === 'receive' &&
              channelOf(operation) === channel,
          )
          .map(([, operation]) => operation['x-ais-its-consumer'] ?? {});
        const senders = operations
          .filter(
            ([, operation]) =>
              operation.action === 'send' && channelOf(operation) === channel,
          )
          .map(([, operation]) => operation.summary ?? '');
        const payloads = Object.values(channel.messages ?? {}).map((ref) =>
          resolveMessage(asyncapi, ref.$ref) ? ref.$ref.split('/').pop() : '?',
        );
        return [
          code(channel.address),
          stream
            ? `JetStream ${code(stream.name)} (max age ${formatDuration(stream.maxAgeMs)})`
            : 'core NATS',
          receivers
            .map(
              (consumer) =>
                `${consumer.service} (${consumer.delivery ?? consumer.kind})`,
            )
            .join(', ') || '— (operators, see the runbook)',
          payloads.map(code).join(', '),
          cell([channel.description, ...senders].join(' ')),
        ];
      }),
    ),
  );
  out.push('');

  const alertChannel = channels.find(
    ([, channel]) => channel['x-ais-its-stream']?.name === 'ALERTS',
  );
  const alertTypes = alertChannel?.[1]?.parameters?.alertType?.examples ?? [];
  if (alertTypes.length > 0) {
    out.push('## Alert types');
    out.push('');
    out.push(
      `Registry \`ALERT_TYPES\` of the contracts package (token \`{alertType}\` of \`alert.v1.{alertType}.{mmsi}\`): ` +
        `${alertTypes.map(code).join(', ')}. Consumers MUST accept unknown future types; a detector that raises ` +
        'a new type adds it to the registry in a contracts minor release (see [ARCHITECTURE.md](ARCHITECTURE.md)).',
    );
    out.push('');
  }
  return out.join('\n');
}

// --- API ---------------------------------------------------------------------------

/** GitHub-style heading anchor. */
function slug(text) {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

/** Parses the routers of the gateway's dynamic configuration (one rule line per router). */
function parseRouters(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^ {2}routers:\s*$/.test(line));
  const end = lines.findIndex(
    (line, index) => index > start && /^ {2}\S/.test(line),
  );
  if (start === -1) throw new Error(`${ROUTES}: no http.routers block`);
  const routers = [];
  let current;
  for (const line of lines.slice(start + 1, end === -1 ? undefined : end)) {
    const name = /^ {4}([A-Za-z0-9_-]+):/.exec(line);
    if (name) {
      current = { name: name[1], matchers: [], priority: 0, service: '' };
      routers.push(current);
      continue;
    }
    if (!current) continue;
    const rule = /^ {6}rule:\s*"(.*)"/.exec(line);
    if (rule) {
      for (const match of rule[1].matchAll(/(PathPrefix|Path)\(`([^`]*)`\)/g)) {
        current.matchers.push({ kind: match[1], value: match[2] });
      }
    }
    const priority = /^ {6}priority:\s*(\d+)/.exec(line);
    if (priority) current.priority = Number(priority[1]);
    const service = /^ {6}service:\s*([^\s#]+)/.exec(line);
    if (service) current.service = service[1];
    const middlewares = /^ {6}middlewares:\s*\[(.*)\]/.exec(line);
    if (middlewares)
      current.middlewares = middlewares[1]
        .split(',')
        .map((value) => value.trim());
  }
  return routers;
}

function routeOf(routers, path) {
  const concrete = path.replace(/\{[^}]+\}/g, 'x');
  const matching = routers.filter((router) =>
    router.matchers.some((matcher) =>
      matcher.kind === 'Path'
        ? concrete === matcher.value
        : concrete.startsWith(matcher.value),
    ),
  );
  matching.sort((a, b) => b.priority - a.priority);
  return matching[0];
}

function accessOf(document, operation) {
  const security = operation.security ?? document.security ?? [];
  const schemes = new Set(
    security.flatMap((requirement) => Object.keys(requirement)),
  );
  const anonymous = security.some(
    (requirement) => Object.keys(requirement).length === 0,
  );
  const permissions = operation['x-required-permissions'] ?? [];
  const roles = operation['x-required-roles'] ?? [];
  const scopes = operation['x-api-key-scopes'] ?? [];
  if (schemes.has('internalToken')) return '`X-Internal-Token`';
  const parts = [];
  if (anonymous) {
    parts.push(
      schemes.has('refreshCookie') ? 'public (refresh cookie)' : 'public',
    );
  } else {
    parts.push(
      ...permissions.map(code),
      ...roles.map((role) => `role ${code(role)}`),
    );
    if (parts.length === 0) parts.push('signed in');
  }
  let access = parts.join(' + ');
  if (scopes.length > 0)
    access += ` · 🔑 API key ${scopes.map(code).join(', ')}`;
  return access;
}

const METHODS = ['get', 'put', 'post', 'patch', 'delete', 'head', 'options'];

function listOpenapiDocuments() {
  const dirs = readdirSync(join(ROOT, SERVICES_DIR), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => {
      const ia = SERVICE_ORDER.indexOf(a);
      const ib = SERVICE_ORDER.indexOf(b);
      return (
        (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b)
      );
    });
  const documents = [];
  for (const dir of dirs) {
    const base = `${SERVICES_DIR}/${dir}`;
    const files = existsSync(join(ROOT, base))
      ? readdirSync(join(ROOT, base))
          .filter((file) => /^openapi(\.[a-z0-9-]+)?\.json$/.test(file))
          .sort()
      : [];
    if (files.length === 0) {
      warnings.push(`${base}: no openapi.json (submodule not checked out?)`);
      continue;
    }
    const pkg = existsSync(join(ROOT, base, 'package.json'))
      ? readJson(`${base}/package.json`)
      : {};
    for (const file of files) {
      const part = /^openapi\.([a-z0-9-]+)\.json$/.exec(file)?.[1];
      documents.push({
        dir,
        part,
        file: `${base}/${file}`,
        pkg,
        document: readJson(`${base}/${file}`),
      });
    }
  }
  return documents;
}

function buildApi(routers) {
  const documents = listOpenapiDocuments();
  const backends = new Set(routers.map((router) => router.service));
  const expectedBackend = ({ dir, part }) => {
    if (!part) return dir;
    return (
      [part, `${dir}-${part}`, `${dir.split('-')[0]}-${part}`].find((name) =>
        backends.has(name),
      ) ?? part
    );
  };
  /** Path prefixes routed to a backend, without those covered by a shorter one. */
  const prefixesOf = (backend) => {
    const values = unique(
      routers
        .filter((router) => router.service === backend)
        .flatMap((router) => router.matchers.map((matcher) => matcher.value)),
    );
    return values.filter(
      (value) =>
        !values.some(
          (other) => other !== value && value.startsWith(`${other}/`),
        ),
    );
  };

  const sections = [];
  const summaryRows = [];
  let total = 0;
  for (const entry of documents) {
    const { document, file, pkg } = entry;
    const backend = expectedBackend(entry);
    const publicRows = [];
    const hiddenRows = [];
    for (const [path, item] of Object.entries(document.paths ?? {})) {
      for (const method of METHODS) {
        const operation = item[method];
        if (!operation) continue;
        total += 1;
        const router = routeOf(routers, path);
        const summary =
          operation.summary ?? (operation.description ?? '').split('. ')[0];
        const row = [
          `\`${method.toUpperCase()}\``,
          code(path),
          cell(summary) + (operation.deprecated ? ' _(deprecated)_' : ''),
          accessOf(document, operation),
        ];
        if (!router || router.service === 'noop@internal') {
          hiddenRows.push(row);
          continue;
        }
        let gateway = code(router.name);
        if (router.service !== backend) {
          gateway =
            router.service === 'web'
              ? '⚠ not routed (falls through to the web app)'
              : `⚠ routed to ${code(router.service)}`;
          warnings.push(
            `${file}: ${method.toUpperCase()} ${path} → ${gateway.replace(/`/g, '')}`,
          );
        }
        publicRows.push([...row, gateway]);
      }
    }
    const title = entry.part ? `${entry.dir} (${entry.part})` : entry.dir;
    const repository = pkg.name ?? entry.dir;
    const readme = `${SERVICES_DIR}/${entry.dir}/README.md`;
    summaryRows.push([
      `[${title}](#${slug(title)})`,
      code(repository),
      code(document.info?.version ?? '?'),
      prefixesOf(backend).map(code).join(', ') || '—',
      String(publicRows.length),
      `[${file.split('/').pop()}](${linkFromDocs(file)})`,
    ]);
    const section = [];
    section.push(`## ${title}`);
    section.push('');
    section.push(
      `${cell(document.info?.title ?? repository)} **${document.info?.version ?? '?'}** — ` +
        `OpenAPI [${code(file)}](${linkFromDocs(file)}), handbook [${code(readme)}](${linkFromDocs(readme)}). ` +
        `Gateway backend ${code(backend)}.`,
    );
    section.push('');
    section.push(
      table(
        ['Method', 'Path', 'Summary', 'Access', 'Gateway router'],
        publicRows,
      ),
    );
    section.push('');
    if (hiddenRows.length > 0) {
      section.push(
        'Service-to-service only (blocked by the gateway, called inside the cluster):',
      );
      section.push('');
      section.push(table(['Method', 'Path', 'Summary', 'Access'], hiddenRows));
      section.push('');
    }
    sections.push(section.join('\n'));
  }

  const out = [];
  out.push('# Katalog API / API catalog');
  out.push('');
  out.push(
    `<!-- Generated by ${GENERATOR} from services/*/openapi*.json and ${ROUTES} — do not edit; run \`pnpm docs:catalogs\`. -->`,
  );
  out.push('');
  out.push(
    `> **Dihasilkan otomatis / generated** from the ${plural(documents.length, 'committed OpenAPI document')} of the services ` +
      `(${plural(total, 'operation')}) and the gateway routers of [\`routes.yml\`](${linkFromDocs(ROUTES)}). ` +
      'A service regenerates its `openapi.json` with `pnpm openapi`; then run `pnpm docs:catalogs` here ' +
      '(CI: `pnpm docs:catalogs:check`).',
  );
  out.push('');
  out.push(
    '**Bahasa Indonesia.** Semua endpoint publik berada di bawah `/api/v2` dan dicapai melalui gateway Traefik ' +
      '(lokal: `http://localhost:8000`). Kolom _Access_ menyebut permission yang diperlukan (peta peran → ' +
      'permission: [PLATFORM_SPEC.md §8.4](PLATFORM_SPEC.md#84-roles-and-permissions)); setiap layanan menolak ' +
      'secara default (_default-deny_) dan memverifikasi token sendiri, tidak bergantung pada gateway.',
  );
  out.push('');
  out.push(
    '**English.** Every public endpoint lives under `/api/v2` and is reached through the Traefik gateway ' +
      '(locally `http://localhost:8000`). Conventions (problem details, pagination, units): ' +
      '[PLATFORM_SPEC.md §5](PLATFORM_SPEC.md#5-http-api-conventions). Legend of the _Access_ column:',
  );
  out.push('');
  out.push(
    '- `public` — no credentials (rate limited at the gateway where the router says so);',
  );
  out.push(
    '- `signed in` — any valid access token (`Authorization: Bearer <jwt>`), whatever the permissions;',
  );
  out.push(
    '- `perm:name` — the permission is required (tenant-private data is further limited to the active organization);',
  );
  out.push(
    '- role `super_admin` — platform administrators only (`403 PLATFORM_ADMIN_REQUIRED` otherwise);',
  );
  out.push(
    '- 🔑 API key — the route also accepts `X-API-Key` with one of the scopes;',
  );
  out.push(
    '- `X-Internal-Token` — service-to-service route under `/internal`, never exposed by the gateway.',
  );
  out.push('');
  out.push(
    'Not in OpenAPI: the realtime Socket.IO endpoint `/ws` of the notification service ' +
      '([ARCHITECTURE.md](ARCHITECTURE.md#realtime-fan-out)), the AIS pusher Socket.IO endpoint ' +
      '`/api/v2/ingest/socket` of the ingestor, vector tiles under `/tiles` (Martin behind `forwardAuth`), the MVP API ' +
      '`/api/v1` (behind `forwardAuth`) and, outside the gateway, `/health/live`, `/health/ready`, `/metrics`, ' +
      '`/docs` and `/openapi.json` of every service.',
  );
  out.push('');
  out.push('## Services');
  out.push('');
  out.push(
    table(
      [
        'Process',
        'Repository',
        'Version',
        'Gateway prefixes',
        'Endpoints',
        'OpenAPI',
      ],
      summaryRows,
    ),
  );
  out.push('');
  out.push(sections.join('\n'));
  return out.join('\n');
}

// --- main --------------------------------------------------------------------------

async function main() {
  const prettier = await loadPrettier();
  const asyncapi = readJson(ASYNCAPI);
  const routers = parseRouters(readFileSync(join(ROOT, ROUTES), 'utf8'));
  const outputs = [
    [OUT_EVENTS, buildEvents(asyncapi)],
    [OUT_API, buildApi(routers)],
  ];
  let stale = 0;
  for (const [path, markdown] of outputs) {
    const file = join(ROOT, path);
    const options =
      (await prettier.resolveConfig(file, { editorconfig: true })) ?? {};
    const formatted = await prettier.format(`${markdown}\n`, {
      ...options,
      filepath: file,
    });
    const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
    if (current === formatted) {
      console.log(`gen-catalogs: ${path} is up to date`);
      continue;
    }
    if (check) {
      stale += 1;
      console.error(
        `gen-catalogs: ${path} is out of date — run pnpm docs:catalogs`,
      );
    } else {
      writeFileSync(file, formatted);
      console.log(`gen-catalogs: wrote ${path}`);
    }
  }
  for (const warning of warnings)
    console.warn(`gen-catalogs: warning: ${warning}`);
  if (stale > 0) process.exit(1);
}

main().catch((error) => {
  console.error(`gen-catalogs: ${error.message}`);
  process.exit(2);
});
