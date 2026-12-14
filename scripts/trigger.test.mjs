import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { NodeApiError, NodeOperationError } = require('n8n-workflow');
const root = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'firmendata-trigger-test-'));
after(() => rmSync(work, { recursive: true, force: true }));
symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
for (const name of ['feedFilters', 'FirmenDataTrigger.node']) {
  const source = readFileSync(join(root, 'nodes', 'FirmenDataTrigger', `${name}.ts`), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  });
  writeFileSync(join(work, `${name}.js`), outputText);
}
const { FirmenDataTrigger } = require(join(work, 'FirmenDataTrigger.node.js'));
const trigger = new FirmenDataTrigger();
const contract = JSON.parse(readFileSync(join(root, 'contracts', 'openapi.v1.json'), 'utf8'));

// Keep the launch policy in sync with scripts/generate-filters.mjs.
const DARK_COUNTRIES = new Set([]);
const LEGAL_FORM_SUFFIX = { GB: ' (UK)', IE: ' (IE)', ES: ' (ES)', PL: ' (PL)', CZ: ' (CZ)', BE: ' (BE)', LV: ' (LV)', DK: ' (DK)' };
// Some legal-form labels carry no country suffix, so a dark country lists its
// labels by name here.
const DARK_LEGAL_FORMS = {};
// Mirrors the generator: a dark country code is removed from country pickers
// only. Other vocabularies may share the spelling (canton BE is Bern, not
// Belgium), so legal forms, register types and regions are matched by their
// own country markers and every other enum is left whole.
function launchedEnum(values, kind = 'country') {
  const dark = [...DARK_COUNTRIES];
  return values.filter((value) => {
    if (kind === 'country') return !DARK_COUNTRIES.has(value);
    if (kind === 'rechtsform') return !dark.some((c) => value.endsWith(LEGAL_FORM_SUFFIX[c]) || DARK_LEGAL_FORMS[c]?.has(value));
    if (kind === 'register_type' || kind === 'region') return !dark.some((c) => value.startsWith(`${c}-`));
    return true;
  });
}

// Version 1 unless `version` is given: most tests predate version 2 and the
// polling logic is shared; the version-2 tests below cover what differs.
function harness(parameters = {}, state = {}, mode = 'trigger', handler) {
  const { version = 1, ...rest } = parameters;
  const params = { event: 'newCompany', filters: {}, ...rest };
  const http = mock.fn(handler ?? (async () => ({ data: [], next_cursor: 'empty', has_more: false })));
  const context = {
    // n8n resolves dotted names ("options.limit") inside collections.
    getNodeParameter: (name, fallback) => name.split('.').reduce((value, key) => value?.[key], params) ?? fallback,
    getMode: () => mode,
    getNode: () => ({ name: 'FirmenData Trigger', type: 'firmenDataTrigger', typeVersion: version }),
    getWorkflowStaticData: mock.fn((scope) => {
      assert.equal(scope, 'node');
      return state;
    }),
    logger: { warn: mock.fn() },
    helpers: { httpRequestWithAuthentication: http },
  };
  return { params, state, http, context, poll: () => trigger.poll.call(context) };
}

const event = (id) => ({
  id, object: 'feed_event', type: 'company.founded', discovered_at: '2026-10-12T00:00:00Z',
  company: { country: 'DE', eu_id: 'DE123', name: 'Test GmbH' }, links: { company: null },
});
const page = (ids, cursor, hasMore = false) => ({
  data: ids.map(event), next_cursor: cursor, has_more: hasMore,
});

