/* eslint @n8n/community-nodes/node-usable-as-tool: off -- Polling triggers cannot be AI tools; the bundled older rule does not exempt them. */
import type {
  IDataObject,
  INodeExecutionData,
  INodeProperties,
  INodeType,
  INodeTypeDescription,
  IPollFunctions,
  JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
  insolvencyCountry,
  insolvencyFilters,
  newCompanyCountry,
  newCompanyCountryFilter,
  newCompanyFilters,
} from './feedFilters';

const MAX_PAGES = 10;
const MAX_SEEN_IDS = 2_000;

interface FeedEvent extends IDataObject {
  id: string;
}

interface FeedResponse {
  data?: FeedEvent[];
  next_cursor: string;
  has_more: boolean;
}

interface FeedState {
  stream?: string;
  since?: string;
  cursor?: string;
  seenIds?: string[];
}

const V1 = { '@version': [1] };
const V2 = { '@version': [2] };

const pageSize: INodeProperties = {
  displayName: 'Page Size',
  name: 'limit',
  type: 'number',
  typeOptions: { minValue: 1, maxValue: 100 },
  default: 50,
  description: 'Max number of results to return',
  hint: 'Events per page; each page with events costs 1 credit (empty pages are free), and one poll fetches at most 10 pages',
};

/**
 * Version 2 (2.4.0, n8n verification review) moves the New Company country
 * into Filters and Page Size into Options. Version 1 keeps both at the top
 * level so workflows saved before keep their values; these fields show only
 * on version-1 nodes.
 */
const version1Fields: INodeProperties[] = [
  {
    ...newCompanyCountry,
    displayOptions: { show: { ...V1, event: ['newCompany'] } },
  },
  { ...pageSize, displayOptions: { show: V1 } },
];

