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

export const PRIMARY_DESTINATIONS = ['all', 'current_stock', 'renting', 'external', 'sold'];
export const OTHER_DESTINATIONS = ['in_transit', 'after_sale', 'returning', 'returned', 'unverified'];
export const BUSINESS_OPTIONS = [
  { value: '', label: '全部业务资格' },
  { value: 'sales', label: '可销售' },
  { value: 'rentals', label: '可出租' },
  { value: 'transfers', label: '可调拨' },
  { value: 'supplierReturns', label: '可退供' },
  { value: 'paused', label: '全部暂停' },
];

export function readInventoryListQuery(params: URLSearchParams) {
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

export function inventoryAnalysisHref(query: string, scrollTop?: number) {
  if (!query) return '/inventory/analysis';
  const params = new URLSearchParams(query);
  if (scrollTop !== undefined) params.set('scrollTop', String(Math.max(0, Math.round(scrollTop))));
  return `/inventory/analysis?${params}`;
}

// A repeated machine link can have the same URL but a different applied destination.
export function inventoryNavigationTarget(params: URLSearchParams, appliedQuery: string) {
  if (!params.size || params.has('view')) return null;
  const next = readInventoryListQuery(params);
  return buildInventoryQueryParams(next).toString() === appliedQuery ? null : next;
}