test('first poll uses now, authenticated transport and persists an empty page cursor unchanged', async () => {
  const cursor = 'opaque+/= ?%token';
  const h = harness({}, {}, 'trigger', async () => page([], cursor));
  const start = Date.now();
  assert.equal(await h.poll(), null);
  const [credential, options] = h.http.mock.calls[0].arguments;
  assert.equal(credential, 'firmenDataApi');
  assert.equal(h.http.mock.calls[0].this, h.context);
  assert.equal(options.method, 'GET');
  assert.equal(options.url, 'https://api.firmendata.com/v1/feeds/new-companies');
  assert.deepEqual(Object.keys(options.qs).sort(), ['limit', 'since']);
  assert.equal(options.qs.limit, 50);
  assert.ok(Date.parse(options.qs.since) >= start && Date.parse(options.qs.since) <= Date.now());
  assert.equal(h.state.cursor, cursor);
  await h.poll();
  assert.deepEqual(h.http.mock.calls[1].arguments[1].qs, { limit: 50, cursor });
});

test('has_more pages immediately, emits intact events and deduplicates across pages and restarts', async () => {
  const pages = [page(['a', 'a'], 'one', true), page(['a', 'b'], 'two')];
  const h = harness({}, {}, 'trigger', async () => pages.shift());
  assert.deepEqual(await h.poll(), [[{ json: event('a') }, { json: event('b') }]]);
  assert.equal(h.http.mock.callCount(), 2);
  assert.equal(h.http.mock.calls[1].arguments[1].qs.cursor, 'one');
  assert.equal(h.state.cursor, 'two');
  const restored = JSON.parse(JSON.stringify(h.state));
  const next = harness({}, restored, 'trigger', async () => page(['a', 'b', 'c'], 'three'));
  assert.deepEqual(await next.poll(), [[{ json: event('c') }]]);
  assert.equal(next.http.mock.calls[0].arguments[1].qs.cursor, 'two');
  assert.equal(next.state.cursor, 'three');
});

test('ten-page cap saves the continuation and resumes next poll', async () => {
  let count = 0;
  const h = harness({ limit: 100 }, {}, 'trigger', async () => page([String(++count)], `cursor-${count}`, true));
  assert.equal((await h.poll())[0].length, 10);
  assert.equal(h.http.mock.callCount(), 10);
  assert.equal(h.state.cursor, 'cursor-10');
  assert.equal((await h.poll())[0].length, 10);
  assert.equal(h.http.mock.calls[10].arguments[1].qs.cursor, 'cursor-10');
  assert.equal(h.http.mock.calls[10].arguments[1].qs.limit, 100);
});

test('empty has_more page continues immediately; duplicate-only pages still advance', async () => {
  const pages = [page([], 'one', true), page(['a'], 'two'), page(['a'], 'three')];
  const h = harness({}, {}, 'trigger', async () => pages.shift());
  assert.deepEqual(await h.poll(), [[{ json: event('a') }]]);
  assert.equal(h.http.mock.callCount(), 2);
  assert.equal(await h.poll(), null);
  assert.equal(h.state.cursor, 'three');
});

test('filters use canonical query names and empty values are omitted for both feeds', async () => {
  for (const selectedEvent of ['newCompany', 'insolvencyNotice']) {
    const h = harness({ event: selectedEvent, country: 'CH', filters: {
      bundesland: ['Berlin'], canton: ['ZH', 'GE'], rechtsform: ['AG (CH)'],
      industrySlug: ['it'], category: ['Schuldenruf'],
      registerCourt: ['München', 'Berlin (Charlottenburg)'],
    } });
    await h.poll();
    const options = h.http.mock.calls[0].arguments[1];
    assert.equal(options.url, `https://api.firmendata.com/v1/feeds/${selectedEvent === 'newCompany' ? 'new-companies' : 'insolvencies'}`);
    assert.deepEqual(options.qs, {
      country: 'CH', bundesland: 'Berlin', canton: 'GE,ZH', rechtsform: 'AG (CH)',
      industry_slug: 'it', register_court: 'Berlin (Charlottenburg),München',
      ...(selectedEvent === 'insolvencyNotice' ? { category: 'Schuldenruf' } : {}),
      limit: 50, since: h.state.since,
    });
  }
  const h = harness({ event: 'insolvencyNotice', filters: {
    canton: [], category: [], industrySlug: [], registerCourt: [],
  } });
  await h.poll();
  assert.deepEqual(h.http.mock.calls[0].arguments[1].qs, { country: 'DE', limit: 50, since: h.state.since });
});

