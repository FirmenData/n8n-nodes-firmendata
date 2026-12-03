import type { INodeProperties, INodeType, INodeTypeDescription } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { downloadFile, pairItems, searchPages } from './routing';
import { searchFilters } from './searchFilters';

/**
 * FirmenData node — European company register data (DE, AT, CH, GB, IE, ES, PL, CZ).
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
 * Search paginates through routing.ts's searchPages; Download File fetches
 * the presigned URL without our credential.
 */
export class FirmenData implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'FirmenData',
    name: 'firmenData',
    icon: { light: 'file:firmendata.svg', dark: 'file:firmendata.dark.svg' },
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
    description:
      'Look up European company register data: register profiles, financials, shareholders and UBO',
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
            name: 'Download Document',
            value: 'downloadDocument',
            action: 'Download a company document',
            description: 'Get a download URL and metadata for a register document',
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
            description: 'Full profile for one company',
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
            description: 'Multi-year financial statements, parsed into figures',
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
            description: 'Chronological register history',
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
            description: 'Cap table from the most recent Gesellschafterliste',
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
            description: 'Beneficial owners resolved through ownership chains',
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
              'Check the registry live for available documents, including older versions',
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
            description: 'Search the European company registers with filters',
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
        displayOptions: { show: { resource: ['list'] } },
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
        displayName: 'Options',
        name: 'listOptions',
        type: 'collection',
        default: {},
        placeholder: 'Add Option',
        displayOptions: { show: { resource: ['list'], operation: ['get'] } },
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

      // These mirror the API's published credit costs (contract operation descriptions).
      // Update this table whenever those published costs change.
      // The contract links to https://firmendata.com/en/plans for these prices.
      ...(
        [
          ['get', 10, 1],
          ['history', 10, 1],
          ['shareholders', 20, 10],
          ['ubo', 50, 20],
          ['autocomplete', 5, 0],
          ['financials', 20, 5],
        ] as const
      ).map(([operation, liveCost, normalCost]): INodeProperties => ({
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        default: {},
        placeholder: 'Add Option',
        displayOptions: { show: { resource: ['company'], operation: [operation] } },
        options: [
          {
            displayName: 'Fetch Live From Register',
            name: 'fetchRealtime',
            type: 'boolean',
            default: false,
            description:
              operation === 'financials'
                ? `Whether to check the German register or UK Companies House live for new annual accounts; costs ${liveCost} credits instead of ${normalCost}; a company already checked today (UTC) is answered from that check; no live surcharge for other companies`
                : `Whether to fetch live from the German register; costs ${liveCost} credits instead of ${normalCost}` +
                  (operation === 'autocomplete'
                    ? '; requires at least 3 characters'
                    : '; no live surcharge for Austrian or Swiss companies'),
            routing: { request: { qs: { fetch_realtime: '={{$value}}' } } },
          },
        ],
      })),
      {
        displayName: 'Download File',
        name: 'downloadFile',
        type: 'boolean',
        default: false,
        description:
          'Whether to return the file as binary data; the document call costs 60 credits (70 with live fetching), the file fetch is free, and the URL expires after 15 minutes',
        displayOptions: { show: { resource: ['company'], operation: ['downloadDocument'] } },
      },

      // ---------------------------------------------------------------
      // Autocomplete
      // ---------------------------------------------------------------
      {
        displayName: 'Country',
        name: 'country',
        type: 'options',
        default: '',
        options: [
          { name: 'All', value: '' },
          { name: 'AT', value: 'AT' },
          { name: 'CH', value: 'CH' },
          { name: 'CZ', value: 'CZ' },
          { name: 'DE', value: 'DE' },
          { name: 'ES', value: 'ES' },
          { name: 'GB', value: 'GB' },
          { name: 'IE', value: 'IE' },
          { name: 'PL', value: 'PL' },
        ],
        description: 'Restrict company-name suggestions to one country',
        displayOptions: { show: { resource: ['company'], operation: ['autocomplete'] } },
        routing: { request: { qs: { country: '={{$value || undefined}}' } } },
      },
      {
        displayName: 'Query',
        name: 'q',
        type: 'string',
        required: true,
        default: '',
        placeholder: 'siemens',
        description: 'Company-name fragment. At least 1 character.',
        displayOptions: { show: { resource: ['company'], operation: ['autocomplete'] } },
        routing: { request: { qs: { q: '={{$value}}' } } },
      },
      {
        // Not called "Limit": n8n's linter requires a field by that name to
        // default to 50, and this endpoint caps at 25. A typeahead wants a
        // short list anyway, so 10 is the useful default.
        displayName: 'Max Results',
        name: 'maxResults',
        type: 'number',
        typeOptions: { minValue: 1, maxValue: 25 },
        default: 10,
        description: 'Max number of suggestions to return (up to 25)',
        displayOptions: { show: { resource: ['company'], operation: ['autocomplete'] } },
        routing: { request: { qs: { limit: '={{$value}}' } } },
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
        placeholder: 'DEB1103R_HRB123456',
        description:
          'The company identifier returned by Search or Autocomplete as <code>eu_id</code>. A German ID without its register-number suffix (e.g. DEG1207.HRB14323) is accepted when it identifies exactly one company.',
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
            ],
          },
        },
      },

      // ---------------------------------------------------------------
      // Get Financials
      // ---------------------------------------------------------------
      {
        displayName: 'Line Items',
        name: 'details',
        type: 'boolean',
        default: true,
        description:
          'Whether to include the structured profit-and-loss and balance-sheet rows as filed. They make the response many times larger.',
        displayOptions: { show: { resource: ['company'], operation: ['financials'] } },
        routing: { request: { qs: { details: '={{$value}}' } } },
      },
      {
        displayName: 'Scope',
        name: 'scope',
        type: 'multiOptions',
        default: [],
        options: [
          { name: 'Entity Statements', value: 'entity', description: 'Single-entity Jahresabschluss' },
          { name: 'Group Statements', value: 'group', description: 'Consolidated Konzernabschluss' },
        ],
        description: 'Which statements history.by_scope carries in full; leave empty for both',
        displayOptions: { show: { resource: ['company'], operation: ['financials'] } },
        routing: { request: { qs: { scope: '={{$value?.length ? $value : undefined}}' } } },
      },
      {
        displayName: 'Year',
        name: 'year',
        type: 'number',
        typeOptions: { minValue: 0, maxValue: 2100, numberPrecision: 0 },
        default: 0,
        description: 'Only this fiscal year in each series. 0 = all. Do not combine with Years.',
        displayOptions: { show: { resource: ['company'], operation: ['financials'] } },
        routing: { request: { qs: { year: '={{$value || undefined}}' } } },
      },
      {
        displayName: 'Years',
        name: 'years',
        type: 'number',
        typeOptions: { minValue: 0 },
        default: 0,
        description:
          'Keep only the most recent N fiscal years in each series. 0 returns the full history.',
        displayOptions: { show: { resource: ['company'], operation: ['financials'] } },
        routing: { request: { qs: { years: '={{ $value || undefined }}' } } },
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
          { name: 'Register Extract (Chronological)', value: 'register_extract_chronological' },
          { name: 'Register Extract (Current)', value: 'register_extract_current' },
          { name: 'Shareholder List', value: 'shareholder_list' },
        ],
        description: 'Document type to download; must match the selected Document ID',
        displayOptions: { show: { resource: ['company'], operation: ['downloadDocument'] } },
        routing: { request: { qs: { file_type: '={{$value}}' } } },
      },
      {
        displayName: 'Document ID',
        name: 'documentId',
        type: 'string',
        default: '',
        placeholder: 'doc_12345',
        description: 'Document ID from List Documents; leave empty for the latest version',
        displayOptions: { show: { resource: ['company'], operation: ['downloadDocument'] } },
        routing: { request: { qs: { document_id: '={{$value || undefined}}' } } },
      },
      {
        displayName: 'File ID',
        name: 'fileId',
        type: 'string',
        default: '',
        placeholder: 'file_12345',
        description:
          'Stored file identifier from the company detail; cannot be combined with Document ID',
        displayOptions: { show: { resource: ['company'], operation: ['downloadDocument'] } },
        routing: { request: { qs: { file_id: '={{$value || undefined}}' } } },
      },
      {
        displayName: 'Fetch Realtime',
        name: 'fetchRealtime',
        type: 'boolean',
        default: false,
        description:
          'Whether to fetch a fresh document from the German registries before resolving the download URL. Cannot be combined with Document ID.',
        displayOptions: { show: { resource: ['company'], operation: ['downloadDocument'] } },
        routing: { request: { qs: { fetch_realtime: '={{$value || undefined}}' } } },
      },

      // ---------------------------------------------------------------
      // Search
      // ---------------------------------------------------------------
      {
        displayName: 'Search Query',
        name: 'searchQuery',
        type: 'string',
        default: '',
        placeholder: 'Siemens',
        description: 'Free-text keyword. Leave empty to filter only.',
        displayOptions: { show: { resource: ['company'], operation: ['search'] } },
        routing: { request: { qs: { q: '={{$value || undefined}}' } } },
      },
      {
        displayName: 'Return All',
        name: 'returnAll',
        type: 'boolean',
        default: false,
        // Include the billing consequences next to this choice.
        // eslint-disable-next-line n8n-nodes-base/node-param-description-wrong-for-return-all
        description:
          'Whether to return all results up to the API cap of 10,000; each page of up to 50 results costs 1 credit, up to 200 credits',
        displayOptions: { show: { resource: ['company'], operation: ['search'] } },
      },
      {
        displayName: 'Limit',
        name: 'searchLimit',
        type: 'number',
        typeOptions: { minValue: 1, maxValue: 1000 },
        default: 50,
        description:
          'Max number of results to return; each page of up to 50 results costs 1 credit',
        displayOptions: {
          show: { resource: ['company'], operation: ['search'], returnAll: [false] },
        },
      },
      {
        displayName: 'Filters',
        name: 'filters',
        type: 'collection',
        placeholder: 'Add Filter',
        default: {},
        displayOptions: { show: { resource: ['company'], operation: ['search'] } },
        // Generated from contracts/openapi.v1.json using the deliberate subset
        // in scripts/generate-filters.mjs, with enum pickers. Regenerate
        // with `npm run generate`; `npm run generate -- --check` fails CI when
        // the contract has moved and this file has not.
        options: searchFilters,
      },
    ],
  };
}
