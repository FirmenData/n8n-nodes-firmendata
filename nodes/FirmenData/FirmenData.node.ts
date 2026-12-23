import type { INodeProperties, INodeType, INodeTypeDescription } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { downloadFile, listPages, pairItems, searchPages } from './routing';
import { searchFilters } from './searchFilters';

/**
 * FirmenData node — company register data from the FirmenData API.
 *
 * Written in n8n's **declarative** style: each operation describes the HTTP
 * request it makes via `routing`, and n8n's own request helper executes it.
 *
 * That is not a stylistic choice. n8n's community-node verification forbids
 * runtime dependencies entirely, so this package cannot import
 * `firmendata (npm)` (or anything else) at runtime. Declarative routing means
 * there is nothing to import: no HTTP client, no auth handling, no retry
 * logic of our own. n8n renders the operations natively and users get
 * expression support on every field for free.
 *
 * `NodeConnectionTypes.Main` rather than the string literal `'main'`: n8n's
 * community-node scanner rejects the literal outright
 * (@n8n/community-nodes/node-connection-type-literal), and a rejection there
 * is automatic. It makes this the one value import in the package, from the
 * `n8n-workflow` peer dependency that n8n itself provides at runtime.
 *
 * Options inside each `options: []` array are ordered alphabetically by
 * display name. n8n's linter enforces that; keep it when adding operations.
 *
 * Search and List → Get page through routing.ts; Download File fetches the
 * presigned URL without our credential.
 *
 * ## Versions
 *
 * Version 2 (2.4.0, n8n verification review) keeps optional parameters in
 * Options collections, pages List → Get for the user (Return All / Limit,
 * one item per company) and drops the manual Search cursor. Version 1 stays
 * for workflows saved before: its parameters are stored at the top level, and
 * moving them would silently drop a saved Year, Scope or Document ID. The
 * version-1-only fields live in `version1Fields` below, shown only on
 * version-1 nodes.
 *
 * Version 3 (2.8.0, n8n verification review round 3) moves Search Query into
 * the Search Filters collection; Max Results and Limit are marked required
 * (they always have a value, so nothing changes for them). Everything else is
 * as in version 2. Versions 1 and 2 keep Search Query at the top level
 * (`version1And2Fields` below), where their workflows saved it. New nodes are
 * always version 3.
 */

const V1 = { '@version': [1] };
/** Version 2 and later: version 3 changed only Search Query. */
const V2_PLUS = { '@version': [2, 3] };
const V2_ONLY = { '@version': [2] };
const V3 = { '@version': [3] };

// These mirror the API's published credit costs (contract operation descriptions).
// Update this table whenever those published costs change.
// The contract links to https://firmendata.com/en/plans for these prices.
const LIVE_COSTS = {
  get: [10, 1],
  history: [10, 1],
  shareholders: [20, 10],
  ubo: [50, 20],
  autocomplete: [5, 0],
  financials: [20, 5],
} as const;

type LiveOperation = keyof typeof LIVE_COSTS;

function liveOption(operation: LiveOperation): INodeProperties {
  const [liveCost, normalCost] = LIVE_COSTS[operation];
  const descriptions: Record<LiveOperation, string> = {
    get: `Whether to refresh the company from the German register, or Companies House for a UK company; costs ${liveCost} credits instead of ${normalCost}; no live surcharge for other countries`,
    history: `Whether to refresh the history from the German register, or Companies House for a UK company; costs ${liveCost} credits instead of ${normalCost}; no live surcharge for other countries`,
    shareholders: `Whether to fetch the current shareholder list from the German register; costs ${liveCost} credits instead of ${normalCost}; no live surcharge for other countries`,
    ubo: `Whether to refetch German shareholder lists along the ownership chain, or refresh a UK company from Companies House; costs ${liveCost} credits instead of ${normalCost}; no live surcharge for other countries`,
    autocomplete: `Whether to also search the German register live for new companies; costs ${liveCost} credits instead of ${normalCost}; requires at least 3 characters and runs only for all countries or DE`,
    financials: `Whether to check the German register or UK Companies House live for new annual accounts; costs ${liveCost} credits instead of ${normalCost}; a company already checked today (UTC) is answered from that check; no live surcharge for other companies`,
  };
  return {
    displayName: 'Fetch Live From Register',
    name: 'fetchRealtime',
    type: 'boolean',
    default: false,
    description: descriptions[operation],
    routing: { request: { qs: { fetch_realtime: '={{$value}}' } } },
  };
}

