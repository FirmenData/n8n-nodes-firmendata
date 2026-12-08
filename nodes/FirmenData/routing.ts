import type {
  DeclarativeRestApiSettings,
  IDataObject,
  IExecutePaginationFunctions,
  IExecuteSingleFunctions,
  INodeExecutionData,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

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

/**
 * Follow the API's opaque cursor until `maximum` results or the last page.
 * makeRoutingRequest applies the operation's own postReceive actions to every
 * page, so the envelope is captured before rootProperty extracts its rows.
 * After the first page only the cursor and page size are sent: the cursor
 * carries the original query.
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
        const page = await this.makeRoutingRequest(request);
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
  // Version 2 keeps Download File in Options; version 1 has it at the top level.
  const parameter = this.getNode().typeVersion >= 2 ? 'options.downloadFile' : 'downloadFile';
  if (!this.getNodeParameter(parameter, false)) return items;
  for (const item of items) {
    const response = await this.helpers.httpRequest({
      method: 'GET',
      url: item.json.download_url as string,
      encoding: 'arraybuffer',
      returnFullResponse: true,
    });
    const mimeType = response.headers['content-type'] || item.json.mime_type || 'application/pdf';
    const fileName = item.json.file_name_en || item.json.file_name_de || 'document.pdf';
    item.binary = {
      ...item.binary,
      data: await this.helpers.prepareBinaryData(response.body, String(fileName), String(mimeType)),
    };
  }
  return items;
}
