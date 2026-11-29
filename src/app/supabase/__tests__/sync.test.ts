import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, Category, Quote } from '../../types';

type TableName = 'categories' | 'books' | 'quotes';

const state = vi.hoisted(() => ({
  remote: {
    categories: [] as Array<Record<string, unknown>>,
    books: [] as Array<Record<string, unknown>>,
    quotes: [] as Array<Record<string, unknown>>,
  },
  upserts: [] as Array<{ table: TableName; rows: Array<Record<string, unknown>> }>,
  deletedRows: [] as Array<{ table: TableName; ids: string[] }>,
  operations: [] as string[],
  ranges: [] as Array<{ table: TableName; start: number; end: number }>,
  selectFailure: null as { table: TableName; message: string } | null,
  quoteSchemaError: null as { message: string } | null,
  upsertFailure: null as { table: TableName; message: string } | null,
  deleteFailure: null as { message: string } | null,
}));

vi.mock('../client', () => ({
  getCurrentUser: vi.fn(async () => ({
    id: 'user-1',
    email: 'reader@example.com',
  })),
  supabase: {
    from: vi.fn((table: TableName) => {
      const selectRows = (start: number, end: number) => {
        state.ranges.push({ table, start, end });
        if (state.selectFailure?.table === table) {
          return {
            data: null,
            error: { message: state.selectFailure.message },
          };
        }
        return {
          data: state.remote[table].slice(start, end + 1),
          error: null,
        };
      };

      return {
        upsert: async (rows: Array<Record<string, unknown>>) => {
          state.upserts.push({ table, rows });
          state.operations.push(`upsert:${table}`);
          if (state.upsertFailure?.table === table) {
            return { error: { message: state.upsertFailure.message } };
          }
          return { error: null };
        },
        select: () => {
          const query = {
            eq: () => query,
            order: () => query,
            range: async (start: number, end: number) => selectRows(start, end),
            limit: async () => ({
              data: table === 'quotes' ? state.remote.quotes.slice(0, 1) : [],
              error: state.quoteSchemaError,
            }),
          };
          return query;
        },
        delete: () => {
          const query = {
            eq: () => query,
            in: async (_column: string, ids: string[]) => {
              state.deletedRows.push({ table, ids });
              state.operations.push(`delete:${table}`);
              if (state.deleteFailure) {
                return { error: state.deleteFailure };
              }
              return { error: null };
            },
          };
          return query;
        },
      };
    }),
  },
}));

import { pullAllData, pushAllData } from '../sync';

function makeCategory(index: number): Category {
  return {
    id: `cat-${index}`,
    name: `分类 ${index}`,
    isPreset: false,
    order: index,
    createdAt: '2026-11-28T00:00:00.000Z',
  };
}

function makeBook(index: number, coverData: string | null = null): Book {
  return {
    id: `book-${index}`,
    title: `书 ${index}`,
    author: `作者 ${index}`,
    categoryId: 'cat-0',
    coverType: coverData ? 'upload' : null,
    coverData,
    sortOrder: index,
    createdAt: '2026-11-28T00:00:00.000Z',
    updatedAt: '2026-11-28T00:00:00.000Z',
  };
}

function makeQuote(index: number): Quote {
  return {
    id: `quote-${index}`,
    bookId: 'book-0',
    text: `摘录 ${index}`,
    thought: '',
    page: null,
    date: '2026-11-28',
    createdAt: '2026-11-28T00:00:00.000Z',
    updatedAt: '2026-11-28T00:00:00.000Z',
  };
}

function remoteCategory(id: string) {
  return {
    id,
    user_id: 'user-1',
    name: id,
    sort_order: 0,
    color: null,
  };
}

function remoteBook(id: string) {
  return {
    id,
    user_id: 'user-1',
    category_id: 'cat-0',
    title: id,
    author: '',
    cover_type: null,
    cover_data: null,
    sort_order: 0,
    created_at: '2026-11-28T00:00:00.000Z',
  };
}

function remoteQuote(id: string, bookId = 'book-0') {
  return {
    id,
    user_id: 'user-1',
    book_id: bookId,
    text: id,
    thought: '',
    page: null,
    chapter: null,
    date: '2026-11-28',
    created_at: '2026-11-28T00:00:00.000Z',
    is_favorite: false,
    viewed_at: null,
    color: null,
    text_mark_color: null,
    thought_mark_color: null,
    order: 0,
  };
}

function batchSizes(table: TableName): number[] {
  return state.upserts
    .filter((call) => call.table === table)
    .map((call) => call.rows.length);
}

function batches(table: TableName): Array<Array<Record<string, unknown>>> {
  return state.upserts
    .filter((call) => call.table === table)
    .map((call) => call.rows);
}

beforeEach(() => {
  state.remote.categories.length = 0;
  state.remote.books.length = 0;
  state.remote.quotes.length = 0;
  state.upserts.length = 0;
  state.deletedRows.length = 0;
  state.operations.length = 0;
  state.ranges.length = 0;
  state.selectFailure = null;
  state.quoteSchemaError = null;
  state.upsertFailure = null;
  state.deleteFailure = null;
});