const autocompleteCountry: INodeProperties = {
  displayName: 'Country',
  name: 'country',
  type: 'options',
  default: '',
  options: [
    { name: 'All', value: '' },
    { name: 'AT', value: 'AT' },
    { name: 'BE', value: 'BE' },
    { name: 'CH', value: 'CH' },
    { name: 'CZ', value: 'CZ' },
    { name: 'DE', value: 'DE' },
    { name: 'DK', value: 'DK' },
    { name: 'EE', value: 'EE' },
    { name: 'ES', value: 'ES' },
    { name: 'FI', value: 'FI' },
    { name: 'FR', value: 'FR' },
    { name: 'GB', value: 'GB' },
    { name: 'IE', value: 'IE' },
    { name: 'LT', value: 'LT' },
    { name: 'LV', value: 'LV' },
    { name: 'NO', value: 'NO' },
    { name: 'PL', value: 'PL' },
  ],
  description: 'Restrict company-name suggestions to one country',
  routing: { request: { qs: { country: '={{$value || undefined}}' } } },
};

const financialsLineItems: INodeProperties = {
  displayName: 'Line Items',
  name: 'details',
  type: 'boolean',
  default: true,
  description:
    'Whether to include the structured profit-and-loss and balance-sheet rows as filed. They make the response many times larger.',
  routing: { request: { qs: { details: '={{$value}}' } } },
};

const financialsScope: INodeProperties = {
  displayName: 'Scope',
  name: 'scope',
  type: 'multiOptions',
  default: [],
  options: [
    {
      name: 'Entity Statements',
      value: 'entity',
      description: 'Single-entity Jahresabschluss',
    },
    {
      name: 'Group Statements',
      value: 'group',
      description: 'Consolidated Konzernabschluss',
    },
  ],
  description: 'Which statements history.by_scope carries in full; leave empty for both',
  routing: {
    request: { qs: { scope: '={{$value?.length ? $value : undefined}}' } },
  },
};

const financialsYear: INodeProperties = {
  displayName: 'Year',
  name: 'year',
  type: 'number',
  typeOptions: { minValue: 0, maxValue: 2100, numberPrecision: 0 },
  default: 0,
  description: 'Only this fiscal year in each series. 0 = all. Do not combine with Years.',
  routing: { request: { qs: { year: '={{$value || undefined}}' } } },
};

const financialsYears: INodeProperties = {
  displayName: 'Years',
  name: 'years',
  type: 'number',
  typeOptions: { minValue: 0 },
  default: 0,
  description:
    'Keep only the most recent N fiscal years in each series. 0 returns the full history.',
  routing: { request: { qs: { years: '={{ $value || undefined }}' } } },
};

const downloadDocumentId: INodeProperties = {
  displayName: 'Document ID',
  name: 'documentId',
  type: 'string',
  default: '',
  placeholder: 'doc_12345',
  description: 'Document ID from List Documents; leave empty for the latest version',
  routing: { request: { qs: { document_id: '={{$value || undefined}}' } } },
};

const downloadFileToggle: INodeProperties = {
  displayName: 'Download File',
  name: 'downloadFile',
  type: 'boolean',
  default: false,
  description:
    'Whether to return the file as binary data; the document call costs 60 credits (70 with live fetching), the file fetch is free, and the URL stays valid for 1 day',
};

const annualAccountsDownloadFile: INodeProperties = {
  displayName: 'Download File',
  name: 'downloadFile',
  type: 'boolean',
  default: false,
  description:
    'Whether to return the file as binary data; the file fetch is free, and the URL stays valid for 1 day',
};

