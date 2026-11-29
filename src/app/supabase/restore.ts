import { prepareImportData, type ExportData, type ImportResult } from '../db/prepare'
import type { Book, Category, Quote } from '../types'

export interface PulledCloudData {
  categories: Category[];
  books: Book[];
  quotes: Quote[];
}

export interface RestoreFromCloudOptions {
  pull: () => Promise<PulledCloudData>;
  replace: (data: ExportData) => Promise<ImportResult>;
  refresh: () => Promise<void>;
}

function assertCloudSnapshotComplete(remote: PulledCloudData): void {
  if (remote.books.length > 0 && remote.categories.length === 0) {
    throw new Error('云端备份不完整：书籍缺少分类数据，本地数据未改动')
  }

  const bookIds = new Set(remote.books.map((book) => book.id))
  if (remote.quotes.some((quote) => !bookIds.has(quote.bookId))) {
    throw new Error('云端备份不完整：摘录缺少对应书籍，本地数据未改动')
  }
}

/**
 * 从云端恢复：
 * 1. 拉取云端数据；
 * 2. 整库替换本地数据（修复分类关联后）；
 * 3. 等本地刷新完成才返回，确保页面立即显示最新书架。
 */
export async function restoreFromCloud({
  pull,
  replace,
  refresh,
}: RestoreFromCloudOptions): Promise<{ repairedCount: number }> {
  const remote = await pull();
  assertCloudSnapshotComplete(remote);
  const prepared = prepareImportData({
    exportDate: '',
    version: 1,
    ...remote,
  });
  await replace(prepared.data);
  await refresh();
  return { repairedCount: prepared.repairedCount };
}
