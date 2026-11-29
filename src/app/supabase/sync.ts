import { supabase, getCurrentUser } from './client';
import type { Category, Book, Quote } from '../types';

// layout / spineTemplate 未参与同步：换设备后会回落到默认值；补齐需远端 books 表加列。
// ─── Push local data to Supabase ──────────────────────────────────────────────

const CATEGORY_BATCH_SIZE = 100;
const BOOK_BATCH_SIZE = 20;
const QUOTE_BATCH_SIZE = 100;
const DELETE_BATCH_SIZE = 100;
const MAX_UPSERT_BYTES = 900 * 1024;
const QUOTE_PULL_PAGE_SIZE = 500;
const BOOK_PULL_PAGE_SIZE = 20;
const CATEGORY_PULL_PAGE_SIZE = 200;
const ID_PULL_PAGE_SIZE = 500;

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

function jsonByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function chunkRowsForUpload(
  rows: Array<Record<string, unknown>>,
  maxRows: number,
  oversizedLabel: string
): Array<Array<Record<string, unknown>>> {
  const batches: Array<Array<Record<string, unknown>>> = [];
  let batch: Array<Record<string, unknown>> = [];
  let batchBytes = 2; // JSON array brackets

  for (const row of rows) {
    const rowBytes = jsonByteLength(row);
    if (rowBytes + 2 > MAX_UPSERT_BYTES) {
      throw new Error(`${oversizedLabel}数据过大，无法安全上传到云端`);
    }

    const separatorBytes = batch.length > 0 ? 1 : 0;
    if (
      batch.length > 0 &&
      (batch.length >= maxRows || batchBytes + separatorBytes + rowBytes > MAX_UPSERT_BYTES)
    ) {
      batches.push(batch);
      batch = [];
      batchBytes = 2;
    }

    batch.push(row);
    batchBytes += (batch.length > 1 ? 1 : 0) + rowBytes;
  }

  if (batch.length > 0) batches.push(batch);
  return batches;
}

function describeSyncError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }
  return String(error);
}

function syncError(label: string, error: unknown): Error {
  return new Error(`${label}：${describeSyncError(error)}`);
}

async function upsertBatches(
  table: 'categories' | 'books' | 'quotes',
  rows: Array<Record<string, unknown>>,
  batchSize: number,
  failureLabel: string,
  oversizedLabel: string
): Promise<void> {
  for (const batch of chunkRowsForUpload(rows, batchSize, oversizedLabel)) {
    // 远端三张表以 (user_id, id) 为复合主键；未指定 onConflict 时按主键判断冲突。
    const { error } = await supabase.from(table).upsert(batch);
    if (error) {
      const detail = describeSyncError(error);
      if (table === 'categories' && /row-level security/i.test(detail)) {
        throw new Error('云端数据库升级尚未完成，请联系维护者后重试');
      }
      throw syncError(failureLabel, error);
    }
  }
}