const downloadFileId: INodeProperties = {
  displayName: 'File ID',
  name: 'fileId',
  type: 'string',
  default: '',
  placeholder: 'file_12345',
  description:
    'Stored file identifier from the company detail; cannot be combined with Document ID',
  routing: { request: { qs: { file_id: '={{$value || undefined}}' } } },
};

const downloadFetchRealtime = {
  name: 'fetchRealtime',
  type: 'boolean',
  default: false,
  routing: { request: { qs: { fetch_realtime: '={{$value || undefined}}' } } },
} as const;

const searchQuery: INodeProperties = {
  displayName: 'Search Query',
  name: 'searchQuery',
  type: 'string',
  default: '',
  placeholder: 'Siemens',
  description: 'Free-text keyword, at least 3 characters. Leave empty to filter only.',
  routing: { request: { qs: { q: '={{$value || undefined}}' } } },
};

// Generated from contracts/openapi.v1.json using the deliberate subset in
// scripts/generate-filters.mjs, with enum pickers. Regenerate with
// `npm run generate`; `npm run generate -- --check` fails CI when the contract
// has moved and searchFilters.ts has not. Versions 2 and 3 page for the user,
// so they have no Cursor filter.
const pagedSearchFilters = searchFilters.filter((filter) => filter.name !== 'cursor');

/**
 * Version 3 Search filters: version 2's plus Search Query, sorted by display
 * name the way the generator sorts (n8n's linter wants collection options in
 * alphabetical order). The sort is stable, so the generated order is kept.
 */
const searchFiltersV3: INodeProperties[] = [...pagedSearchFilters, searchQuery].sort((a, b) =>
  a.displayName.localeCompare(b.displayName, 'en'),
);

/**
 * Search Query at the top level, kept for workflows saved with versions 1 and
 * 2; version 3 has it in Filters. Moving it on version 2 would drop the saved
 * query (n8n does not keep a parameter that is no longer shown).
 */
const version1And2Fields: INodeProperties[] = [
  {
    ...searchQuery,
    displayOptions: {
      show: { '@version': [1, 2], resource: ['company'], operation: ['search'] },
    },
  },
];

/**
 * Parameters of version-1 nodes that version 2 moved into collections or
 * replaced. Shown only on version-1 nodes, so existing workflows keep their
 * saved values; see "Versions" above.
 */
const version1Fields: INodeProperties[] = [
  {
    displayName: 'Operation',
    name: 'operation',
    type: 'options',
    noDataExpression: true,
    displayOptions: { show: { ...V1, resource: ['list'] } },
    default: 'getMany',
    options: [
      {
        name: 'Get',
        value: 'get',
        action: 'Get a list',
        description: 'Get one page of companies in a list; costs 0 credits',
        routing: {
          request: {
            method: 'GET',
            url: '=/v1/lists/{{ encodeURIComponent($parameter.listId) }}',
          },
          output: { postReceive: [pairItems] },
        },
      },
      {
        name: 'Get Many',
        value: 'getMany',
        action: 'Get many lists',
        description: 'Get your lists; costs 0 credits',
        routing: {
          request: { method: 'GET', url: '/v1/lists' },
          output: {
            postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }, pairItems],
          },
        },
      },
    ],
  },
  {
    displayName: 'Options',
    name: 'listOptions',
    type: 'collection',
    default: {},
    placeholder: 'Add Option',
    displayOptions: { show: { ...V1, resource: ['list'], operation: ['get'] } },
    options: [
      {
        displayName: 'Cursor',
        name: 'cursor',
        type: 'string',
        default: '',
        description: 'Pass pagination.next_cursor from the previous page',
        routing: { request: { qs: { cursor: '={{$value || undefined}}' } } },
      },
      {
        displayName: 'Page Size',
        name: 'pageSize',
        type: 'number',
        default: 100,
        typeOptions: { minValue: 1, maxValue: 500 },
        description: 'Companies to return per page; costs 0 credits',
        routing: { request: { qs: { limit: '={{$value}}' } } },
      },
    ],
  },
  ...(['autocomplete', 'financials'] as const).map((operation): INodeProperties => ({
    displayName: 'Options',
    name: 'options',
    type: 'collection',
    default: {},
    placeholder: 'Add Option',
    displayOptions: {
      show: { ...V1, resource: ['company'], operation: [operation] },
    },
    options: [liveOption(operation)],
  })),
  {
    ...downloadFileToggle,
    displayOptions: {
      show: { ...V1, resource: ['company'], operation: ['downloadDocument'] },
    },
  },
  {
    ...autocompleteCountry,
    displayOptions: {
      show: { ...V1, resource: ['company'], operation: ['autocomplete'] },
    },
  },
  ...[financialsLineItems, financialsScope, financialsYear, financialsYears].map(
    (field): INodeProperties => ({
      ...field,
      displayOptions: {
        show: { ...V1, resource: ['company'], operation: ['financials'] },
      },
    }),
  ),
  ...[
    downloadDocumentId,
    downloadFileId,
    {
      ...downloadFetchRealtime,
      displayName: 'Fetch Realtime',
      description:
        'Whether to fetch a fresh document from the German registries before resolving the download URL. Cannot be combined with Document ID.',
    },
  ].map((field): INodeProperties => ({
    ...field,
    displayOptions: {
      show: { ...V1, resource: ['company'], operation: ['downloadDocument'] },
    },
  })),
  {
    displayName: 'Filters',
    name: 'filters',
    type: 'collection',
    placeholder: 'Add Filter',
    default: {},
    displayOptions: {
      show: { ...V1, resource: ['company'], operation: ['search'] },
    },
    options: searchFilters,
  },
];