test('a failed later page emits what was fetched and continues after the last good page', async () => {
  // 429 on page two: page one's event is emitted (it was paid for) and its
  // cursor saved, so the next poll neither loses nor refetches it.
  let fail = true;
  const rateLimited = { statusCode: 429, response: { status: 429, data: { status: 429, message: 'Too many requests' } } };
  const h = harness({}, {}, 'trigger', async (_credential, { qs }) => {
    if (!qs.cursor) return page(['a'], 'one', true);
    if (qs.cursor === 'one' && fail) throw rateLimited;
    if (qs.cursor === 'one') return page(['b'], 'two', true);
    throw new Error('network failure');
  });
  assert.deepEqual(await h.poll(), [[{ json: event('a') }]]);
  const since = h.state.since;
  assert.equal(h.state.cursor, 'one');
  assert.deepEqual(h.state.seenIds, ['a']);
  assert.equal(h.context.logger.warn.mock.callCount(), 1);
  assert.equal(h.http.mock.callCount(), 2);
  fail = false;
  // Next poll: resumes at the failed page; a failure after it keeps 'b' too.
  assert.deepEqual(await h.poll(), [[{ json: event('b') }]]);
  assert.equal(h.http.mock.calls[2].arguments[1].qs.cursor, 'one');
  assert.equal(h.state.cursor, 'two');
  assert.equal(h.state.since, since);
  assert.deepEqual(h.state.seenIds, ['a', 'b']);
  // A first page that fails changes nothing and reports the error.
  const saved = structuredClone(h.state);
  await assert.rejects(h.poll(), /network failure/);
  assert.deepEqual(h.state, saved);
});

test('a later page failure after only empty or duplicate pages advances past them and reports the error', async () => {
  const h = harness();
  await h.poll();
  h.state.seenIds = ['a'];
  const pages = [page([], 'one', true), page(['a'], 'two', true)];
  h.context.helpers.httpRequestWithAuthentication = async () => {
    if (pages.length) return pages.shift();
    throw new Error('network failure');
  };
  await assert.rejects(h.poll(), /network failure/);
  assert.equal(h.state.cursor, 'two');
  assert.deepEqual(h.state.seenIds, ['a']);
});

test('a malformed later page is handled like a failed one', async () => {
  const h = harness({}, {}, 'trigger', async (_credential, { qs }) =>
    qs.cursor ? { data: [{}], next_cursor: 'x', has_more: false } : page(['a'], 'one', true));
  assert.deepEqual(await h.poll(), [[{ json: event('a') }]]);
  assert.equal(h.state.cursor, 'one');
});

test('missing cursors, invalid pagination and malformed events fail without advancing state', async () => {
  const h = harness();
  await h.poll();
  const saved = structuredClone(h.state);
  for (const response of [null, { data: [] }, { next_cursor: 'x', has_more: 'false' },
    { next_cursor: 'x', has_more: false, data: [{}] }]) {
    h.context.helpers.httpRequestWithAuthentication = async () => response;
    await assert.rejects(h.poll(), /Invalid feed response/);
    assert.deepEqual(h.state, saved);
  }
});

test('event/filter edits start from now; changing page size or filter order preserves cursor', async () => {
  const h = harness({ filters: { canton: ['ZH', 'GE'] } });
  await h.poll();
  h.params.filters.canton.reverse();
  h.params.limit = 100;
  await h.poll();
  assert.equal(h.http.mock.calls[1].arguments[1].qs.cursor, 'empty');
  assert.equal(h.http.mock.calls[1].arguments[1].qs.limit, 100);
  h.params.country = 'CH';
  await h.poll();
  assert.equal(h.http.mock.calls[2].arguments[1].qs.cursor, undefined);
  assert.ok(h.http.mock.calls[2].arguments[1].qs.since);
  h.params.event = 'insolvencyNotice';
  await h.poll();
  assert.equal(h.http.mock.calls[3].arguments[1].qs.cursor, undefined);
});

