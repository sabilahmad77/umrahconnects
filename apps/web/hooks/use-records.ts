'use client';

import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';

/** How many matches a form field offers at once; the rest are found by typing. */
export const RECORDS_OFFERED = 50;

function useSettled(value: string, ms = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** The first matches of a paged list that takes `search`, such as `pilgrims`, `bookings` or `groups`. */
export function useRecordSearch(resource: string, search: string) {
  const term = useSettled(search.trim());
  return useQuery({
    // Under the resource's own key, so adding a record refreshes the choices too.
    queryKey: [resource, 'choices', term],
    queryFn: async () => {
      const { data } = await apiClient.get(`/${resource}`, { params: { limit: RECORDS_OFFERED, search: term || undefined } });
      return data.data as { items: any[]; total: number };
    },
    placeholderData: keepPreviousData,
  });
}