export class FirmenData implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'FirmenData',
    name: 'firmenData',
    icon: { light: 'file:firmendata.svg', dark: 'file:firmendata.dark.svg' },
    group: ['transform'],
    version: [1, 2, 3],
    defaultVersion: 3,
    subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
    description:
      'Look up European company register data: profiles, financials, shareholders and UBO',
    defaults: { name: 'FirmenData' },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    usableAsTool: true,
    credentials: [{ name: 'firmenDataApi', required: true }],
    requestDefaults: {
      baseURL: 'https://api.firmendata.com',
      headers: { Accept: 'application/json' },
      // Without this, n8n serialises array query params through its global
      // axios default of `qs.stringify(..., {arrayFormat: 'indices'})`, so a
      // multi-value filter goes out as `rechtsform[0]=GmbH&rechtsform[1]=AG`.
      // FastAPI binds `rechtsform`, finds nothing, and applies no filter —
      // returning 200 with the *unfiltered* register. That is what made the
      // Legal Form filter appear to do nothing, and it is silent: no error,
      // just more results than you asked for.
      //
      // 'repeat' produces `rechtsform=GmbH&rechtsform=AG`, which is what the
      // API binds. The generated filters additionally comma-join their values
      // so they stay correct even if this default is ever lost.
      arrayFormat: 'repeat',
    },
    properties: [
      {
        displayName: 'Resource',
        name: 'resource',
        type: 'options',
        noDataExpression: true,
        options: [
          { name: 'Account', value: 'account' },
          { name: 'Company', value: 'company' },
          { name: 'List', value: 'list' },
        ],
        default: 'company',
      },

      // ---------------------------------------------------------------
      // Operations (alphabetical — enforced by n8n's linter)
      // ---------------------------------------------------------------
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { resource: ['company'] } },
        default: 'search',
        options: [
          {
            name: 'Autocomplete',
            value: 'autocomplete',
            action: 'Autocomplete a company name',
            description:
              'Suggest company names; costs 0 credits unless live register fetching is requested',
            routing: {
              request: { method: 'GET', url: '/v1/companies/autocomplete' },
              output: {
                postReceive: [
                  { type: 'rootProperty', properties: { property: 'data' } },
                  pairItems,
                ],
              },
            },
          },
          {
            name: 'Download Annual Accounts',
            value: 'downloadAnnualAccounts',
            action: 'Download company annual accounts',
            description:
              'Get a download URL for a filed annual-accounts file (DE and AT); costs 10 credits, downloading the same file again is free',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/companies/{{ encodeURIComponent($parameter.euId) }}/financials/documents/{{ encodeURIComponent($parameter.annualAccountsFileId) }}/download',
              },
              output: { postReceive: [downloadFile, pairItems] },
            },
          },
          {
            name: 'Download Document',
            value: 'downloadDocument',
            action: 'Download a company document',
            description:
              'Get a download URL and metadata for a German register document; costs 60 credits (70 with live fetching)',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/companies/{{ encodeURIComponent($parameter.euId) }}/documents/download',
              },
              output: { postReceive: [downloadFile, pairItems] },
            },
          },
          {
            name: 'Get',
            value: 'get',
            action: 'Get a company',
            description: 'Full profile for one company; costs 1 credit (10 with live fetching)',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/companies/{{ encodeURIComponent($parameter.euId) }}',
              },
              output: { postReceive: [pairItems] },
            },
          },
          {
            name: 'Get Financials',
            value: 'financials',
            action: 'Get company financials',
            description:
              'Multi-year financial statements, parsed into figures; costs 5 credits (20 with live fetching)',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/companies/{{ encodeURIComponent($parameter.euId) }}/financials',
              },
              output: { postReceive: [pairItems] },
            },
          },
          {
            name: 'Get History',
            value: 'history',
            action: 'Get company register history',
            description: 'Chronological register history; costs 1 credit (10 with live fetching)',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/companies/{{ encodeURIComponent($parameter.euId) }}/history',
              },
              output: { postReceive: [pairItems] },
            },
          },
          {
            name: 'Get Shareholders',
            value: 'shareholders',
            action: 'Get company shareholders',
            description:
              'Cap table from the most recent Gesellschafterliste; costs 10 credits (20 with live fetching)',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/companies/{{ encodeURIComponent($parameter.euId) }}/shareholders',
              },
              output: { postReceive: [pairItems] },
            },
          },
          {
            name: 'Get UBO',
            value: 'ubo',
            action: 'Get ultimate beneficial owners',
            description:
              'Beneficial owners resolved through ownership chains; costs 20 credits (50 with live fetching)',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/companies/{{ encodeURIComponent($parameter.euId) }}/ubo',
              },
              output: { postReceive: [pairItems] },
            },
          },
          {
            name: 'List Documents',
            value: 'listDocuments',
            action: 'List company documents',
            description:
              'Check the German register live for available documents, including older versions; costs 5 credits, Germany only',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/companies/{{ encodeURIComponent($parameter.euId) }}/documents',
              },
              output: {
                postReceive: [
                  { type: 'rootProperty', properties: { property: 'data' } },
                  pairItems,
                ],
              },
            },
          },
          {
            name: 'Search',
            value: 'search',
            action: 'Search companies',
            description:
              'Search the company registers with filters; costs 1 credit per page of up to 50 results',
            routing: {
              request: { method: 'GET', url: '/v1/companies/search' },
              send: { paginate: true },
              operations: { pagination: searchPages },
              output: {
                postReceive: [
                  { type: 'rootProperty', properties: { property: 'data' } },
                  pairItems,
                ],
              },
            },
          },
        ],
      },

      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { resource: ['account'] } },
        default: 'getCreditBalance',
        options: [
          {
            name: 'Get Credit Balance',
            value: 'getCreditBalance',
            action: 'Get the credit balance',
            description:
              'Credits left on your account and the last 7 days of spend; costs 0 credits',
            routing: {
              request: { method: 'GET', url: '/v1/account/credits' },
              output: { postReceive: [pairItems] },
            },
          },
        ],
      },

      // List operations differ by version: version 2 pages for the user and
      // emits one item per company; version 1 (below, with its other fields)
      // returns one page as a single object.
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { ...V2_PLUS, resource: ['list'] } },
        default: 'getMany',
        options: [
          {
            name: 'Get',
            value: 'get',
            action: 'Get a list',
            description: 'Get the companies in a list; costs 0 credits',
            routing: {
              request: {
                method: 'GET',
                url: '=/v1/lists/{{ encodeURIComponent($parameter.listId) }}',
              },
              send: { paginate: true },
              operations: { pagination: listPages },
              output: {
                postReceive: [
                  { type: 'rootProperty', properties: { property: 'data' } },
                  pairItems,
                ],
              },
            },
          },
          {
            name: 'Get Many',
            value: 'getMany',
            action: 'Get many lists',
            description: 'Get your lists; costs 0 credits',
            routing: {
              request: { method: 'GET', url: '/v1/lists' },
              output: {
                postReceive: [
                  { type: 'rootProperty', properties: { property: 'data' } },
                  pairItems,
                ],
              },
            },
          },
        ],
      },
      {
        displayName: 'List ID',
        name: 'listId',
        type: 'number',
        required: true,
        default: 1,
        typeOptions: { minValue: 1 },
        description: 'Identifier returned by List → Get Many',
        displayOptions: { show: { resource: ['list'], operation: ['get'] } },
      },
      {
        displayName: 'Return All',
        name: 'returnAll',
        type: 'boolean',
        default: false,
        description: 'Whether to return all results or only up to a given limit',
        displayOptions: {
          show: { ...V2_PLUS, resource: ['list'], operation: ['get'] },
        },
      },
      {
        displayName: 'Limit',
        name: 'limit',
        type: 'number',
        typeOptions: { minValue: 1 },
        default: 50,
        description: 'Max number of results to return',
        displayOptions: {
          show: {
            ...V2_PLUS,
            resource: ['list'],
            operation: ['get'],
            returnAll: [false],
          },
        },
      },

      // ---------------------------------------------------------------
      // Autocomplete
      // ---------------------------------------------------------------
      {
        displayName: 'Query',
        name: 'q',
        type: 'string',
        required: true,
        default: '',
        placeholder: 'siemens',
        description: 'Company-name fragment. At least 1 character.',
        displayOptions: {
          show: { resource: ['company'], operation: ['autocomplete'] },
        },
        routing: { request: { qs: { q: '={{$value}}' } } },
      },
      {
        // Not called "Limit": n8n's linter requires a field by that name to
        // default to 50, and this endpoint caps at 25. A typeahead wants a
        // short list anyway, so 10 is the useful default.
        displayName: 'Max Results',
        name: 'maxResults',
        type: 'number',
        required: true,
        typeOptions: { minValue: 1, maxValue: 25 },
        default: 10,
        description: 'Max number of suggestions to return (up to 25)',
        displayOptions: {
          show: { resource: ['company'], operation: ['autocomplete'] },
        },
        routing: { request: { qs: { limit: '={{$value}}' } } },
      },
      {
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        default: {},
        placeholder: 'Add Option',
        displayOptions: {
          show: { ...V2_PLUS, resource: ['company'], operation: ['autocomplete'] },
        },
        options: [autocompleteCountry, liveOption('autocomplete')],
      },

      // ---------------------------------------------------------------
      // Operations taking an eu_id
      // ---------------------------------------------------------------
      {
        displayName: 'Company ID (Eu ID)',
        name: 'euId',
        type: 'string',
        required: true,
        default: '',
        placeholder: 'DEF1103R.HRB279792B',
        description:
          'The company identifier returned by Search or Autocomplete as <code>eu_id</code>; map that field from the previous node rather than typing an ID. A German ID without its register-number suffix (e.g. DEG1207.HRB14323) is accepted when it identifies exactly one company.',
        displayOptions: {
          show: {
            resource: ['company'],
            operation: [
              'get',
              'financials',
              'shareholders',
              'ubo',
              'history',
              'listDocuments',
              'downloadDocument',
              'downloadAnnualAccounts',
            ],
          },
        },
      },

      ...(['get', 'history', 'shareholders', 'ubo'] as const).map((operation): INodeProperties => ({
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        default: {},
        placeholder: 'Add Option',
        displayOptions: {
          show: { resource: ['company'], operation: [operation] },
        },
        options: [liveOption(operation)],
      })),

      // ---------------------------------------------------------------
      // Get Financials
      // ---------------------------------------------------------------
      {
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        default: {},
        placeholder: 'Add Option',
        displayOptions: {
          show: { ...V2_PLUS, resource: ['company'], operation: ['financials'] },
        },
        options: [
          liveOption('financials'),
          financialsLineItems,
          financialsScope,
          financialsYear,
          financialsYears,
        ],
      },

      // ---------------------------------------------------------------
      // Download Document
      // ---------------------------------------------------------------
      {
        displayName: 'File Type',
        name: 'fileType',
        type: 'options',
        required: true,
        default: 'register_extract_current',
        options: [
          { name: 'Articles of Association', value: 'articles_of_association' },
          { name: 'Company Registration', value: 'company_registration' },
          { name: 'Model Protocol', value: 'model_protocol' },
          {
            name: 'Register Extract (Chronological)',
            value: 'register_extract_chronological',
          },
          {
            name: 'Register Extract (Current)',
            value: 'register_extract_current',
          },
          { name: 'Shareholder List', value: 'shareholder_list' },
        ],
        description: 'Document type to download; must match the selected Document ID',
        displayOptions: {
          show: { resource: ['company'], operation: ['downloadDocument'] },
        },
        routing: { request: { qs: { file_type: '={{$value}}' } } },
      },
      {
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        default: {},
        placeholder: 'Add Option',
        displayOptions: {
          show: {
            ...V2_PLUS,
            resource: ['company'],
            operation: ['downloadDocument'],
          },
        },
        options: [
          downloadDocumentId,
          downloadFileToggle,
          {
            ...downloadFetchRealtime,
            displayName: 'Fetch Live From Register',
            description:
              'Whether to fetch a fresh document from the German register before resolving the download URL; costs 70 credits instead of 60; cannot be combined with Document ID',
          },
          downloadFileId,
        ],
      },

      // ---------------------------------------------------------------
      // Download Annual Accounts (both versions: new in 2.7.0, so Download
      // File starts out in Options)
      // ---------------------------------------------------------------
      {
        displayName: 'Annual Accounts File ID',
        name: 'annualAccountsFileId',
        type: 'string',
        required: true,
        default: '',
        placeholder: 'file_12345',
        description:
          'From Get Financials: financial_publications[].attachment.file_id of a filing whose attachment.downloadable is true (German and Austrian companies)',
        displayOptions: {
          show: { resource: ['company'], operation: ['downloadAnnualAccounts'] },
        },
      },
      {
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        default: {},
        placeholder: 'Add Option',
        displayOptions: {
          show: { resource: ['company'], operation: ['downloadAnnualAccounts'] },
        },
        options: [annualAccountsDownloadFile],
      },

      // ---------------------------------------------------------------
      // Search
      // ---------------------------------------------------------------
      ...version1And2Fields,
      {
        displayName: 'Return All',
        name: 'returnAll',
        type: 'boolean',
        default: false,
        description: 'Whether to return all results or only up to a given limit',
        hint: 'Up to 10,000 results, 1 credit per page of 50 (up to 200 credits); at 100 requests a minute it waits and retries',
        displayOptions: {
          show: { resource: ['company'], operation: ['search'] },
        },
      },
      {
        displayName: 'Limit',
        name: 'searchLimit',
        type: 'number',
        required: true,
        typeOptions: { minValue: 1, maxValue: 1000 },
        default: 50,
        description:
          'Max number of results to return; each page of up to 50 results costs 1 credit',
        displayOptions: {
          show: {
            resource: ['company'],
            operation: ['search'],
            returnAll: [false],
          },
        },
      },
      {
        displayName: 'Filters',
        name: 'filters',
        type: 'collection',
        placeholder: 'Add Filter',
        default: {},
        displayOptions: {
          show: { ...V2_ONLY, resource: ['company'], operation: ['search'] },
        },
        options: pagedSearchFilters,
      },
      {
        displayName: 'Filters',
        name: 'filters',
        type: 'collection',
        placeholder: 'Add Filter',
        default: {},
        displayOptions: {
          show: { ...V3, resource: ['company'], operation: ['search'] },
        },
        options: searchFiltersV3,
      },

      ...version1Fields,
    ],
  };
}