test('manual polling does not mutate or consume live state', async () => {
  const h = harness();
  await h.poll();
  const saved = structuredClone(h.state);
  const start = Date.now();
  const manual = harness({}, h.state, 'manual', async () => page(['test'], 'manual', true));
  assert.deepEqual(await manual.poll(), [[{ json: event('test') }]]);
  assert.deepEqual(h.state, saved);
  assert.equal(manual.http.mock.calls[0].arguments[1].qs.cursor, undefined);
  assert.equal(manual.context.getWorkflowStaticData.mock.callCount(), 0);
  assert.equal(manual.http.mock.callCount(), 1);
  const { qs } = manual.http.mock.calls[0].arguments[1];
  assert.equal(qs.limit, 1);
  assert.ok(Date.parse(qs.since) >= start - 86400000 && Date.parse(qs.since) <= Date.now() - 86400000);
});

test('deduplication history is bounded while suppressing recent IDs', async () => {
  const h = harness();
  await h.poll();
  h.state.seenIds = Array.from({ length: 2_000 }, (_, i) => `old-${i}`);
  h.context.helpers.httpRequestWithAuthentication = async () => page(['old-1999', 'new'], 'next');
  assert.deepEqual(await h.poll(), [[{ json: event('new') }]]);
  assert.equal(h.state.seenIds.length, 2_000);
  assert.equal(h.state.seenIds[0], 'old-1');
  assert.equal(h.state.seenIds.at(-1), 'new');
});

test('generated feed pickers match launched endpoint enum values and category is insolvency-only', () => {
  for (const [selectedEvent, path] of [
    ['newCompany', '/v1/feeds/new-companies'], ['insolvencyNotice', '/v1/feeds/insolvencies'],
  ]) {
    const filters = trigger.description.properties.find((p) => p.name === 'filters'
      && p.displayOptions.show.event.includes(selectedEvent)
      && !p.displayOptions.show['@version']?.includes(2)).options;
    const country = trigger.description.properties.find((p) => p.name === 'country'
      && p.displayOptions.show.event.includes(selectedEvent));
    assert.deepEqual(country.options.map((o) => o.value).filter(Boolean).sort(),
      launchedEnum(contract.components.schemas.Country.enum).sort());
    assert.equal(country.default, selectedEvent === 'newCompany' ? '' : 'DE');
    const resolve = (schema) => schema.$ref
      ? resolve(contract.components.schemas[schema.$ref.split('/').at(-1)])
      : schema.anyOf ? resolve(schema.anyOf.find((s) => s.type !== 'null')) : schema;
    const names = filters.map((p) => p.displayName);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
    for (const field of filters) {
      const name = field.name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      const param = contract.paths[path].get.parameters.find((p) => p.name === name);
      assert.ok(param, `Missing parameter ${name} in ${path}`);
      assert.deepEqual(field.options.map((o) => o.value).sort(), launchedEnum(resolve(resolve(param.schema).items).enum, name).sort());
    }
    assert.equal(filters.some((p) => p.name === 'category'), selectedEvent === 'insolvencyNotice');
    assert.ok(filters.some((p) => p.name === 'registerCourt' && p.type === 'multiOptions'));
  }
});

