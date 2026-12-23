# Changelog

## 2.12.0 (2026-12-23)

- Finland (FI) is public: selectable in Autocomplete **Country**, the Search
  **Country**, **Register Type** (`FI-YTJ`), **Legal Form** (Finnish forms
  such as Osakeyhtiö) and **Region** (the 19 Finnish regions, e.g.
  `FI/Uusimaa`) filters, and the Trigger **Country** (New Company, Insolvency
  Notice) with the Finnish insolvency **Category** values.
- The bundled contract is refreshed from the API; it has no changes other than
  Finland. Finnish company profiles carry an `fi_register` block with the
  Finnish register details. Financial figures are available for Finnish
  companies that filed their annual accounts in digital form.

## 2.11.0 (2026-12-22)

- Lithuania (LT) is public: selectable in Autocomplete **Country**, the Search
  **Country**, **Register Type** (`LT-JAR`), **Legal Form** (Lithuanian forms
  such as Uždaroji akcinė bendrovė) and **Region** (the Lithuanian counties,
  e.g. `LT/Vilniaus Apskritis`) filters, and the Trigger **Country** (New
  Company, Insolvency Notice) with the Lithuanian insolvency **Category**
  values. Legal forms that n8n's title-casing would garble are shown in
  English (Viešoji įstaiga as Public Institution (LT)); the value sent stays
  the official one.
- Search **Legal Form** also offers the new legal forms of Polish public
  bodies, such as Uczelnia publiczna.
- The bundled contract is refreshed from the API. Lithuanian company profiles
  carry an `lt_register` block with the Lithuanian register details. Profiles
  also have a `pl_public_body_register` field, filled for Polish public
  bodies, and list the officers of French companies.

## 2.10.0 (2026-12-16)

- France (FR) is public: selectable in Autocomplete **Country**, the Search
  **Country**, **Register Type** (`FR-SIREN`), **Legal Form** (French forms
  such as SAS, société par actions simplifiée) and **Region** (the French
  regions, e.g. `FR/Bretagne`) filters, and the Trigger **Country** (New
  Company, Insolvency Notice) with the French insolvency notice **Category**
  values.
- The bundled contract is refreshed from the API. French company profiles
  carry an `fr_register` block with the French register details.

## 2.9.0 (2026-12-16)

- Estonia (EE) is public: selectable in Autocomplete **Country**, the Search
  **Country**, **Register Type** (`EE-AR`), **Legal Form** (Estonian forms
  such as Osaühing) and **Region** (the Estonian counties, e.g. `EE/Harju`)
  filters, and the Trigger **Country** (New Company, Insolvency Notice) with
  the Estonian bankruptcy notice **Category** values.
- The bundled contract is refreshed from the API. Its new `ust_id_nr` search
  parameter is a second spelling of `ust_idnr` and is not added as a field:
  **VAT Number (USt-IdNr)** already sends it.

## 2.8.0 (2026-12-14)

Changes asked for in the third n8n verification review, as **node version 3**
of FirmenData. Saved workflows of versions 1 and 2 keep working unchanged; new
nodes are version 3. FirmenData Trigger stays at version 2.

### Node version 3 (FirmenData)

- **Company → Search**: **Search Query** moved into **Filters** (n8n wants
  optional fields in a collection). It sends the same `q` as before; leave it
  out to filter only. Versions 1 and 2 keep Search Query at the top level, so
  their saved queries are not lost.
- Everything else is the same as in version 2.

### All versions

- **Max Results** (Autocomplete) and **Limit** (Search) are marked required.
  They always have a value, so nothing changes in how they behave.
- The codex files name the node's current version (`nodeVersion` 3.0 for
  FirmenData, 2.0 for FirmenData Trigger; was 1.0).

### Checks

- `npm test` pins the submission scanner to
  `@n8n/scan-community-package@1.6.1` and fails on any scanner warning, not
  only on errors. Tests fail if a version-3 field is optional at the top level
  or a codex `nodeVersion` differs from the node's default version.

