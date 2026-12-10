import type {
  DeclarativeRestApiSettings,
  IDataObject,
  IExecutePaginationFunctions,
  IExecuteSingleFunctions,
  INode,
  INodeExecutionData,
  JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';

/** Link every emitted result to the input that produced it. */
export async function pairItems(
  this: IExecuteSingleFunctions,
  items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
  return items.map((item) => ({
    ...item,
    pairedItem: { item: this.getItemIndex() },
  }));
}

interface CursorPaging {
  /** The API's largest page for this endpoint. */
  pageSize: number;
  /** Results to collect: Return All, or the node's limit parameter. */
  maximum: (this: IExecutePaginationFunctions) => number;
}

/** Retries of one page after a 429 before the error reaches the user. */
const RATE_LIMIT_RETRIES = 5;
/** Longest wait honoured from Retry-After, in seconds. */
const MAX_RETRY_AFTER = 60;

/**
 * The HTTP status of a failed request and the seconds the API asks to wait.
 * n8n's authenticated request helper wraps the response error in a
 * NodeApiError that keeps the status and the problem body but drops the
 * headers, so the wait comes from Retry-After when present, else from the
 * problem detail ("… Retry in 3s.").
 */
function rateLimitInfo(error: unknown): { status?: number; retryAfter?: number } {
  const layers: IDataObject[] = [];
  for (let layer = error; layer && typeof layer === 'object' && layers.length < 4;) {
    const current = layer as IDataObject;
    layers.push(current);
    layer = current.cause ?? current.errorResponse;
  }
  let status: number | undefined;
  let retryAfter: number | undefined;
  for (const layer of layers) {
    const response = layer.response as IDataObject | undefined;
    const problem = ((layer.context as IDataObject | undefined)?.data ?? response?.data) as
      IDataObject | undefined;
    status ??= [layer.httpCode, layer.statusCode, layer.status, response?.status, problem?.status]
      .map(Number)
      .find((value) => Number.isInteger(value) && value > 0);
    const headers = response?.headers as IDataObject | undefined;
    const header = Number(headers?.['retry-after'] ?? headers?.['Retry-After']);
    const hint = /Retry in (\d+)\s*s\b/.exec(String(problem?.detail ?? problem?.message ?? ''));
    const seconds = Number.isFinite(header) && header >= 0 ? header : hint ? Number(hint[1]) : NaN;
    if (retryAfter === undefined && Number.isFinite(seconds)) retryAfter = seconds;
  }
  return { status, retryAfter };
}

/**
 * Run one page request; on HTTP 429 wait as the API asks (or 1, 2, 4, 8, 16 s
 * when it does not say) and send the same request again, up to five times.
 * Search Return All can make 200 requests, twice the per-minute limit.
 * `sleep` is n8n's own helper: community nodes may not use the timer globals.
 */
async function withRateLimitRetry<T>(node: INode, send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      const { status, retryAfter } = rateLimitInfo(error);
      if (status !== 429 || attempt >= RATE_LIMIT_RETRIES) {
        // Both constructors return an error of their own class unchanged.
        if (error instanceof NodeOperationError) throw new NodeOperationError(node, error);
        throw new NodeApiError(node, error as JsonObject);
      }
      const seconds = Math.min(MAX_RETRY_AFTER, Math.max(1, retryAfter ?? 2 ** attempt));
      await sleep(seconds * 1000);
    }
  }
}

/**
 * Follow the API's opaque cursor until `maximum` results or the last page.
 * makeRoutingRequest applies the operation's own postReceive actions to every
 * page, so the envelope is captured before rootProperty extracts its rows.
 * After the first page only the cursor and page size are sent: the cursor
 * carries the original query. A page answered with 429 is retried with the
 * same cursor (withRateLimitRetry), so a long Return All is not lost halfway.
 */
function cursorPages({ pageSize, maximum: resolveMaximum }: CursorPaging) {
  return async function (
    this: IExecutePaginationFunctions,
    request: DeclarativeRestApiSettings.ResultOptions,
  ): Promise<INodeExecutionData[]> {
    const maximum = resolveMaximum.call(this);
    const items: INodeExecutionData[] = [];
    let pagination: IDataObject | undefined;
    const capture = {
      data: { parameterValue: undefined },
      actions: [
        async (pageItems: INodeExecutionData[], response: { body: unknown }) => {
          pagination = (response.body as IDataObject).pagination as IDataObject | undefined;
          return pageItems;
        },
      ],
    };
    request.postReceive.unshift(capture);
    const initialQuery = { ...request.options.qs };
    // Version 1 Search accepts a saved cursor as a filter; version 2 never sends one.
    let cursor =
      typeof initialQuery.cursor === 'string' && initialQuery.cursor
        ? initialQuery.cursor
        : undefined;
    try {
      while (items.length < maximum) {
        request.options.qs = {
          ...(cursor === undefined ? initialQuery : { cursor }),
          limit: Math.min(pageSize, maximum - items.length),
        };
        const page = await withRateLimitRetry(
          this.getNode(),
          async () => await this.makeRoutingRequest(request),
        );
        items.push(...page.slice(0, maximum - items.length));
        if (!pagination?.has_more) break;
        const next = pagination.next_cursor;
        if (typeof next !== 'string' || !next || next === cursor || !page.length) {
          throw new NodeOperationError(
            this.getNode(),
            'Invalid pagination: missing or repeated cursor, or empty continuation page',
          );
        }
        cursor = next;
      }
    } finally {
      request.postReceive.splice(request.postReceive.indexOf(capture), 1);
    }
    return items;
  };
}

/** Search: 50 per page, Limit up to 1,000, Return All up to the API cap of 10,000. */
export const searchPages = cursorPages({
  pageSize: 50,
  maximum() {
    return this.getNodeParameter('returnAll', false)
      ? 10_000
      : Math.min(1000, Math.max(1, Number(this.getNodeParameter('searchLimit', 50))));
  },
});

/** List → Get (version 2): 500 per page; Return All reads the whole list. */
export const listPages = cursorPages({
  pageSize: 500,
  maximum() {
    return this.getNodeParameter('returnAll', false)
      ? Infinity
      : Math.max(1, Number(this.getNodeParameter('limit', 50)));
  },
});

/** Fetch the signed URL without the API credential or its headers. */
export async function downloadFile(
  this: IExecuteSingleFunctions,
  items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
  // Version 2 keeps Download File in Options; version 1 has it at the top
  // level, except on Download Annual Accounts (2.7.0), which has only Options.
  const inOptions =
    this.getNode().typeVersion >= 2 ||
    this.getNodeParameter('operation', '') === 'downloadAnnualAccounts';
  const parameter = inOptions ? 'options.downloadFile' : 'downloadFile';
  if (!this.getNodeParameter(parameter, false)) return items;
  for (const item of items) {
    const response = await this.helpers.httpRequest({
      method: 'GET',
      url: item.json.download_url as string,
      encoding: 'arraybuffer',
      returnFullResponse: true,
    });
    // Register documents carry file_name_en/_de and mime_type; annual-accounts
    // files carry file_name (with extension) and content_type.
    const mimeType =
      response.headers['content-type'] ||
      item.json.content_type ||
      item.json.mime_type ||
      'application/pdf';
    const fileName =
      item.json.file_name_en || item.json.file_name_de || item.json.file_name || 'document.pdf';
    item.binary = {
      ...item.binary,
      data: await this.helpers.prepareBinaryData(response.body, String(fileName), String(mimeType)),
    };
  }
  return items;
}