test('expired cursors and since recover in the same poll by type suffix, retain seen IDs and warn', async () => {
  const { NodeApiError } = require('n8n-workflow');
  for (const shape of ['axios', 'wrapped', 'body', 'since']) {
    const h = harness();
    await h.poll();
    h.state.cursor = 'expired';
    h.state.since = '2025-01-01T00:00:00.000Z';
    h.state.seenIds = ['already-sent'];
    if (shape === 'since') delete h.state.cursor;
    let attempt = 0;
    h.context.helpers.httpRequestWithAuthentication = mock.fn(async (_credential, { qs }) => {
      if (attempt++ === 0) {
        const problem = { status: 422, type: 'https://api.firmendata.com/problems/cursor_expired',
          detail: 'A translated detail with no cursor keyword', message: 'A translated detail with no cursor keyword' };
        const error = { statusCode: 422, response: { status: 422, data: problem } };
        if (shape === 'wrapped') throw new NodeApiError(h.context.getNode(), error);
        if (shape === 'body') throw { statusCode: 422, response: { body: problem } };
        throw error;
      }
      assert.equal(qs.cursor, undefined);
      const age = Date.now() - Date.parse(qs.since);
      assert.ok(age >= 7 * 86400000 - 600000 - 1000 && age <= 7 * 86400000 - 600000 + 1000);
      return page(['already-sent', 'new'], 'recovered');
    });
    assert.deepEqual(await h.poll(), [[{ json: event('new') }]]);
    assert.equal(h.context.helpers.httpRequestWithAuthentication.mock.callCount(), 2);
    assert.equal(h.state.cursor, 'recovered');
    assert.deepEqual(h.state.seenIds, ['already-sent', 'new']);
    assert.equal(h.context.logger.warn.mock.callCount(), 1);
  }
});

test('other 422s and 402s do not reset cursors; message text alone never triggers recovery', async () => {
  for (const [status, type] of [[422, 'invalid_filter'], [402, 'cursor_expired']]) {
    const h = harness();
    await h.poll();
    const saved = structuredClone(h.state);
    const error = { statusCode: status, response: { data: {
      type: `https://api.firmendata.com/problems/${type}`, status, message: 'cursor_expired',
    } } };
    h.context.helpers.httpRequestWithAuthentication = mock.fn(async () => { throw error; });
    await assert.rejects(h.poll(), (actual) => actual instanceof NodeApiError
      && actual.httpCode === String(status) && actual.description === 'cursor_expired');
    assert.deepEqual(h.state, saved);
    assert.equal(h.context.helpers.httpRequestWithAuthentication.mock.callCount(), 1);
    assert.equal(h.context.logger.warn.mock.callCount(), 0);
  }
});

test('cursor recovery is bounded and works without a logger; a later failure leaves retry state intact', async () => {
  const h = harness();
  await h.poll();
  h.state.seenIds = ['old'];
  const saved = structuredClone(h.state);
  delete h.context.logger;
  const expired = { httpCode: '422', context: { data: { type: 'urn:problem:cursor_expired' } } };
  h.context.helpers.httpRequestWithAuthentication = mock.fn(async () => { throw expired; });
  await assert.rejects(h.poll(), (error) => error instanceof NodeApiError && error.httpCode === '422');
  assert.equal(h.context.helpers.httpRequestWithAuthentication.mock.callCount(), 2);
  assert.deepEqual(h.state, saved);
  // Recovery, one good page, then a failure: the recovered page is emitted
  // and its position saved.
  let count = 0;
  h.context.helpers.httpRequestWithAuthentication = async () => {
    if (count++ === 0) throw expired;
    if (count === 2) return page(['new'], 'next', true);
    throw new Error('network failure');
  };
  assert.deepEqual(await h.poll(), [[{ json: event('new') }]]);
  assert.equal(h.state.cursor, 'next');
  assert.notEqual(h.state.since, saved.since);
  assert.deepEqual(h.state.seenIds, ['old', 'new']);
});