## 2.7.0 (2026-12-11)

Fixes from the FirmenData API review (December 2026). Additive: saved
workflows of both node versions keep working unchanged.

### New operations (both node versions)

- **Company → Download Annual Accounts**: a download URL and metadata for one
  filed annual-accounts file of a German or Austrian company
  (`GET /v1/companies/{eu_id}/financials/documents/{file_id}/download`).
  **Annual Accounts File ID** comes from Get Financials
  (`financial_publications[].attachment.file_id` where
  `attachment.downloadable` is true). 10 credits; the same file again is free;
  the URL stays valid for 1 day. **Download File** in Options returns the file
  as binary property `data`, named and typed from the response's `file_name`
  and `content_type`.
- **Account → Get Credit Balance** (`GET /v1/account/credits`): credits left,
  split into free monthly and purchased, and the last 7 days' spend. Free.

### Rate limits and polling

- **Search** and **List → Get** wait and retry a page answered with HTTP 429
  (the wait the API asks for, else 1, 2, 4, 8, 16 s; at most five retries,
  each wait at most a minute), so a long **Return All** no longer fails
  halfway with nothing returned. The Return All hint names the limit of 100
  requests per minute.
- **FirmenData Trigger**: when a later page of a poll fails (for example with
  HTTP 429), the poll emits the events fetched before it and saves the
  position after the last good page; nothing is lost or emitted twice, and
  paid pages are not fetched again. A failed first page still emits nothing
  and changes nothing.
- The trigger's **Event** description says what polling costs: every poll
  that finds events costs at least 1 credit (hourly about 24 a day, every
  minute up to 1,440).

### Descriptions

- Every Company operation states its credit cost in its description (live
  price in parentheses); List Documents and Download Document say they cover
  Germany only.
- The credential help says every account gets 800 free credits every month
  (was: the free plan includes 100 credits).
- Download Document's **Download File**: the signed URL stays valid for 1 day
  (was: 15 minutes).
- **Company Name** (Search filter) describes the API's word matching, which
  ignores legal forms. **Company Name Match** keeps its default (Prefix) so
  saved workflows are unchanged, and says that leaving the filter out uses the
  API default, Words.
- **Search Query** says it needs at least 3 characters; the **Company ID**
  placeholder is a real ID (`DEF1103R.HRB279792B`).

### README

- Starts with a three-step quick start (credential, Autocomplete, Get), then
  **Costs at a glance** and **Limits**, including **Many items and rate
  limits**: 5 requests per second and 100 per minute per account, and the
  batching settings (5 items per batch, about 3,100 ms apart). Node versions
  and development moved to the end.
- The typical-flow example states its cost (Limit 10: 201 credits) instead of
  silently costing 1,000 credits.

## 2.6.0 (2026-12-10)

- Norway (NO) is public: selectable in Autocomplete **Country**, the Search
  **Country**, **Register Type** (`NO-ENH`), **Legal Form** (Norwegian forms
  such as Aksjeselskap) and **Region** (the Norwegian counties, e.g.
  `NO/Oslo`) filters, and the Trigger **Country** (New Company, Insolvency
  Notice) with the Norwegian insolvency **Category** values.
- The bundled contract is refreshed from the API.

## 2.5.0 (2026-12-10)

- Denmark (DK) is public: selectable in Autocomplete **Country**, the Search
  **Country**, **Register Type** (`DK-CVR`), **Legal Form** and **Region**
  filters, and the Trigger **Country** (New Company, Insolvency Notice; Danish
  insolvency notices are not loaded yet, so that feed returns none for DK).
  Replaces the 2.4.0 note that Denmark stays hidden.
- The bundled contract is refreshed from the API. The API's contract now
  leaves out countries that are not public itself, so the generator holds no
  country back any more.

## 2.4.0 (2026-12-08)

Changes asked for in the n8n verification review, as **node version 2**, plus
the countries and filters of the current v1 API contract (1.3.0). Workflows
saved with version 1 keep working unchanged; new nodes are version 2.

