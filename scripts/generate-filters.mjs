#!/usr/bin/env node
/**
 * Generate search and trigger filters from `contracts/openapi.v1.json`.
 *
 *   npm run generate          # write
 *   npm run generate -- --check   # exit 1 if the committed file is stale
 *
 * Why this exists: this node was hand-written and drifted. It exposed 12 of the
 * API's 37 search filters, and the four multi-valued ones were free-text boxes
 * the user had to comma-split themselves — so "GmbH" in the Legal Form field
 * worked only if you already knew the exact German spelling the API wanted.
 * The two SDKs (`firmendata` on npm and PyPI) have always generated their types
 * from this same contract; the n8n node was the odd one out, and the only one
 * that could silently disagree with the API.
 *
 * Everything here is derived, so it cannot drift again: parameter names,
 * descriptions, enum options, numeric bounds and defaults all come from the
 * spec. Adding a filter to the API and re-running this is the whole change.
 *
 * The community-node scanner requires title-cased option labels and options
 * inside a `collection` to be alphabetical by displayName. Option values
 * keep the official register labels and other enum values from the API.
 *
 * Display names are title-cased from the parameter name, except where the spec
 * name is a German term of art that would title-case into nonsense
 * (`rechtsform` -> "Legal Form", not "Rechtsform").
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// The very package `node-param-display-name-miscased` uses to decide whether a
// name is title cased, pinned to the major that rule depends on. Using anything
// else means guessing at the rule and discovering the mismatch at submission
// time, which costs a release. It also happens to do the right thing for German
// legal forms: a word carrying internal capitals (`gGmbH`, `eG`, `e.K.`,
// `BaFin`) is left alone, where a naive title-caser would emit `GGmbH`.
import { titleCase } from 'title-case';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC = join(ROOT, 'contracts', 'openapi.v1.json');
const OUT = join(ROOT, 'nodes', 'FirmenData', 'searchFilters.ts');

// Parameters this node deliberately does not offer.
//
// The API surface and the n8n surface are not the same product. A workflow
// builder picks from a dropdown in a side panel; they cannot consult a
// classification manual, and a filter that silently returns zero results
// because the code was mistyped is worse than one that isn't there. So the
// expert identifiers are omitted here and stay available through the REST API
// and the typed SDKs, where the caller already knows what they are asking for.
const SKIP = new Map([
  ['q', 'top-level "Search Query" field'],
  ['limit', 'top-level "Limit" field'],
  ['eu_id', 'exact-ID lookup — that is what the Get operation is for'],
  ['cpv_code', 'requires the EU CPV vocabulary; Tender Role covers the common case'],
  ['avg_birth_year_min', 'average board birth year — obscure outside research use'],
  ['avg_birth_year_max', 'average board birth year — obscure outside research use'],
  ['ust_id_nr', 'second spelling of ust_idnr — the "VAT Number (USt-IdNr)" field already sends it'],
]);

// Countries held back from the pickers. The contract already leaves out the
// countries the API has not launched, so this is empty; add a code (and its
// DARK_LEGAL_FORMS entry) only to keep a launched country out of the node.
const DARK_COUNTRIES = new Set([]);
const LEGAL_FORM_SUFFIX = { GB: ' (UK)', IE: ' (IE)', ES: ' (ES)', PL: ' (PL)', CZ: ' (CZ)', BE: ' (BE)', LV: ' (LV)', DK: ' (DK)' };
// Some legal-form labels carry no country suffix, so a dark country lists its
// labels by name here (backend/dkcvr/legal_form.py). Every label must exist in
// the contract's Rechtsform enum: a renamed label would otherwise leak into the
// picker, so the generator fails instead.
const DARK_LEGAL_FORMS = {};

// Region keys (ISO 3166-2, ONS for the UK) carry no names in the contract.
// contracts/region-names.json maps each key to the name the API stores
// (backend/countries); every RegionCode needs one, or the picker would show
// bare codes such as LV-002. Labels read "DE/Bayern"; the value stays DE-BY.
const REGION_NAMES = JSON.parse(readFileSync(join(ROOT, 'contracts', 'region-names.json'), 'utf8'));

// Where the spec's first sentence is not the whole story. A workflow that
// filters on employee count and gets twelve results looks broken, so the
// reason belongs in the tooltip rather than in a doc nobody opens mid-build.
// Phrased in terms of German filing law rather than our coverage: small and
// medium companies file abridged accounts (§§ 266, 276 HGB) with a balance
// sheet but no P&L and no headcount, which is why revenue and employees are
// scarce and the balance-sheet total is not.
const DESCRIPTION_OVERRIDE = {
  legal_status: 'Company lifecycle status from the company register and published insolvency notices',
  canton: 'Swiss address canton codes. Multiple selections are OR-merged with Federal State and Region.',
  region:
    'Region of the company in any country (federal state, province, voivodeship, county). Several selections match any of them and are OR-merged with Federal State, Canton and City',
  legal_form_category:
    'Cross-country legal form group, e.g. Limited Company selects GmbH, UG, Ltd, s.r.o., sp. z o.o. and every other limited company. Several selections match any of them',
  rechtsform: 'Select multiple legal forms to match companies with any of them',
  revenue_min:
    'Minimum reported revenue in EUR. Most German companies file abridged accounts with no profit-and-loss statement, so revenue is the scarcest figure — use Total Assets Min to filter on size instead',
  revenue_max: 'Maximum reported revenue in EUR. Filed by a minority of companies — see Revenue Min',
  profit_min: 'Minimum reported profit in EUR. Only companies filing a full profit-and-loss statement have one',
  profit_max: 'Maximum reported profit in EUR — negative values select loss-making companies',
  total_assets_min:
    'Minimum balance-sheet total in EUR. Every filing company publishes a balance sheet, so this is the widest-reaching size filter',
  total_assets_max: 'Maximum balance-sheet total in EUR. The widest-reaching size filter — see Total Assets Min',
  employee_count_min:
    'Minimum reported employee count. Reporting headcount is optional for most German legal forms, so expect small result sets',
  employee_count_max: 'Maximum reported employee count. Optional for most legal forms — see Employee Count Min',
  lei_code: 'Exact 20-character Legal Entity Identifier, for companies that hold one',
  wz_2025_code:
    'WZ 2025 industry code at any level: 62, 62.1, 62.10 or 62.10.3. Note these are WZ 2025, not WZ 2008 — an old code such as 62.01 matches nothing. Use Industry for a plain-language picker instead',
  city: 'Registered seat city, spelled as in the register. Comma-separate for several; umlauts are optional (Munchen matches München)',
  fetch_realtime:
    'Search the German registers live; requires Search Query or Company Name and costs 5 credits instead of 1',
  cursor: 'Pagination cursor — pass pagination.next_cursor from a previous response to fetch the next page',
  // The API matches words and ignores legal forms; the old "prefix" text
  // contradicted it (2.7.0, API review N8N-10).
  company_name:
    'Matched by words, at least 3 characters: a name matches when it starts with the query or contains every query word. Legal forms are ignored, so Siemens AG finds Siemens Aktiengesellschaft.',
  // The field's default stays Prefix: n8n stores an added option's value, and
  // changing the default would change saved workflows. Not adding the filter
  // leaves the API default, Words.
  company_name_match:
    'Words (the API default when this filter is not added): the name starts with the query or contains every query word. Prefix: the name starts with the query. Only with Company Name, not Search Query.',
  person_name: 'Name of a board member, shareholder or partner, current or historical',
  register_number:
    'Registernummer digits only, e.g. 123456 for HRB 123456. Numbers repeat across courts — add Register Court or Register Type to identify one company',
};

// Where title-casing the spec name would produce something a non-German
// speaker cannot act on.
const DISPLAY_NAME = {
  rechtsform: 'Legal Form',
  bundesland: 'Federal State',
  wz_2025_code: 'Industry Code (WZ 2025)',
  industry_slug: 'Industry',
  eu_id: 'Company ID (Eu ID)',
  ust_idnr: 'VAT Number (USt-IdNr)',
  lei_code: 'LEI',
  cpv_code: 'CPV Code',
  q: 'Search Query',
};

// n8n requires a single-select `options` field to default to one of its own
// values, and the field starts sending that value the moment the user adds it
// to the collection. Falling back to the alphabetically-first option is
// actively wrong here: it made Sort default to "Employee Count", which most
// German legal forms never report, and Sort Direction to "Asc" — neither the
// API's default nor its indexed fast path, since every ordering index is
// DESC NULLS LAST and an ascending sort over the whole register takes seconds.
const DEFAULT_VALUE = {
  country: 'DE',
  sort: 'revenue',
  sort_direction: 'desc',
  register_type: 'HRB',                       // the most common register type
  register_court: 'Berlin (Charlottenburg)',  // the largest register court
};

// Dropdown labels where title-casing the API value produces something a
// workflow builder cannot act on. The value sent is unchanged — this only
// renames the entry in the side panel.
//
// German enum values are usually fine as labels because they are proper nouns
// somebody would recognise or search for (`Steuerberaterkammer`, `GmbH`). The
// § 267 / § 267a size classes are not: they are ordinary German adjectives,
// and `Kleinst` / `Klein` / `Mittelgross` in an English side panel reads as a
// typo rather than as a statutory category. The paragraph reference is what
// makes the choice checkable by someone who does know the law.
const OPTION_LABEL = {
  company_size: {
    kleinst: 'Micro (Kleinstkapitalgesellschaft, § 267a HGB)',
    klein: 'Small (Kleine Kapitalgesellschaft, § 267 (1) HGB)',
    mittelgross: 'Medium-Sized (Mittelgroße Kapitalgesellschaft, § 267 (2) HGB)',
  },
};

// The scanner requires every option label to equal titleCase(label), and
// title-case only knows Latin-1 letters: a word starting with Ā, Č, Š, į or ř
// gets its *second* letter capitalised ("Česká" -> "ČEská"). Those labels are
// shown in English instead (backend label_en where it has one); the value sent
// is unchanged. optionName() fails on any new label of this kind.
const LATIN_EXT_LABEL = {
  'Česká tisková kancelář': 'Czech News Agency (CZ)',
  'Správa železnic, státní organizace': 'Railway Administration, State Organisation (CZ)',
  'Ārvalsts komersanta filiāle': 'Branch of a Foreign Merchant (LV)',
  'Ārvalsts komersanta pārstāvniecība': 'Representative Office of a Foreign Merchant (LV)',
  'Ārvalsts organizācijas pārstāvniecība': 'Representative Office of a Foreign Organisation (LV)',
  'Šķīrējtiesa': 'Arbitration Court (LV)',
  // The register gives Valstybės įmonė and Valstybinė įmonė the same English
  // name; option labels must differ, so the second reads State-Owned Enterprise.
  'Valstybės įmonė': 'State Enterprise (LT)',
  'Valstybės įmonės filialas': 'Branch of a State Enterprise (LT)',
  'Valstybės įmonės atstovybė': 'Representative Office of a State Enterprise (LT)',
  'Valstybinė akcinė įmonė': 'State Limited Liability Enterprise (LT)',
  'Valstybinės akcinės įmonės filialas': 'Branch of a State Limited Liability Enterprise (LT)',
  'Savivaldybės įmonė': 'Municipal Enterprise (LT)',
  'Savivaldybės įmonės filialas': 'Branch of a Municipal Enterprise (LT)',
  'Savivaldybės įmonės atstovybė': 'Representative Office of a Municipal Enterprise (LT)',
  'Savivaldybės valstybinė akcinė įmonė': 'Municipal State Limited Liability Enterprise (LT)',
  'Specifinės paskirties valstybinė įmonė': 'State Enterprise for Specific Purpose (LT)',
  'Kooperacijos UAB įsteigta UAB': 'UAB Established by a Cooperation UAB (LT)',
  'Kooperacijos įmonė': 'Cooperation Enterprise (LT)',
  'Kooperacijos įmonės filialas': 'Branch of a Cooperation Enterprise (LT)',
  'Kooperacijos įmonės atstovybė': 'Representative Office of a Cooperation Enterprise (LT)',
  'Žemės ūkio bendrovė': 'Agricultural Company (LT)',
  'Žemės ūkio bendrovės filialas': 'Branch of an Agricultural Company (LT)',
  'Žemės ūkio bendrovės atstovybė': 'Representative Office of an Agricultural Company (LT)',
  'Užsienio įmonės filialas-juridinis asmuo': 'Branch of a Foreign Enterprise, Legal Entity (LT)',
  'Viešoji įstaiga': 'Public Institution (LT)',
  'Viešosios įstaigos filialas': 'Branch of a Public Institution (LT)',
  'Viešosios įstaigos atstovybė': 'Representative Office of a Public Institution (LT)',
  'Valstybės biudžetinė įstaiga': 'State Budget Institution (LT)',
  'Valstybės biudžetinės įstaigos filialas': 'Branch of a State Budget Institution (LT)',
  'Valstybės biudžetinės įstaigos atstovybė':
    'Representative Office of a State Budget Institution (LT)',
  'Šaulių sąjunga': 'Rifle Union (LT)',
  'Šaulių sąjungos filialas': 'Branch of a Rifle Union (LT)',
  'Šaulių sąjungos atstovybė': 'Representative Office of a Rifle Union (LT)',
  'Ne pelno įmonė': 'Non-Profit Enterprise (LT)',
  'Ne pelno įmonės filialas': 'Branch of a Non-Profit Enterprise (LT)',
  'Ne pelno įmonės atstovybė': 'Representative Office of a Non-Profit Enterprise (LT)',
  'Savivaldybės biudžetinė įstaiga': 'Municipal Budget Institution (LT)',
  'Savivaldybės biudžetinės įst. filialas': 'Branch of a Municipal Budget Institution (LT)',
  'Savivaldybės biudžetinės įst. atstovybė':
    'Representative Office of a Municipal Budget Institution (LT)',
  'Juridinio asmens įsteigta ind. įmonė':
    'Individual Enterprise Established by a Legal Entity (LT)',
  'Jur. asmens ind. įmonės filialas':
    'Branch of an Individual Enterprise Established by a Legal Entity (LT)',
  'Valstybinė įmonė': 'State-Owned Enterprise (LT)',
  'Valstybinės įmonės filialas': 'Branch of a State-Owned Enterprise (LT)',
  'Biudžetinė įstaiga': 'Budget Institution (LT)',
  'Biudžetinės įstaigos filialas': 'Branch of a Budget Institution (LT)',
  'Biudžetinės įstaigos atstovybė': 'Representative Office of a Budget Institution (LT)',
  'Zahájení insolvenčního řízení': 'Insolvency Proceedings Started (CZ)',
  'Ārpustiesas tiesiskās aizsardzības process': 'Out-of-Court Legal Protection Proceedings (LV)',
};

const LOWERCASE_SLUG = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;

const spec = JSON.parse(readFileSync(SPEC, 'utf8'));
const params = spec.paths['/v1/companies/search'].get.parameters;

const legalForms = new Set(spec.components.schemas.Rechtsform.enum);
for (const [country, labels] of Object.entries(DARK_LEGAL_FORMS)) {
  const missing = [...labels].filter((label) => !legalForms.has(label));
  if (missing.length) {
    throw new Error(
      `DARK_LEGAL_FORMS.${country} lists labels the contract does not have: ` +
        `${missing.join(', ')}. Update the list from the backend.`,
    );
  }
}

/** Resolve a `$ref` chain to the schema it points at. */
function deref(schema) {
  if (!schema) return schema;
  if (schema.$ref) {
    const name = schema.$ref.replace('#/components/schemas/', '');
    return deref(spec.components.schemas[name]);
  }
  return schema;
}