test('manual empty-day test returns nothing after one one-event page and never touches static state', async () => {
  const h = harness({ limit: 100 }, { cursor: 'live' }, 'manual', async () => page([], 'test', true));
  assert.equal(await h.poll(), null);
  assert.equal(h.http.mock.callCount(), 1);
  assert.equal(h.http.mock.calls[0].arguments[1].qs.limit, 1);
  assert.deepEqual(h.state, { cursor: 'live' });
  assert.equal(h.context.getWorkflowStaticData.mock.callCount(), 0);
});

test('Page Size defaults to 50 and retains the API bounds and billing hint', () => {
  const size = trigger.description.properties.find((p) => p.name === 'limit');
  assert.deepEqual(size.displayOptions.show, { '@version': [1] });
  assert.deepEqual(trigger.description.properties.find((p) => p.name === 'options').options, [
    { ...size, displayOptions: undefined },
  ].map(({ displayOptions, ...rest }) => rest));
  assert.equal(size.displayName, 'Page Size');
  assert.equal(size.default, 50);
  for (const path of ['/v1/feeds/new-companies', '/v1/feeds/insolvencies']) {
    const parameter = contract.paths[path].get.parameters.find((p) => p.name === 'limit');
    assert.equal(size.typeOptions.minValue, parameter.schema.minimum);
    assert.equal(size.typeOptions.maxValue, parameter.schema.maximum);
  }
  assert.equal(size.description, 'Max number of results to return');
  assert.match(size.hint, /1 credit/);
  assert.match(size.hint, /10 pages/);
});

test('trigger authenticated transport applies the same generated client identification as credentials', async () => {
  const source = readFileSync(join(root, 'credentials/FirmenDataApi.credentials.ts'), 'utf8');
  const versionSource = readFileSync(join(root, 'nodes/version.ts'), 'utf8');
  // Mirror the relative credential import without relying on a previous build.
  const credentialSource = source.replace("'../nodes/version'", "'./version'");
  for (const [name, input] of [['credential', credentialSource], ['version', versionSource]]) {
    writeFileSync(join(work, `${name}.js`), ts.transpileModule(input, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
    }).outputText);
  }
  const { FirmenDataApi } = require(join(work, 'credential.js'));
  const auth = new FirmenDataApi().authenticate;
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const h = harness({}, {}, 'trigger', async (credential, options) => {
    assert.equal(credential, 'firmenDataApi');
    const headers = { ...options.headers, ...auth.properties.headers };
    assert.equal(headers['X-FirmenData-Client'], `n8n-node/${version}`);
    return page([], 'next');
  });
  await h.poll();
});


test('a raw 402 problem exposes its API message without resetting saved state', async () => {
  const h = harness();
  await h.poll();
  const saved = structuredClone(h.state);
  const message = 'Your credit balance is insufficient; add credits to resume polling';
  const problem = {
    type: 'https://api.firmendata.com/problems/insufficient_credits',
    title: 'Payment Required', status: 402, detail: message, message,
    request_id: 'req_402', errors: [],
  };
  h.context.helpers.httpRequestWithAuthentication = mock.fn(async () => {
    throw { statusCode: 402, response: { status: 402, data: problem } };
  });
  await assert.rejects(h.poll(), (error) => error instanceof NodeApiError
    && (error.message.includes(message) || error.description?.includes(message)));
  assert.deepEqual(h.state, saved);
  assert.equal(h.context.helpers.httpRequestWithAuthentication.mock.callCount(), 1);
  assert.equal(h.context.logger.warn.mock.callCount(), 0);
});

test('existing n8n API and operation errors retain their identity, message and description', async () => {
  const h = harness();
  await h.poll();
  const saved = structuredClone(h.state);
  const message = 'Add credits to resume polling';
  const apiError = new NodeApiError(h.context.getNode(), {
    response: { status: 402, data: { status: 402, message, detail: message } },
  }, { message: 'Custom credit error' });
  const operationError = new NodeOperationError(h.context.getNode(), 'Custom operation error', {
    description: 'Keep this diagnostic context',
  });
  for (const original of [apiError, operationError]) {
    const { message, description } = original;
    h.context.helpers.httpRequestWithAuthentication = async () => { throw original; };
    await assert.rejects(h.poll(), (error) => error === original
      && error.message === message && error.description === description);
    assert.deepEqual(h.state, saved);
  }
});

