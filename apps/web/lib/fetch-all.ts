import { apiClient } from './api';

/**
 * Every record of a paged list, for an export: what is on screen is one page, and a file with
 * one page in it looks complete.
 */
export async function fetchAll(path: string, params: Record<string, unknown> = {}): Promise<any[]> {
  const items: any[] = [];
  for (let page = 1; ; page += 1) {
    const { data } = await apiClient.get(path, { params: { ...params, page, limit: 100 } });
    const batch: any[] = data.data?.items ?? [];
    items.push(...batch);
    if (!batch.length || items.length >= Number(data.data?.total ?? 0)) return items;
  }
}