/**
 * Reduce an OpenAPI parameter schema to `{ enum, type, isList, bounds }`.
 * The spec wraps every optional parameter in `anyOf: [T, {type: null}]`, and
 * list parameters in `anyOf: [{type: array, items: T}, {type: null}]`.
 */
function describe(schema) {
  schema = deref(schema);
  const branches = schema.anyOf ?? schema.oneOf ?? [schema];
  const meaningful = branches
    .map(deref)
    .filter((b) => b && b.type !== 'null');

  for (const branch of meaningful) {
    if (branch.type === 'array') {
      const items = deref(branch.items);
      return { isList: true, enum: items.enum, type: items.type ?? 'string' };
    }
  }
  const branch = meaningful[0] ?? {};
  return {
    isList: false,
    enum: branch.enum,
    type: branch.type ?? 'string',
    format: branch.format,
    minimum: branch.minimum,
    maximum: branch.maximum,
  };
}

/** `avg_birth_year_min` -> `Avg Birth Year Min`. */
function fieldName(name) {
  return titleCase(name.split('_').join(' '));
}

/** Enum value -> the label shown in the dropdown. */
function optionName(value, paramName) {
  if (paramName === 'region') {
    const name = REGION_NAMES[value];
    if (!name) {
      throw new Error(`contracts/region-names.json has no name for region ${value}`);
    }
    // "PL/Łódzkie": the country prefix groups the long list by country, and
    // gluing it to the first word keeps it intact. title-case only knows
    // Latin-1 letters, so on its own "Łódzkie" would become "ŁÓdzkie"; a
    // token with an inner capital ("PL/Ł…") is left as written.
    return titleCase(`${value.split('-')[0]}/${name}`);
  }
  const override = OPTION_LABEL[paramName]?.[value] ?? LATIN_EXT_LABEL[value];
  const label = override ?? (LOWERCASE_SLUG.test(value) ? value.replace(/[_-]/g, ' ') : value);
  const titled = titleCase(label);
  if (!onlyInitialsRaised(label, titled)) {
    throw new Error(
      `title-case turns ${JSON.stringify(label)} (${paramName}) into ${JSON.stringify(titled)}; ` +
        'add an English label to LATIN_EXT_LABEL',
    );
  }
  return titled;
}