### Node version 2 (FirmenData and FirmenData Trigger)

- Optional parameters live in collections. Get Financials: **Line Items**,
  **Scope**, **Year** and **Years** are in Options. Download Document:
  **Document ID**, **File ID**, **Download File** and **Fetch Live From
  Register** (was Fetch Realtime) are in Options. Autocomplete: **Country** is
  in Options. Trigger: the New Company **Country** is in Filters (leave it out
  for all countries) and **Page Size** is in Options.
- **List → Get** pages for you: **Return All** reads the whole list, otherwise
  **Limit** (default 50) caps it. It emits one item per company, not one page
  object; the Cursor and Page Size options are gone.
- **Search** has no Cursor filter; Return All and Limit already page.
- The trigger's Feed Status notice is gone (n8n never showed its text). The
  start point is in the Event description; credit costs stay in the Page Size
  hint and the README.
- Version 1 nodes keep their top-level fields. The README lists what moved.

### Countries and filters (both versions)

- Poland (PL), Belgium (BE) and Latvia (LV) are selectable in the Search and
  Trigger **Country** filters and Autocomplete **Country**, with their legal
  forms and register types (`PL-KRS`, `BE-KBO`, `LV-UR`). Denmark stays hidden
  until launch.
- Search adds **Region** (federal states, provinces, voivodeships and counties
  of every country, shown as `DE/Bayern`, sent as `DE-BY`) and **Legal Form
  Category** (cross-country groups such as Limited Company).
- Insolvency **Category** adds the Polish, Latvian, Spanish, Czech and UK/Irish
  notice types.
- Labels that n8n's title-casing garbled (for example "ČEská Tisková
  Kancelář") are shown in English; the values sent are unchanged, so saved
  workflows are unaffected.
- Live-fetch descriptions name the UK (Companies House) where it applies and
  say that other countries have no live surcharge.

### Response additions (from the contract)

- Company profiles of Latvian companies include `lv_register`, with quarterly
  employee counts and the tax rating. `company_number` carries the Latvian
  registration number. Belgian `be_register` adds `seat_country`, LEI data
  adds `ultimate_parent`, and contact data can carry `direct_marketing_notice`.
- Legal status events can name the Latvian register (`urlv`) among their
  `sources`.

### Tooling

- The submission gate runs scanner `@n8n/scan-community-package@1.6.0` (was
  1.5.0).

## 2.3.0 (2026-12-04)

Regenerated from the updated v1 API contract. **Additive, non-breaking changes:**

- Ireland (IE), Spain (ES) and Czechia (CZ) are now selectable in the Search
  and Trigger **Country** filters and in Autocomplete **Country**. **Register
  Type** adds `IE-CRO`, `ES-RM` and `CZ-VR`, and **Legal Form** adds the
  Irish, Spanish and Czech legal forms, such as Sociedad Limitada or
  Společnost s ručením omezeným.
- **Legal Status** adds `inactive`: the register shows the company as closed
  or dormant without a deletion, and the company can be reopened. It also
  appears in company profiles, search hits and feed companies.
- Company profiles of Czech companies include `cz_register` (identification
  number, register part, file number and court, objects of business, activity
  codes and employee size class).
- For Irish companies, `industry_categorization.wz_2025_codes` entries carry
  `register_industry`, the register's own NACE Rev. 2 class.
- `es_register.status_kind` adds `moved` (seat moved to another province).
- Shareholders of a KG read from the commercial register carry `role`
  (limited or general partner) and `source` (`register` or
  `gesellschafterliste`).

## 2.2.2

Passes the current n8n community-node verification scanner. No API changes.

- Filter dropdown labels are title-cased (for example "Frankfurt Am Main",
  "Ausländische Rechtsform (HRA)"). The values sent to the API keep the
  official register spelling, so saved workflows are unaffected.
- Trigger: **Page Size** now defaults to **50** (was 100). Workflows that kept
  the default page through new events in pages of 50; set 100 to restore the
  old behaviour. Each page with events still costs 1 credit.