describe('pushAllData', () => {
  it('uploads each table in bounded batches instead of one request per row', async () => {
    const categories = Array.from({ length: 101 }, (_, index) => makeCategory(index));
    const books = Array.from({ length: 21 }, (_, index) => makeBook(index));
    const quotes = Array.from({ length: 201 }, (_, index) => makeQuote(index));

    await pushAllData(categories, books, quotes);

    expect(batchSizes('categories')).toEqual([100, 1]);
    expect(batchSizes('books')).toEqual([20, 1]);
    expect(batchSizes('quotes')).toEqual([100, 100, 1]);
  });

  it('checks quote schema before changing any cloud table', async () => {
    state.quoteSchemaError = { message: 'column chapter does not exist' };

    await expect(
      pushAllData([makeCategory(0)], [makeBook(0)], [makeQuote(0)])
    ).rejects.toThrow('云端 quotes 表缺少回顾字段');

    expect(state.upserts).toHaveLength(0);
  });

  it('stops on a failed category batch and explains which backup stage failed', async () => {
    state.upsertFailure = {
      table: 'categories',
      message: 'permission denied',
    };

    await expect(
      pushAllData([makeCategory(0)], [makeBook(0)], [makeQuote(0)])
    ).rejects.toThrow('云端分类备份失败：permission denied');

    expect(batchSizes('books')).toEqual([]);
    expect(batchSizes('quotes')).toEqual([]);
    expect(state.deletedRows).toEqual([]);
  });

  it('explains that a category RLS conflict needs the cloud schema migration', async () => {
    state.upsertFailure = {
      table: 'categories',
      message: 'new row violates row-level security policy (USING expression) for table "categories"',
    };

    await expect(
      pushAllData([makeCategory(0)], [makeBook(0)], [makeQuote(0)]),
    ).rejects.toThrow('云端数据库升级尚未完成，请联系维护者后重试');
  });

  it('does not delete old cloud quotes when the new quote upload fails', async () => {
    state.remote.quotes = [remoteQuote('old-quote')];
    state.upsertFailure = { table: 'quotes', message: 'network timeout' };

    await expect(
      pushAllData([makeCategory(0)], [makeBook(0)], [makeQuote(0)])
    ).rejects.toThrow('云端摘录备份失败：network timeout');

    expect(state.deletedRows).toEqual([]);
  });

  it('refuses to overwrite an existing cloud backup when local books and quotes are empty', async () => {
    state.remote.categories = [remoteCategory('cat-0')];
    state.remote.books = [remoteBook('book-0')];
    state.remote.quotes = [remoteQuote('quote-0')];

    await expect(pushAllData([makeCategory(0)], [], [])).rejects.toThrow(
      '本地没有书籍和摘录，云端已有备份，已停止覆盖',
    );

    expect(state.upserts).toEqual([]);
    expect(state.deletedRows).toEqual([]);
  });

  it('rejects a local snapshot whose quote has no book', async () => {
    await expect(
      pushAllData([makeCategory(0)], [], [makeQuote(0)]),
    ).rejects.toThrow('本地备份不完整：摘录缺少对应书籍，已停止上传');

    expect(state.upserts).toEqual([]);
    expect(state.deletedRows).toEqual([]);
  });

  it('rejects a local book whose category is not part of the backup', async () => {
    const bookWithMissingCategory = { ...makeBook(0), categoryId: 'missing-cat' };

    await expect(
      pushAllData([makeCategory(0)], [bookWithMissingCategory], [makeQuote(0)]),
    ).rejects.toThrow('本地备份不完整：书籍“书 0”缺少有效分类，已停止上传');

    expect(state.upserts).toEqual([]);
    expect(state.deletedRows).toEqual([]);
  });

  it('removes stale cloud rows only after the new snapshot uploads', async () => {
    state.remote.categories = [remoteCategory('cat-0'), remoteCategory('stale-cat')];
    state.remote.books = [remoteBook('book-0'), remoteBook('stale-book')];
    state.remote.quotes = [
      remoteQuote('quote-0'),
      remoteQuote('stale-quote', 'stale-book'),
    ];

    await pushAllData([makeCategory(0)], [makeBook(0)], [makeQuote(0)]);

    expect(state.deletedRows).toEqual([
      { table: 'quotes', ids: ['stale-quote'] },
      { table: 'books', ids: ['stale-book'] },
      { table: 'categories', ids: ['stale-cat'] },
    ]);
    expect(state.operations.slice(-3)).toEqual([
      'delete:quotes',
      'delete:books',
      'delete:categories',
    ]);
  });

  it('bounds upload batches by serialized body size as well as row count', async () => {
    const books = Array.from({ length: 10 }, (_, index) =>
      makeBook(index, 'x'.repeat(200 * 1024))
    );

    await pushAllData([makeCategory(0)], books, [makeQuote(0)]);

    const bookBatches = batches('books');
    expect(bookBatches.length).toBeGreaterThan(1);
    for (const batch of bookBatches) {
      expect(batch.length).toBeLessThan(books.length);
      expect(new TextEncoder().encode(JSON.stringify(batch)).byteLength).toBeLessThan(
        900 * 1024
      );
    }
  });
});

describe('pullAllData', () => {
  it('reads every page instead of silently stopping at the remote row limit', async () => {
    state.remote.categories = [remoteCategory('cat-0')];
    state.remote.books = [remoteBook('book-0')];
    state.remote.quotes = Array.from({ length: 1201 }, (_, index) =>
      remoteQuote(`quote-${index}`)
    );

    const data = await pullAllData();

    expect(data.quotes).toHaveLength(1201);
    expect(
      state.ranges
        .filter((range) => range.table === 'quotes')
        .map(({ start, end }) => [start, end])
    ).toEqual([
      [0, 499],
      [500, 999],
      [1000, 1499],
    ]);
  });

  it('rejects a partial read instead of returning data that could overwrite the local backup', async () => {
    state.remote.categories = [remoteCategory('cat-0')];
    state.selectFailure = { table: 'quotes', message: 'permission denied' };

    await expect(pullAllData()).rejects.toThrow('云端摘录读取失败：permission denied');
  });

  it('does not treat an empty cloud account as a restorable backup', async () => {
    await expect(pullAllData()).rejects.toThrow('云端暂无可用备份，本地数据未改动');
  });
});