async function selectAllRows(
  table: 'categories' | 'books' | 'quotes',
  columns: string,
  userId: string,
  orderColumns: string[],
  pageSize: number,
  failureLabel: string
): Promise<Array<Record<string, any>>> {
  const rows: Array<Record<string, any>> = [];

  for (let from = 0; ; from += pageSize) {
    let query = supabase
      .from(table)
      .select(columns)
      .eq('user_id', userId);
    for (const column of orderColumns) query = query.order(column);

    const { data, error } = await query.range(from, from + pageSize - 1);
    if (error) throw syncError(failureLabel, error);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

function remoteIds(rows: Array<Record<string, any>>): Set<string> {
  return new Set(rows.map((row) => String(row.id)));
}

function assertLocalSnapshotComplete(
  categories: Category[],
  books: Book[],
  quotes: Quote[]
): void {
  const categoryIds = new Set(categories.map((category) => category.id));
  const invalidBook = books.find(
    (book) => !book.categoryId || !categoryIds.has(book.categoryId)
  );
  if (invalidBook) {
    throw new Error(
      `本地备份不完整：书籍“${invalidBook.title}”缺少有效分类，已停止上传`
    );
  }

  const bookIds = new Set(books.map((book) => book.id));
  if (quotes.some((quote) => !bookIds.has(quote.bookId))) {
    throw new Error('本地备份不完整：摘录缺少对应书籍，已停止上传');
  }
}

async function deleteStaleRows(
  table: 'categories' | 'books' | 'quotes',
  userId: string,
  existingIds: Set<string>,
  currentIds: Set<string>,
  failureLabel: string
): Promise<void> {
  const staleIds = [...existingIds].filter((id) => !currentIds.has(id));
  for (const batch of chunk(staleIds, DELETE_BATCH_SIZE)) {
    const { error } = await supabase
      .from(table)
      .delete()
      .eq('user_id', userId)
      .in('id', batch);
    if (error) throw syncError(failureLabel, error);
  }
}

export async function pushAllData(
  categories: Category[],
  books: Book[],
  quotes: Quote[]
): Promise<void> {
  const user = await getCurrentUser();
  if (!user) throw new Error('未登录');

  assertLocalSnapshotComplete(categories, books, quotes);

  // 新字段需要远端表先执行 supabase_schema.sql。在任何写入前探测，
  // 避免旧库缺列时同步到一半才失败。
  const { error: quoteSchemaError } = await supabase
    .from('quotes')
    .select('chapter, is_favorite, viewed_at, created_at')
    .limit(1);
  if (quoteSchemaError) {
    throw new Error('云端 quotes 表缺少回顾字段，请先执行 supabase_schema.sql 中的迁移。');
  }

  const [existingCategoryIds, existingBookIds, existingQuoteIds] = await Promise.all([
    selectAllRows(
      'categories',
      'id',
      user.id,
      ['id'],
      ID_PULL_PAGE_SIZE,
      '云端分类读取失败'
    ).then(remoteIds),
    selectAllRows(
      'books',
      'id',
      user.id,
      ['id'],
      ID_PULL_PAGE_SIZE,
      '云端书籍读取失败'
    ).then(remoteIds),
    selectAllRows(
      'quotes',
      'id',
      user.id,
      ['id'],
      ID_PULL_PAGE_SIZE,
      '云端摘录读取失败'
    ).then(remoteIds),
  ]);

  if (
    books.length === 0 &&
    quotes.length === 0 &&
    (existingBookIds.size > 0 || existingQuoteIds.size > 0)
  ) {
    throw new Error('本地没有书籍和摘录，云端已有备份，已停止覆盖');
  }

  const categoryRows = categories.map(cat => ({
    id: cat.id,
    user_id: user.id,
    name: cat.name,
    sort_order: cat.order ?? 0,
  }));
  await upsertBatches(
    'categories',
    categoryRows,
    CATEGORY_BATCH_SIZE,
    '云端分类备份失败',
    '单个分类'
  );

  const bookRows = books.map(book => ({
    id: book.id,
    user_id: user.id,
    category_id: book.categoryId,
    title: book.title,
    author: book.author ?? '',
    cover_type: book.coverType ?? null,
    cover_data: book.coverData ?? null,
    sort_order: book.sortOrder ?? 0,
    created_at: book.createdAt,
  }));
  await upsertBatches(
    'books',
    bookRows,
    BOOK_BATCH_SIZE,
    '云端书籍备份失败',
    '单本书籍'
  );

  const quoteRows = quotes.map(quote => ({
    id: quote.id,
    user_id: user.id,
    book_id: quote.bookId,
    text: quote.text,
    thought: quote.thought ?? '',
    page: quote.page ?? null,
    chapter: quote.chapter ?? null,
    date: quote.date,
    created_at: quote.createdAt,
    is_favorite: Boolean(quote.isFavorite),
    viewed_at: quote.viewedAt ?? null,
    color: quote.color ?? null,
    text_mark_color: quote.textMarkColor ?? null,
    thought_mark_color: quote.thoughtMarkColor ?? null,
    order: 0,
  }));
  await upsertBatches(
    'quotes',
    quoteRows,
    QUOTE_BATCH_SIZE,
    '云端摘录备份失败',
    '单条摘录'
  );

  // 新快照全部上传成功后再清理旧数据，避免中途失败时云端摘录出现空档。
  await deleteStaleRows(
    'quotes',
    user.id,
    existingQuoteIds,
    new Set(quotes.map((quote) => quote.id)),
    '云端旧摘录清理失败'
  );
  await deleteStaleRows(
    'books',
    user.id,
    existingBookIds,
    new Set(books.map((book) => book.id)),
    '云端旧书籍清理失败'
  );
  await deleteStaleRows(
    'categories',
    user.id,
    existingCategoryIds,
    new Set(categories.map((category) => category.id)),
    '云端旧分类清理失败'
  );
}

// ─── Pull remote data from Supabase ───────────────────────────────────────────

export async function pullAllData(): Promise<{
  categories: Category[];
  books: Book[];
  quotes: Quote[];
}> {
  const user = await getCurrentUser();
  if (!user) throw new Error('未登录');

  const [cats, books, quotes] = await Promise.all([
    selectAllRows(
      'categories',
      '*',
      user.id,
      ['sort_order', 'id'],
      CATEGORY_PULL_PAGE_SIZE,
      '云端分类读取失败'
    ),
    selectAllRows(
      'books',
      '*',
      user.id,
      ['created_at', 'id'],
      BOOK_PULL_PAGE_SIZE,
      '云端书籍读取失败'
    ),
    selectAllRows(
      'quotes',
      '*',
      user.id,
      ['id'],
      QUOTE_PULL_PAGE_SIZE,
      '云端摘录读取失败'
    ),
  ]);

  if (cats.length === 0 && books.length === 0 && quotes.length === 0) {
    throw new Error('云端暂无可用备份，本地数据未改动');
  }

  return {
    categories: cats.map(c => ({
      id: c.id,
      name: c.name,
      isPreset: false,
      order: c.sort_order || 0,
      sortOrder: c.sort_order || 0,
      color: c.color,
      createdAt: new Date().toISOString(),
    })) as Category[],
    books: books.map(b => ({
      id: b.id,
      categoryId: b.category_id,
      title: b.title,
      author: b.author || '',
      coverType: (b.cover_type as any) || null,
      coverData: b.cover_data || null,
      sortOrder: b.sort_order || 0,
      createdAt: b.created_at || new Date().toISOString(),
      updatedAt: b.created_at || new Date().toISOString(),
    })) as Book[],
    quotes: quotes.map(q => ({
      id: q.id,
      bookId: q.book_id,
      text: q.text,
      thought: q.thought || '',
      page: q.page || null,
      chapter: q.chapter || null,
      date: q.date || new Date().toISOString(),
      viewedAt: q.viewed_at || null,
      isFavorite: Boolean(q.is_favorite),
      color: q.color || undefined,
      textMarkColor: q.text_mark_color || undefined,
      thoughtMarkColor: q.thought_mark_color || undefined,
      createdAt: q.created_at || q.date || new Date().toISOString(),
      updatedAt: q.date || new Date().toISOString(),
      order: q.order || 0,
    })) as Quote[],
  };
}