- Credit details for Return All and Page Size are shown as hints under the
  field.

## 2.2.1

- United Kingdom (GB) is now selectable in the country filter, with its legal forms.

## 2.2.0

Regenerated from the updated v1 API contract. **Additive, non-breaking changes:**

- Get Financials: new **Fetch Live From Register** option checks the German
  register, or Companies House for a UK company, for new annual accounts
  before answering. A live call costs 20 credits instead of 5; other companies
  incur no live surcharge. Live financials fetches make one register check per
  company per day: a German company already checked today (UTC) is answered
  from that check, at the live price, without another register request.
- Live fetches have a time limit of about 75 seconds. When a German register
  fetch exceeds it, the response carries the stored data with
  `freshness.realtime_fetching_status` set to `platform_unavailable` while the
  fetch finishes in the background; a retry a minute later usually returns the
  new data.
- UK (GB) companies: company operations accept UK company IDs, and live
  fetching on Get and Get History refreshes them from Companies House. Company
  detail adds `company_number`, `uk_filing_status`, `payment_practices`,
  `disqualified_officers` and `charity` (the Register of Charities for England
  and Wales), with UK charity legal forms such as Charitable trust (UK).
  Search adds **Jurisdiction**, the home jurisdiction of overseas entities and
  UK establishments of overseas companies, and **Company Name Match** (Words or
  Prefix). The Trigger's Insolvency Notice categories include the UK
  procedures (Administration, Company voluntary arrangement, Creditors'
  voluntary liquidation, Moratorium, Receivership, Winding-up order and more).
- Irish (IE) and Spanish (ES) companies: Get Financials returns no figures for
  them, explains why in `coverage`, and is not charged; company detail adds
  `ie_filing_status` and `es_register`.
- Get History: a departed officer carries `reason` (`dissolution` when the
  member held office until the company was dissolved).
- Company detail adds `vat_check` (the latest check of the VAT ID against the
  EU VIES system), `authorised_signatories` (Prokura, Swiss
  Zeichnungsberechtigte), `auditors` (the statutory auditor where the register
  names one) and `procurement_notices` (EU public procurement notices naming
  the company as buyer or winner, newest first, at most 50), plus
  `attribution`, `data_coverage` and `founded_at`.

## 2.1.0

Regenerated from the updated v1 API contract. **Additive, non-breaking changes:**

- Company lookups accept German IDs without their register-number suffix or
  branch-court part when unique; responses retain the canonical `eu_id`.
  Ambiguous IDs return HTTP 409 (`ambiguous-company-id`) with candidate IDs,
  names and deletion status through n8n's default API error handling.
- Get Financials: **Scope** selects entity statements (Jahresabschluss), group
  statements (Konzernabschluss), or both by default. **Year** selects a single
  fiscal year; leave it at 0 for all years and do not combine it with **Years**.
- Updated responses include financial history by scope, group-account
  references, previous registration and additional classification information.

## 2.0.0

### Breaking changes

- **Search, Autocomplete and List Documents return one n8n item per result.**
  Migration: remove any Split Out step for `data`, and read fields directly
  from each item, for example `{{ $json.eu_id }}`. Empty results emit no items.
  Response-envelope metadata is no longer included in these items. Search now
  uses **Return All** (off by default) and **Limit** (50 by default, 1–1,000).
  Each page of up to 50 results costs 1 credit; Return All stops at 10,000
  results and can cost 200 credits. Migration: use Limit to bound credit use
  and remove any manual cursor loop when using automatic pagination.
- **Include Line Items is replaced by Line Items**, enabled by default, and
  sends `details=true|false`. Migration: select **Line Items: off** to keep a
  lean financial response; recreate expressions on the new `details` field.
- Trigger **Limit** is renamed **Page Size**, with a default of 100 for new
  nodes. Migration: existing values are retained under the same parameter
  name; review page size and schedule because each poll follows up to 10
  pages and each page with events costs 1 credit.
