export const EMPTY_FILTERS = {
  warehouseId: '',
  brand: '',
  model: '',
  inboundFrom: '',
  inboundTo: '',
  productType: '',
  cpu: '',
  ram: '',
  storage: '',
  gpu: '',
  screen: '',
  color: '',
  snContains: '',
  itemNumberContains: '',
  remarks: '',
  touchScreen: '',
};

export type InventoryFilters = typeof EMPTY_FILTERS;

export const PRIMARY_DESTINATIONS = ['all', 'current_stock', 'renting', 'sold'];
export const OTHER_DESTINATIONS = ['external', 'in_transit', 'after_sale', 'returning', 'returned', 'unverified'];

export function visibleOtherDestinations(places: Record<string, number>, selected: string) {
  return OTHER_DESTINATIONS.filter(key => places[key] > 0 || key === selected);
}

export const BUSINESS_OPTIONS = [
  { value: '', label: '全部业务资格' },
  { value: 'sales', label: '可销售' },
  { value: 'rentals', label: '可出租' },
  { value: 'transfers', label: '可调拨' },
  { value: 'supplierReturns', label: '可退供' },
  { value: 'paused', label: '全部暂停' },
];

export function readInventoryListQuery(searchParams: URLSearchParams) {
  // On a direct transfer link, the hidden list starts with its own defaults.
  const params = searchParams.has('view') ? new URLSearchParams() : searchParams;
  const inventoryId = params.get('inventoryId')?.trim() || '';
  const serials = [...new Set(params.getAll('sn').map(sn => sn.trim()).filter(Boolean))];
  const customStatusIds = [...new Set(params.getAll('customStatusId').filter(Boolean))];
  const rawStatus = params.get('status');
  const linkedMachine = inventoryId || serials.length;
  let status = linkedMachine || rawStatus === 'custom' || rawStatus === '' ? 'all' : 'current_stock';
  if (rawStatus && (PRIMARY_DESTINATIONS.includes(rawStatus) || OTHER_DESTINATIONS.includes(rawStatus))) {
    status = rawStatus;
  }
  const filters = { ...EMPTY_FILTERS };
  for (const key of Object.keys(filters) as (keyof InventoryFilters)[]) filters[key] = params.get(key) || '';
  const pageSize = Number(params.get('pageSize'));
  const page = Number(params.get('page'));
  return {
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    pageSize: [20, 50, 100].includes(pageSize) ? pageSize : 20,
    search: serials.length ? serials.join(', ') : params.get('search') || '',
    configSearch: params.get('configSearch') || '',
    status,
    customStatusIds,
    business: BUSINESS_OPTIONS.find(option => option.value === params.get('business'))?.value || '',
    filters,
    serials,
    inventoryId,
  };
}

export function buildInventoryQueryParams(input: ReturnType<typeof readInventoryListQuery>, paginate = true) {
  const params = new URLSearchParams();
  if (paginate) {
    params.set('page', String(input.page));
    params.set('pageSize', String(input.pageSize));
  }
  if (input.inventoryId) params.set('inventoryId', input.inventoryId);
  if (input.serials.length) input.serials.forEach(serial => params.append('sn', serial));
  else if (input.search) {
    params.set('search', input.search);
    params.set('searchMode', 'machine');
  }
  if (input.configSearch) params.set('configSearch', input.configSearch);
  params.set('status', input.status);
  input.customStatusIds.forEach(id => params.append('customStatusId', id));
  if (input.business) params.set('business', input.business);
  Object.entries(input.filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  return params;
}

export function inventoryMachineHref(inventoryId: string) {
  return `/inventory?${new URLSearchParams({ status: 'all', inventoryId })}`;
}

export function inventoryListHref(query: string) {
  return `/inventory?${query || 'status=current_stock'}`;
}

function withListPosition(query: string, scrollTop?: number) {
  const params = new URLSearchParams(query);
  if (scrollTop !== undefined) params.set('scrollTop', String(Math.max(0, Math.round(scrollTop))));
  return params.toString();
}

export function inventoryAnalysisHref(query: string, scrollTop?: number) {
  return query ? `/inventory/analysis?${withListPosition(query, scrollTop)}` : '/inventory/analysis';
}

export function inventoryAnalysisScope(searchParams: URLSearchParams) {
  const params = new URLSearchParams(searchParams);
  if (!params.has('status')) params.set('status', readInventoryListQuery(params).status);
  const listQuery = params.toString();
  // List position belongs to the return link, not the report or its drill-down state.
  params.delete('page');
  params.delete('pageSize');
  params.delete('scrollTop');
  return { listQuery, query: params.toString() };
}

function listEntryQuery(searchParams: URLSearchParams, appliedQuery?: string) {
  const params = buildInventoryQueryParams(readInventoryListQuery(searchParams));
  // Local changes to filters or pagination invalidate the previous scroll position.
  if (appliedQuery && params.toString() !== appliedQuery) return appliedQuery;
  const top = searchParams.get('scrollTop');
  if (top !== null && /^\d+$/.test(top)) params.set('scrollTop', top);
  return params.toString();
}

export function inventoryNavigationScope(href: string, applied: { source: string; query: string } | null, savedTabHref?: string) {
  const { pathname, searchParams } = new URL(href, 'http://workspace.local');
  if (pathname === '/inventory') {
    // Transfers share the tab with the list. Only a live list can supply the menu here.
    if (searchParams.has('view')) return { listQuery: applied?.query || '', tabQuery: '', analysisQuery: '', fromList: false };
    // A new list URL takes precedence over edits made on another entry.
    const listQuery = listEntryQuery(searchParams, applied?.source === href ? applied.query : undefined);
    return { listQuery, tabQuery: listQuery, analysisQuery: listQuery, fromList: true };
  }

  // The list may still be unmounted when a different workspace is refreshed.
  const entry = new URL(savedTabHref ?? applied?.source ?? '/', 'http://workspace.local');
  let tabQuery = entry.pathname === '/inventory' && !entry.searchParams.has('view')
    ? listEntryQuery(entry.searchParams, applied?.query) : '';
  if (pathname === '/inventory/analysis') {
    const { listQuery } = inventoryAnalysisScope(searchParams);
    // Only a matching live list can acquire a new position from the report link.
    if (tabQuery && applied && searchParams.has('scrollTop') && !searchParams.has('view')) {
      const snapshot = listEntryQuery(searchParams, applied.query);
      if (snapshot !== applied.query) tabQuery = snapshot;
    }
    return { listQuery, tabQuery, analysisQuery: listQuery, fromList: false };
  }
  return { listQuery: tabQuery || applied?.query || '', tabQuery, analysisQuery: '', fromList: false };
}

export function openInventoryAnalysis(router: { push: (href: string, options: { scroll: boolean }) => void }, query: string) {
  const list = document.querySelector('[data-workspace-id="inventory"][data-workspace-active="true"]');
  const snapshot = withListPosition(query, list?.scrollTop);
  if (list) {
    // Browser Back and the explicit return link must restore the same applied list.
    window.history.replaceState(null, '', inventoryListHref(snapshot));
  }
  router.push(inventoryAnalysisHref(snapshot), { scroll: false });
}

// A repeated machine link can have the same URL but a different applied destination.
export function inventoryNavigationTarget(params: URLSearchParams, appliedQuery: string) {
  if (!params.size || params.has('view')) return null;
  const next = readInventoryListQuery(params);
  return buildInventoryQueryParams(next).toString() === appliedQuery ? null : next;
}