const shownFor = (event, version) => trigger.description.properties.filter((p) => {
  const show = p.displayOptions?.show ?? {};
  return (!show.event || show.event.includes(event)) && (!show['@version'] || show['@version'].includes(version));
});

test('version 2: no notice, New Company country in Filters, Page Size in Options', () => {
  assert.deepEqual(trigger.description.version, [1, 2]);
  assert.equal(trigger.description.defaultVersion, 2);
  assert.ok(!trigger.description.properties.some((p) => p.type === 'notice'));
  const eventDescription = trigger.description.properties.find((p) => p.name === 'event').description;
  assert.match(eventDescription, /starts from now/);
  assert.match(eventDescription, /at least 1 credit.*1,440 a day/);
  assert.deepEqual(shownFor('newCompany', 2).map((p) => p.name), ['event', 'filters', 'options']);
  assert.deepEqual(shownFor('insolvencyNotice', 2).map((p) => p.name), ['event', 'country', 'filters', 'options']);
  assert.equal(shownFor('insolvencyNotice', 2).find((p) => p.name === 'country').required, true);
  assert.deepEqual(shownFor('newCompany', 1).map((p) => p.name).sort(), ['country', 'event', 'filters', 'limit']);
  const filters = shownFor('newCompany', 2).find((p) => p.name === 'filters').options;
  const names = filters.map((p) => p.displayName);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
  const country = filters.find((p) => p.name === 'country');
  assert.equal(country.default, 'DE');
  assert.deepEqual(country.options.map((o) => o.value).sort(), launchedEnum(contract.components.schemas.Country.enum).sort());
});

test('version 2 reads the New Company country from Filters and Page Size from Options', async () => {
  let h = harness({ version: 2, filters: { country: 'PL', canton: ['ZH'] }, options: { limit: 20 } });
  await h.poll();
  assert.deepEqual(h.http.mock.calls[0].arguments[1].qs, { country: 'PL', canton: 'ZH', limit: 20, since: h.state.since });
  // Without them: all countries, 50 per page. A stray top-level value from version 1 is ignored.
  h = harness({ version: 2, country: 'CH', limit: 5 });
  await h.poll();
  assert.deepEqual(h.http.mock.calls[0].arguments[1].qs, { limit: 50, since: h.state.since });
  h = harness({ version: 2, event: 'insolvencyNotice', country: 'LV', filters: { category: ['Maksātnespējas process'] } });
  await h.poll();
  assert.deepEqual(h.http.mock.calls[0].arguments[1].qs,
    { country: 'LV', category: 'Maksātnespējas process', limit: 50, since: h.state.since });
});

test('version 1 and version 2 with the same selection continue the same stream', async () => {
  const v1 = harness({ country: 'AT', limit: 10 });
  await v1.poll();
  const v2 = harness({ version: 2, filters: { country: 'AT' }, options: { limit: 10 } }, structuredClone(v1.state));
  await v2.poll();
  assert.equal(v2.state.stream, v1.state.stream);
  assert.equal(v2.http.mock.calls[0].arguments[1].qs.cursor, 'empty');
});

test('the codex file names the trigger and its default version', () => {
  const { description } = trigger;
  const codex = JSON.parse(readFileSync(join(root, 'nodes', 'FirmenDataTrigger', 'FirmenDataTrigger.node.json'), 'utf8'));
  const defaultVersion = description.defaultVersion ?? Math.max(...[description.version].flat());
  assert.equal(codex.nodeVersion, `${defaultVersion}.0`);
  assert.equal(codex.node, `n8n-nodes-firmendata.${description.name}`);
});