- Search boolean filters now offer **Any / Yes / No**. Migration: review saved
  filters and choose Any to omit a filter, Yes to send true or No to send
  false. Saved false values now filter for No instead of being silently
  omitted. Explicit numeric zero values are also now sent; remove filters
  that should not constrain a search.

### Added and fixed

- New **FirmenData Trigger** for Beta New Company and Insolvency Notice feeds,
  with country, federal state/canton, register court, legal form, industry and
  insolvency category filters. Register Court supports German and Austrian
  courts and means the company's register court on insolvency notices.
- Expired feed positions automatically resume from seven days ago plus ten
  minutes, keeping recent event IDs and warning in the log. Deduplication
  retains 2,000 IDs; failed pages do not consume undelivered events.
- Manual Fetch Test Event checks one event from the last day without reading
  or changing saved workflow state.
- Autocomplete supports one or more characters and an optional Country picker
  (All, DE, CH or AT). Search pickers support Austria, its federal states,
  legal forms and courts, plus the Other Services industry.
- Search exposes VAT ID, preserves official register label spelling and
  formats dates as `YYYY-MM-DD`, including picker values with time offsets.
- New free **List** resource with Get Many (one item per list) and Get (one
  response object containing a page of companies and pagination metadata).
- Optional **Fetch Live From Register** on Get, History, Shareholders, UBO and
  Autocomplete, with operation-specific credit costs.
- Download Document optionally returns the file in binary property `data`,
  preserving metadata. The free file fetch sends no API authorization header;
  signed URLs expire after 15 minutes.
- All API calls and credential tests identify the package and version via
  `X-FirmenData-Client`. API problem messages remain visible for authentication,
  credit, missing-resource, validation and rate-limit failures.
- Tested against n8n 2.x. Publication checks that the tag equals the package
  version. These changes include the previously unpublished 1.3.0 work.

## 1.2.1

Regenerated from the updated API contract. **Additive, non-breaking change:**

- Search: **Company Size** now includes **Micro** (`kleinst`,
  Kleinstkapitalgesellschaft under § 267a HGB), alongside Small (`klein`)
  and Medium-Sized (`mittelgross`). The filter description now references
  § 267 / § 267a HGB.

## 1.2.0

Regenerated from API contract 1.2.0. **Additive, non-breaking changes:**

- Get, Search and Autocomplete: required `country_code` (`DE` or `CH`) in
  company profiles and hits, also present on list rows.
- Search: **Country** and multi-select **Canton** filters; cantons are
  OR-merged with **Federal State**. **Legal Form** includes Swiss forms such
  as `AG (CH)` and `GmbH (CH)`. Hits include `registered_seat`; sorting by
  name now defaults to ascending.
- List Documents: new live registry check listing available documents,
  including older versions, with labels, dates, stored-copy metadata,
  coverage, freshness and `country_code`. Costs 5 credits; Swiss, empty and
  registry-unreachable responses cost no credits.
- Download Document: exposed as a Company operation, with optional
  **Document ID** from List Documents to select a specific version.
  **File Type** remains required and must match; **Document ID** cannot be
  combined with **File ID** or **Fetch Realtime**. Responses include
  `document_id` and `label`.

## 1.0.0

Regenerated from API contract 1.1.0, which renames and reshapes response
fields. **Breaking for workflows that read these fields:**

- Get: `status` is now `legal_status`.
- Get Financials: the top-level `id` is now `eu_id`; the structured
  profit-and-loss and balance-sheet rows are no longer returned by default —
  switch on **Include Line Items**. **Years** limits the history, and
  `relationships.subsidiaries` lists the first 25 (`subsidiaries_total` has
  the count).
- Get History: English keys and ISO dates throughout.
- Errors: a 422 lists `errors` as `{ param, message }`; unknown filter values
  and inverted ranges are now rejected instead of ignored.

New response fields include `is_branch`, `register_canton` and `uid` (Swiss
companies). Answers without data (e.g. no cap table on file) cost no credits.