/** Whether `titled` differs from `label` only by capitalised word initials. */
function onlyInitialsRaised(label, titled) {
  const words = label.split(/(\s+|-)/);
  const titledWords = titled.split(/(\s+|-)/);
  return words.every((word, i) => {
    if (titledWords[i] === word) return true;
    const first = word.search(/\p{L}/u);
    return first >= 0 &&
      titledWords[i] === word.slice(0, first) + word.charAt(first).toUpperCase() + word.slice(first + 1);
  });
}

/**
 * First sentence of the spec description, shaped into an n8n tooltip.
 *
 * Two of the scanner's rules apply here and both are errors, not warnings:
 * descriptions must not end in a period
 * (`node-param-description-excess-final-period`), and a boolean's description
 * must start with "Whether" (`node-param-description-boolean-without-whether`).
 */
function shortDescription(text, isBoolean, keepWhole = false) {
  if (!text) return '';
  const flat = text.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  const stripped = flat.replace(/`/g, '');
  // Overrides are written to be used whole; only spec prose gets truncated to
  // its lead sentence, and DESCRIPTION_OVERRIDE exists for the cases where
  // that truncation would drop a cost or coverage caveat.
  const firstSentence = keepWhole ? null : stripped.match(/^.*?[.!?](?=\s|$)/);
  let out = (firstSentence ? firstSentence[0] : stripped).trim();
  out = out.replace(/[.]+$/, '');
  if (isBoolean && !/^whether\b/i.test(out)) {
    // (final punctuation is decided below, after any "Whether to" prefixing)
    // The spec writes these in the imperative ("Restrict to companies…"),
    // which becomes correct English behind "Whether to".
    out = `Whether to ${out.charAt(0).toLowerCase()}${out.slice(1)}`;
  }
  if (out.length > 240) out = out.slice(0, 237).trimEnd() + '…';
  return withFinalPunctuation(out);
}

/**
 * n8n's two final-period rules are exact complements, and both are errors:
 *
 *   node-param-description-excess-final-period  -> no internal ". ", must NOT end with "."
 *   node-param-description-missing-final-period -> exactly one ". ", MUST end with "."
 *
 * (Both ignore a literal "e.g." when counting, and neither fires on three or
 * more sentences.) Encoding the condition beats hand-tuning each string,
 * because these descriptions are generated and a lint failure at submission
 * time costs a release.
 */
function withFinalPunctuation(text) {
  const egLess = text.replace('e.g.', '');
  const sentences = egLess.split('. ').length;
  const endsWithPeriod = text.endsWith('.');
  if (sentences === 2 && !endsWithPeriod) return text + '.';
  if (sentences === 1 && endsWithPeriod) return text.slice(0, -1);
  return text;
}

function jsString(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function buildField(param, { routing = true, useOverrides = true, allowAll = false } = {}) {
  const info = describe(param.schema);
  const display = DISPLAY_NAME[param.name] ?? fieldName(param.name);
  let description = useOverrides && DESCRIPTION_OVERRIDE[param.name]
    ? shortDescription(DESCRIPTION_OVERRIDE[param.name], info.type === 'boolean', true)
    : shortDescription(param.description, info.type === 'boolean');
  // `node-param-description-identical-to-display-name`: a description that
  // only restates the label is noise, and an error to the scanner.
  if (squash(description) === squash(display)) description = '';

  const lines = [];
  lines.push('  {');
  lines.push(`    displayName: ${jsString(display)},`);
  lines.push(`    name: ${jsString(camel(param.name))},`);

  if (info.enum) {
    // n8n's linter enforces alphabetical option ordering by name.
    const options = info.enum
      .filter((value) => {
        if (param.name === 'country') return !DARK_COUNTRIES.has(value);
        const dark = [...DARK_COUNTRIES];
        if (param.name === 'rechtsform') return !dark.some((c) => value.endsWith(LEGAL_FORM_SUFFIX[c]) || DARK_LEGAL_FORMS[c]?.has(value));
        if (param.name === 'register_type' || param.name === 'region') {
          return !dark.some((c) => value.startsWith(`${c}-`));
        }
        return true;
      })
      .map((value) => ({ name: optionName(value, param.name), value }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    if (allowAll) options.unshift({ name: 'All', value: '' });
    const valuesByLabel = new Map();
    for (const { name, value } of options) {
      if (valuesByLabel.has(name)) {
        throw new Error(
          `Duplicate option label ${JSON.stringify(name)} for ${param.name}: ` +
            `${JSON.stringify(valuesByLabel.get(name))} and ${JSON.stringify(value)}`,
        );
      }
      valuesByLabel.set(name, value);
    }
    lines.push(`    type: '${info.isList ? 'multiOptions' : 'options'}',`);
    // `node-param-default-wrong-for-options`: a single-select must default to
    // one of its own values. See DEFAULT_VALUE for why that is not simply the
    // first option.
    const fallback = allowAll ? '' : DEFAULT_VALUE[param.name] ?? options[0].value;
    if (!info.isList && !options.some((o) => o.value === fallback)) {
      // A DEFAULT_VALUE that no longer exists would otherwise ship a field
      // that sends a value the API rejects.
      throw new Error(
        `DEFAULT_VALUE.${param.name} is "${fallback}", which is not one of ` +
          `its enum values: ${info.enum.join(', ')}`,
      );
    }
    lines.push(`    default: ${info.isList ? '[]' : jsString(fallback)},`);
    lines.push('    options: [');
    for (const opt of options) {
      lines.push(`      { name: ${jsString(opt.name)}, value: ${jsString(opt.value)} },`);
    }
    lines.push('    ],');
  } else if (info.type === 'boolean') {
    lines.push("    type: 'options',");
    lines.push("    default: '',");
    lines.push('    options: [');
    lines.push("      { name: 'Any', value: '' },");
    lines.push("      { name: 'No', value: false },");
    lines.push("      { name: 'Yes', value: true },");
    lines.push('    ],');
  } else if (info.type === 'integer' || info.type === 'number') {
    lines.push("    type: 'number',");
    const opts = [];
    if (info.minimum !== undefined) opts.push(`minValue: ${info.minimum}`);
    if (info.maximum !== undefined) opts.push(`maxValue: ${info.maximum}`);
    if (opts.length) lines.push(`    typeOptions: { ${opts.join(', ')} },`);
    lines.push('    default: 0,');
  } else if (info.isList) {
    // Free-text list (city, wz_2025_code): comma-separated, split by the
    // backend's query normaliser. No enum to offer, so no picker is possible.
    lines.push("    type: 'string',");
    lines.push("    default: '',");
    lines.push("    placeholder: 'value1,value2',");
  } else {
    lines.push(`    type: '${info.format === 'date' ? 'dateTime' : 'string'}',`);
    lines.push("    default: '',");
  }

  if (description) lines.push(`    description: ${jsString(description)},`);
  if (routing) {
    lines.push(`    routing: { request: { qs: { ${jsonKey(param.name)}: ${routingValue(info)} } } },`);
  }
  lines.push('  },');
  return { display, source: lines.join('\n') };
}

/**
 * How the field's value reaches the query string.
 *
 * Multi-valued fields are **joined with commas** rather than passed as an
 * array. n8n serialises arrays through `qs.stringify(..., {arrayFormat})`, and
 * `requestDefaults.arrayFormat: 'repeat'` already makes that correct — but a
 * comma string is correct under every arrayFormat, so the filter cannot break
 * if that default is ever lost or overridden. The API accepts both forms.
 */
function routingValue(info) {
  if (info.isList && info.enum) {
    return "'={{$value?.length ? $value.join(\",\") : undefined}}'";
  }
  if (info.isList) {
    return "'={{$value || undefined}}'";
  }
  if (info.type === 'boolean') {
    return "'={{$value === \"\" ? undefined : $value}}'";
  }
  if (info.type === 'integer' || info.type === 'number') {
    return "'={{$value}}'";
  }
  if (info.format === 'date') {
    return "'={{$value ? String($value).slice(0, 10) : undefined}}'";
  }
  return "'={{$value || undefined}}'";
}

function squash(text) {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function jsonKey(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : jsString(name);
}

function camel(name) {
  return name.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

const fields = params
  .filter((p) => p.in === 'query' && !SKIP.has(p.name))
  .map((p) => buildField(p))
  // n8n's linter: collection options must be alphabetical by displayName.
  .sort((a, b) => a.display.localeCompare(b.display, 'en'));

const header = `/**
 * GENERATED FILE — do not edit.
 *
 * Produced by \`npm run generate\` from \`contracts/openapi.v1.json\`, the same
 * contract the firmendata TypeScript and Python SDKs generate their types
 * from. Edit the API, re-export the contract, re-run the generator.
 *
 * GET /v1/companies/search query parameters except ${[...SKIP.keys()].map((name) => '\`' + name + '\`').join(', ')}.
 * Omission reasons are documented in scripts/generate-filters.mjs.
 */

import type { INodeProperties } from 'n8n-workflow';

export const searchFilters: INodeProperties[] = [
${fields.map((f) => f.source).join('\n')}
];
`;

// The trigger exposes the main feed filters, not the insolvency endpoint's
// optional revenue bounds. Keep search SKIP decisions above unchanged; feed
// pickers use their own endpoint descriptions and have no declarative routing.
const FEED_FILTERS = new Set([
  'bundesland',
  'canton',
  'register_court',
  'rechtsform',
  'industry_slug',
  'category',
]);
// newCompanyCountry (with All) is the top-level field of trigger version 1;
// version 2 offers newCompanyCountryFilter inside Filters, where leaving the
// filter out already means all countries.
const feedCountries = [
  ['newCompanyCountry', '/v1/feeds/new-companies', true],
  ['newCompanyCountryFilter', '/v1/feeds/new-companies', false],
  ['insolvencyCountry', '/v1/feeds/insolvencies', false],
].map(([name, path, allowAll]) => {
  const param = spec.paths[path].get.parameters.find((p) => p.name === 'country');
  const source = buildField(param, { routing: false, useOverrides: false, allowAll }).source
    .replace(/,\s*$/, '').trim();
  return `export const ${name}: INodeProperties = ${source};`;
});
const feedArrays = [
  ['newCompanyFilters', '/v1/feeds/new-companies'],
  ['insolvencyFilters', '/v1/feeds/insolvencies'],
].map(([name, path]) => {
  const entries = spec.paths[path].get.parameters
    .filter((p) => p.in === 'query' && FEED_FILTERS.has(p.name))
    .map((p) => buildField(p, { routing: false, useOverrides: false }))
    .sort((a, b) => a.display.localeCompare(b.display, 'en'));
  return `export const ${name}: INodeProperties[] = [\n${entries.map((f) => f.source).join('\n')}\n];`;
});
const feedOutput = `/**
 * GENERATED FILE — do not edit.
 * Produced by \`npm run generate\` from \`contracts/openapi.v1.json\`.
 * Main filters for the Beta company event feeds.
 */

import type { INodeProperties } from 'n8n-workflow';

${feedCountries.join('\n\n')}

${feedArrays.join('\n\n')}
`;

const outputs = [
  [OUT, header],
  [join(ROOT, 'nodes', 'FirmenDataTrigger', 'feedFilters.ts'), feedOutput],
];
for (const [path, content] of outputs) {
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(path, 'utf8');
    } catch {
      /* missing counts as stale */
    }
    if (current !== content) {
      console.error(`${path} is stale — run \`npm run generate\``);
      process.exitCode = 1;
    } else {
      console.log(`${path} is current`);
    }
  } else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    console.log(`wrote ${path}`);
  }
}

await import('./generate-version.mjs');