// Polling triggers have no execute method and cannot be used as AI tools.
export class FirmenDataTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'FirmenData Trigger',
    name: 'firmenDataTrigger',
    icon: { light: 'file:firmendata.svg', dark: 'file:firmendata.dark.svg' },
    group: ['trigger'],
    version: [1, 2],
    defaultVersion: 2,
    subtitle: '={{$parameter["event"]}}',
    description: 'Poll new companies or insolvency notices from the company registers (Beta)',
    defaults: { name: 'FirmenData Trigger' },
    polling: true,
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'firmenDataApi', required: true }],
    properties: [
      {
        displayName: 'Event',
        name: 'event',
        type: 'options',
        noDataExpression: true,
        default: 'newCompany',
        options: [
          { name: 'Insolvency Notice', value: 'insolvencyNotice' },
          { name: 'New Company', value: 'newCompany' },
        ],
        description:
          'Feed to poll. The first scheduled poll starts from now, and changing the event or filters starts again from now. Every poll that finds events costs at least 1 credit: polling hourly about 24 a day, every minute up to 1,440 a day.',
      },
      {
        // Always set: the insolvency feed is polled per country, DE by default.
        ...insolvencyCountry,
        required: true,
        displayOptions: { show: { event: ['insolvencyNotice'] } },
      },
      {
        displayName: 'Filters',
        name: 'filters',
        type: 'collection',
        placeholder: 'Add Filter',
        default: {},
        displayOptions: { show: { ...V1, event: ['newCompany'] } },
        options: newCompanyFilters,
      },
      {
        displayName: 'Filters',
        name: 'filters',
        type: 'collection',
        placeholder: 'Add Filter',
        default: {},
        displayOptions: { show: { ...V2, event: ['newCompany'] } },
        // Leaving Country out means all countries.
        options: [...newCompanyFilters, newCompanyCountryFilter].sort((a, b) =>
          a.displayName.localeCompare(b.displayName, 'en'),
        ),
      },
      {
        displayName: 'Filters',
        name: 'filters',
        type: 'collection',
        placeholder: 'Add Filter',
        default: {},
        displayOptions: { show: { event: ['insolvencyNotice'] } },
        options: insolvencyFilters,
      },
      {
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        placeholder: 'Add Option',
        default: {},
        displayOptions: { show: V2 },
        options: [pageSize],
      },
      ...version1Fields,
    ],
  };

  async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
    const event = this.getNodeParameter('event') as string;
    const endpoint = event === 'insolvencyNotice' ? 'insolvencies' : 'new-companies';
    const filters = this.getNodeParameter('filters', {}) as Record<string, string[] | string>;
    const qs: IDataObject = {};
    // Version 2 keeps the New Company country in Filters and Page Size in
    // Options; version 1 has both at the top level. The insolvency country
    // stays at the top level in both.
    const version2 = this.getNode().typeVersion >= 2;
    const country = (
      event === 'insolvencyNotice'
        ? this.getNodeParameter('country', 'DE')
        : version2
          ? (filters.country ?? '')
          : this.getNodeParameter('country', '')
    ) as string;
    if (country) qs.country = country;
    for (const [field, parameter] of [
      ['bundesland', 'bundesland'],
      ['canton', 'canton'],
      ['industrySlug', 'industry_slug'],
      ['rechtsform', 'rechtsform'],
      ['registerCourt', 'register_court'],
      ...(event === 'insolvencyNotice' ? [['category', 'category']] : []),
    ]) {
      const values = filters[field] as string[] | undefined;
      if (values?.length) qs[parameter] = [...values].sort().join(',');
    }

    // A cursor belongs to a particular feed and filter selection. Editing them
    // starts a new stream at now. Manual tests must not consume the live cursor.
    const stream = JSON.stringify({ endpoint, qs });
    const manual = this.getMode() === 'manual';
    const state: FeedState = manual ? {} : this.getWorkflowStaticData('node');
    if (state.stream !== stream) {
      state.stream = stream;
      state.since = new Date(Date.now() - (manual ? 24 * 60 * 60 * 1000 : 0)).toISOString();
      delete state.cursor;
      delete state.seenIds;
    }
    qs.limit = manual
      ? 1
      : (this.getNodeParameter(version2 ? 'options.limit' : 'limit', 50) as number);
    let cursor = state.cursor;
    const seen = new Set(state.seenIds ?? []);
    const items: INodeExecutionData[] = [];

    let recovered = false;
    let since = state.since;
    /**
     * One validated feed page, or undefined when an expired position was
     * reset to the recovery window and the page must be requested again.
     */
    const fetchPage = async (): Promise<FeedResponse | undefined> => {
      let response: FeedResponse;
      try {
        response = (await this.helpers.httpRequestWithAuthentication.call(this, 'firmenDataApi', {
          method: 'GET',
          url: `https://api.firmendata.com/v1/feeds/${endpoint}`,
          headers: { Accept: 'application/json' },
          qs: { ...qs, ...(cursor === undefined ? { since } : { cursor }) },
          json: true,
          timeout: 30_000,
        })) as FeedResponse;
      } catch (error) {
        // Authenticated HTTP helpers preserve the RFC 7807 body in response.data.
        const problem =
          error.context?.data ?? error.response?.data ?? error.response?.body ?? error.error;
        const status =
          error.statusCode ?? error.httpCode ?? error.response?.status ?? problem?.status;
        if (
          !manual &&
          !recovered &&
          Number(status) === 422 &&
          typeof problem?.type === 'string' &&
          problem.type.endsWith('cursor_expired')
        ) {
          recovered = true;
          cursor = undefined;
          since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000 + 10 * 60 * 1000).toISOString();
          this.logger?.warn?.(
            'FirmenData feed cursor expired; resuming from the last seven days with a ten-minute margin',
          );
          return undefined;
        }
        if (error instanceof NodeOperationError) {
          throw new NodeOperationError(this.getNode(), error);
        }
        throw new NodeApiError(this.getNode(), error as JsonObject);
      }
      if (
        !response ||
        typeof response.next_cursor !== 'string' ||
        typeof response.has_more !== 'boolean'
      ) {
        throw new NodeOperationError(
          this.getNode(),
          'Invalid feed response: missing next_cursor or has_more',
        );
      }
      if (
        response.data !== undefined &&
        (!Array.isArray(response.data) ||
          response.data.some((entry) => !entry || typeof entry.id !== 'string'))
      ) {
        throw new NodeOperationError(
          this.getNode(),
          'Invalid feed response: expected events with string IDs',
        );
      }
      return response;
    };

    // When a later page fails (429, network, malformed answer), what the
    // earlier pages fetched is kept: the poll emits it and saves the position
    // after the last good page, so those paid pages are neither lost nor
    // fetched again. A first page that fails changes nothing.
    let fetchedPages = 0;
    let failure: Error | undefined;
    for (let page = 0; page < (manual ? 1 : MAX_PAGES); page++) {
      let response: FeedResponse | undefined;
      try {
        response = await fetchPage();
      } catch (error) {
        if (fetchedPages) {
          failure = error as Error;
          break;
        }
        // fetchPage already raised an n8n error; both constructors return it unchanged.
        if (error instanceof NodeOperationError) {
          throw new NodeOperationError(this.getNode(), error);
        }
        throw new NodeApiError(this.getNode(), error as JsonObject);
      }
      if (!response) {
        page--;
        continue;
      }
      for (const entry of response.data ?? []) {
        if (!seen.has(entry.id)) {
          seen.add(entry.id);
          items.push({ json: entry });
        }
      }
      cursor = response.next_cursor;
      fetchedPages++;
      if (!response.has_more) break;
    }

    // Commit the position after the last page that succeeded. Empty pages
    // still advance the cursor; at the cap the next poll continues where we
    // stopped.
    if (!manual) {
      state.since = since;
      state.cursor = cursor;
      state.seenIds = [...seen].slice(-MAX_SEEN_IDS);
    }
    if (failure) {
      // Nothing new to emit: report the failure; the next poll retries that page.
      if (!items.length) throw failure;
      this.logger?.warn?.(
        `FirmenData feed: a later page failed (${failure.message}); emitting the ${items.length} events fetched before it, the next poll continues from there`,
      );
    }
    return items.length ? [items] : null;
  }
}
