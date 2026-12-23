# n8n-nodes-firmendata

An [n8n](https://n8n.io) community node for [firmendata](https://firmendata.com) —
company register data for Germany, Austria, Switzerland, the United Kingdom,
Ireland, Spain, Poland, Czechia, Belgium, Latvia, Denmark, Norway, Estonia,
France, Lithuania and Finland: profiles, annual financial statements,
shareholders, UBO chains and register history, plus polling triggers for new
companies and insolvency notices.

[![npm](https://img.shields.io/npm/v/n8n-nodes-firmendata)](https://www.npmjs.com/package/n8n-nodes-firmendata)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE.md)

## Quick start

Install the node: follow the [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/)
and enter `n8n-nodes-firmendata` as the npm package name. Then:

1. **Credential.** Create an API key at [Account → API Keys](https://firmendata.com/en/developer/api-keys)
   (every account gets **800 free credits every month**, plus a one-time **1,000 credits**
   with its first API call). In n8n, add a
   **FirmenData API** credential, paste the key and press **Test**; the test
   calls Autocomplete and costs 0 credits.
2. **Find a company.** Add a **FirmenData** node, choose **Company →
   Autocomplete**, enter a name such as `siemens` and set **Max Results** to 1.
   It costs 0 credits and returns the company's **Company ID** as `eu_id`.
3. **Get its profile.** Add a second FirmenData node with **Company → Get** and
   set **Company ID** to the expression `{{ $json.eu_id }}`. It costs 1 credit
   per input item.

**Company ID** is firmendata's `eu_id`, for example `DEF1103R.HRB279792B`.
Take it from Search or Autocomplete (map `{{ $json.eu_id }}`) rather than
typing a register number.

## Costs at a glance

| Operation | Credits | With **Fetch Live From Register** |
|---|---|---|
| Company → **Autocomplete** | 0 | 5 |
| Company → **Search** | 1 per page of up to 50 results; Return All up to 200 | 5 per page with the **Fetch Realtime** filter |
| Company → **Get** | 1 | 10 |
| Company → **Get History** | 1 | 10 |
| Company → **Get Financials** | 5 | 20 |
| Company → **Get Shareholders** | 10 | 20 |
| Company → **Get UBO** | 20 | 50 |
| Company → **List Documents** (Germany only) | 5 | — |
| Company → **Download Document** (Germany only) | 60 | 70 |
| Company → **Download Annual Accounts** (DE, AT) | 10; the same file again is free | — |
| Account → **Get Credit Balance** | 0 | — |
| List → **Get Many**, **Get** | 0 | — |
| **FirmenData Trigger** | 1 per page with events; each poll that finds events costs at least 1 | — |

Every account gets **800 free credits every month**, plus a one-time **1,000 credits** with
its first API call (accounts with a confirmed email). Failed requests (4xx/5xx)
are never charged; fetching a downloaded file (**Download File**) is free. The
live surcharge applies to German companies and, on Get, Get History, Get UBO
and Get Financials, to UK companies (Companies House); companies of other
countries have no live surcharge. **Account → Get Credit Balance** shows what is
left. See the [plans page](https://firmendata.com/en/plans) for all prices.

n8n runs a node once per input item: 50 search results connected to Get UBO
make 50 Get UBO calls, 1,000 credits. Lower the Search **Limit** first (Limit
10: 1 + 10 × 20 = 201 credits).

## Limits

### Many items and rate limits

The API allows **5 requests per second** and **100 requests per minute** per
account — all API keys and workflows of the account together. n8n sends one
request per input item straight after another, so a node that gets more than a
few items fails with HTTP 429 ("The service is receiving too many requests
from you").

For more than a handful of items, open the FirmenData node's **Settings →
Request Options → Batching** and set **Items per Batch** to **5** and **Batch
Interval (ms)** to about **3,100**. That keeps the node below both limits
(about 97 requests a minute). Other workflows using the same account count
toward the same limits.

**Search** and **List → Get** follow their pages themselves: when a page is
answered with 429 they wait as the API asks (or 1, 2, 4, 8, 16 seconds) and
retry the same page, up to five times. A Search with **Return All** can make
200 requests, twice the per-minute limit, so it takes a few minutes.

### Search size

**Return All** follows every page up to the API cap of 10,000 results; tighten
the filters when the cap is reached. **Limit** accepts 1–1,000 results.

## Operations

### Company

| Operation | What it returns |
|---|---|
| **Autocomplete** | One item per company-name suggestion, from **1 character**, optionally restricted by **Country** in Options (All, DE, AT, CH, GB, IE, ES, PL, CZ, BE, LV, DK, NO, EE, FR, LT or FI). Costs 0 credits unless live register fetching is requested. |
| **Download Annual Accounts** | A single object with a download URL and metadata for one filed annual-accounts file (Jahresabschluss, Konzernabschluss) of a German or Austrian company; enable **Download File** in Options to also return the file in binary property `data` |
| **Download Document** | A single object with a download URL and document metadata (German companies); enable **Download File** in Options to also return the file in binary property `data` |
| **Get** | A single company profile |
| **Get Financials** | A single object with multi-year financial statements. In Options, **Line Items** defaults to on (also when not added); turn it off for headline figures and top-level positions only. **Scope** selects entity and/or group statements in `history.by_scope` (empty = both). **Year** selects one fiscal year (0 = all); do not combine it with **Years**, which shortens the history. |
| **Get History** | A single object with chronological register history |
| **Get Shareholders** | A single cap table from the most recent Gesellschafterliste (GmbH/UG) |
| **Get UBO** | A single object with ultimate beneficial owners and ownership chains |
| **List Documents** | One item per available document of a German company, including older versions, with labels, dates and availability information; other countries return none and are not charged |
| **Search** | One item per company, with filters for country, region, canton, legal form, legal form category, legal status, register court, federal state, city, industry, VAT ID, financial figures, founding date and more. |

All Company Get operations, List Documents, Download Document and Download
Annual Accounts take a **Company ID (`eu_id`)**, returned by Search and
Autocomplete.
An incomplete German ID without its register-number suffix or branch-court
part (for example, `DEG1207.HRB14323` or `DER2707.HRB3910`) resolves when it
identifies exactly one company. Responses always return the canonical `eu_id`.
Ambiguous IDs return HTTP 409 with problem type `ambiguous-company-id` and a
`candidates` array containing each match's `eu_id`, `name` and `is_deleted`.

#### Search

Search defaults to **Return All: off** and **Limit: 50**. Each page of up to 50
results costs **1 credit**; a limit of 120 can therefore cost 3 credits.
**Return All** can cost **200 credits**. Later pages continue the same filtered
search automatically. **Search Query** (in **Filters** on node version 3) needs
at least 3 characters.

Only filters you add are sent. Yes/no filters offer **Any**, **Yes** and **No**;
Any leaves that filter unset. Numeric filters send the value you choose,
including zero. Date filters send calendar dates (`YYYY-MM-DD`).

**Company Name** (at least 3 characters) is matched by words: a company matches
when its name starts with the query or contains every query word, and legal
forms are ignored (`Siemens AG` finds `Siemens Aktiengesellschaft`). Leave
**Company Name Match** out for that API default (**Words**); add it and choose
**Prefix** for names that start with the query only.

**Region** selects regions in any country (federal states, provinces,
voivodeships, counties), listed as `DE/Bayern`, `PL/Mazowieckie` and so on;
the API receives the region key (`DE-BY`, `PL-14`). **Canton**, **Federal
State**, **Region** and **City** are OR-merged into one location filter.
**Legal Form Category** selects a cross-country group such as Limited Company
(GmbH, UG, Ltd, s.r.o., sp. z o.o.).
A few legal-form and insolvency labels that n8n's title-casing would garble
(for example Česká tisková kancelář) are shown in English; the value sent is
the official one.
Sorting by **Name** defaults to ascending unless **Sort Direction** is set.
Company profiles, search hits and autocomplete hits include `country_code`
(`DE`, `AT`, `CH`, `GB`, `IE`, `ES`, `PL`, `CZ`, `BE`, `LV`, `DK`, `NO`, `EE`, `FR`, `LT` or `FI`); search hits also include
`registered_seat`.

**Company Size** accepts multiple selections: Micro (`kleinst`, § 267a HGB),
Small (`klein`, § 267 (1) HGB) and Medium-Sized (`mittelgross`, § 267 (2) HGB).

#### Fetch Live From Register

**Fetch Live From Register** is an optional setting on Get, Get Financials,
Get History, Get Shareholders, Get UBO, Autocomplete and Download Document. It
requests current information from the German register (and, for UK companies
on Get, Get History, Get UBO and Get Financials, from Companies House). Live prices per call are **10 credits**
for Get or Get History (normally 1), **20** for Get Financials (normally 5) or
Get Shareholders (normally 10), **50** for Get UBO (normally 20), and **5** for
Autocomplete (normally 0); see the
[plans page](https://firmendata.com/en/plans). Companies of other countries
have no live surcharge. Live Autocomplete requires at least 3 characters and
runs only for all countries or DE.
On Get Financials it checks for new annual accounts in the German register or,
for UK companies, at Companies House; a German company already checked that day
(UTC) is answered from that check at the live price.

#### Download Document

Register documents exist for German companies only. For a specific document
version, pass its `document_id` from List Documents
and select the matching **File Type**. **Document ID** cannot be combined with
**File ID** or **Fetch Live From Register**. Register extracts have no `document_id`;
download them by **File Type**. The download response includes `document_id`
and `label`. **Download File** defaults to off. The document call costs
**60 credits**, or **70** with live fetching
([document prices](https://firmendata.com/en/plans)); fetching the file is free.
The signed URL stays valid for **1 day**. When downloading the file,
the node retains the JSON metadata and adds binary property `data`, using the
English or German file name and the file's content type.

#### Download Annual Accounts

Downloads one filed annual-accounts file of a German (Unternehmensregister,
HTML/XHTML) or Austrian (Firmenbuch, XML or PDF) company. **Annual Accounts
File ID** comes from **Get Financials**: `financial_publications[].attachment.file_id`
of a filing whose `attachment.downloadable` is `true`. The call costs **10
credits**; downloading a file you downloaded before (here or on firmendata.com)
is free. Other countries and files that cannot be served return 404, which
costs nothing. The signed URL stays valid for **1 day**. **Download File**
(in Options, off by default) adds binary property `data` with the response's
`file_name` and `content_type`; fetching the file is free. Austrian files carry
the Firmenbuch's CC BY 4.0 credit in `attribution`: keep it with the file
wherever you pass it on.

### Account

| Operation | What it returns |
|---|---|
| **Get Credit Balance** | A single object with `balance`, split into `free_monthly` and `purchased`, the monthly allowance, the next reset and `spent_last_7_days`. Costs 0 credits, also at a balance of 0. |

### List

Both operations cost **0 credits**. Lists are created and edited in the web app.

| Operation | What it returns |
|---|---|
| **Get Many** | One item per list you own, with its ID and name |
| **Get** | One item per company in the selected **List ID**. **Return All** reads the whole list; otherwise **Limit** (default 50) caps it. The node follows the API's pages itself. |

### Typical flow

Search emits one n8n item per company. Connect it directly to Get UBO for a KYC
or onboarding check; n8n runs the next node for each item. With Limit 10 this
costs 1 + 10 × 20 = **201 credits**; turn on batching (see
[Many items and rate limits](#many-items-and-rate-limits)) before raising the
Limit:

```text
FirmenData: Search (Legal Status: Insolvent, Total Assets Min: 1000000, Limit: 10)
  → one item per company
  → FirmenData: Get UBO (Company ID = {{ $json.eu_id }})
```

Small and medium-sized German companies generally file abridged accounts
without a profit-and-loss statement or headcount. **Total Assets** is a useful
size filter when revenue or employee figures are absent.

The Company node is also usable as an **AI tool**.

### Not exposed

- Subscriptions and webhooks: use n8n's **HTTP Request** node or the
  [Python SDK](https://github.com/FirmenData/firmendata-python) /
  [TypeScript SDK](https://github.com/FirmenData/firmendata-node).
- Specialist search filters such as CPV codes and average board birth year:
  use the HTTP Request node or SDKs when needed.
- Pickers for lists and companies: enter the List ID and map the Company ID.

## FirmenData Trigger (Beta)

Add **FirmenData Trigger**, select your **FirmenData API** credential, choose an
**Event** and configure n8n's **Poll Times** schedule.

| Event | Feed | Filters |
|---|---|---|
| **New Company** | `/v1/feeds/new-companies` | Country (DE, AT, CH, GB, IE, ES, PL, CZ, BE, LV, DK, NO, EE, FR, LT or FI; leave it out for all), Federal State, Canton, Register Court, Legal Form, Industry |
| **Insolvency Notice** | `/v1/feeds/insolvencies` | Country (DE by default, AT, CH, GB, IE, ES, PL, CZ, BE, LV, DK, NO, EE, FR, LT or FI; Danish insolvency notices are not loaded yet, so DK returns none), Federal State, Canton, Register Court, Legal Form, Industry, Category |

The first scheduled poll starts from now. Changing the event or filters starts
a new stream from now. Events appear after a short release delay.
**Fetch Test Event** instead checks the last day, requests just one event and
does not read or change the live workflow's saved position. An empty day
returns no test event.

**Register Court** selects German Registergericht or Austrian Firmenbuch courts;
several selections match any of them. Use **Canton** for Swiss companies. On the
insolvency feed this is the company's register court, not the insolvency court.
**Schuldenruf** notices are included only when explicitly selected in **Category**.

**Page Size** (in Options) controls events per page (1–100, default **50**). Each poll follows
at most **10 pages**, so a page size of 1 can still cost 10 credits in one poll.
Each page with events costs **1 credit**; empty pages are free. Duplicate-only
pages still cost 1 credit. Remaining pages continue on the next scheduled poll.
Every poll that finds events costs at least 1 credit: polling hourly costs about
**24 credits a day**, polling every minute up to **1,440 a day**.
The trigger emits one item per event, preserving its `id`, `type`, `company`
and other fields. Empty polls emit no items.

The trigger remembers the most recent **2,000 event IDs** to suppress repeats.
For permanent deduplication, persist `id` in your workflow before performing an
action. It keeps the continuation cursor between polls; n8n saves poll static
data only when items are emitted, so empty polls alone do not durably advance
that position. When a later page of a poll fails (for example with HTTP 429),
the poll emits the events fetched before it and the next poll continues after
the last page that succeeded, so no event is lost or emitted twice. A failed
first page emits nothing and changes nothing.

A position older than seven days expires. The trigger automatically resumes
from **seven days ago plus ten minutes**, retaining remembered event IDs and
logging a warning. Events outside that recovery window cannot be recovered
through the feed. Manual tests do not save workflow static data.

## Credentials

The **FirmenData API** credential takes an API key from
[Account → API Keys](https://firmendata.com/en/developer/api-keys). **Test** calls
Autocomplete and costs 0 credits. API requests identify this package with
`X-FirmenData-Client: n8n-node/<version>`.

## Compatibility

Tested against n8n 2.x with `n8nNodesApiVersion: 1`. Requires Node.js 20.15+.
The package has no runtime dependencies. Company, Account and List operations
use n8n's declarative routing; the trigger uses its authenticated HTTP helper.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [FirmenData API reference](https://api.firmendata.com/v1/docs)
- [Python SDK](https://github.com/FirmenData/firmendata-python)
- [TypeScript SDK](https://github.com/FirmenData/firmendata-node)

## Node versions

New nodes are **version 3**. Version 3 is version 2 with **Search Query** moved
into Search's **Filters**:

| Operation | Version 2 (top level) | Version 3 |
|---|---|---|
| Company → Search | Search Query | Filters → Search Query |

Workflows saved with version 2 keep working unchanged; to move one to version
3, add a new FirmenData node and set the query in its Filters.

Version 2 keeps optional parameters in **Options** and **Filters** collections,
pages **List → Get** for you and has no manual Search cursor. Workflows saved
with version 1 keep working unchanged; to move one to version 2 or 3, add a new
FirmenData node and set the moved parameters in its Options. What moved from
version 1:

| Operation | Version 1 (top level) | Version 2 |
|---|---|---|
| Company → Autocomplete | Country | Options → Country |
| Company → Get Financials | Line Items, Scope, Year, Years | Options |
| Company → Download Document | Document ID, File ID, Fetch Realtime, Download File | Options (Fetch Realtime is **Fetch Live From Register**) |
| Company → Search | Filters → Cursor | removed: Return All and Limit page for you |
| List → Get | Options → Cursor, Page Size; one item per page | **Return All** / **Limit**; one item per company |
| Trigger, New Company | Country | Filters → Country (leave it out for all countries) |
| Trigger | Page Size | Options → Page Size |

FirmenData Trigger is at version 2 (the trigger rows above). Account → Get
Credit Balance and Company → Download Annual Accounts (2.7.0) are the same in
all versions; Download Annual Accounts keeps **Download File** in Options there
too.

## Development

```bash
npm install
npm run dev
npm run generate
npm run lint
npm test
npm run build
```

Search and trigger filters are generated from `contracts/openapi.v1.json` into
`nodes/FirmenData/searchFilters.ts` and `nodes/FirmenDataTrigger/feedFilters.ts`.
The node deliberately exposes a subset of the API; omitted parameters and
reasons are in `scripts/generate-filters.mjs`. Node-specific descriptions and
label handling live in that generator. `npm run generate` also writes
`nodes/version.ts` from the package version.

To pick up an API change, copy in the new contract and run `npm run generate`.
Both `npm test` and `npm run build` check that generated files are current.
Tests use mocked HTTP responses and make no live API calls.

## License

[MIT](LICENSE.md)
