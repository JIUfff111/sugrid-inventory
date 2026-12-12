export interface PurchaseMachineLookup {
  sn?: string | null;
  itemNumber?: string | null;
  brand?: string | null;
  model?: string | null;
  productType?: string | null;
  cpu?: string | null;
  ram?: string | null;
  storage?: string | null;
  gpu?: string | null;
  screen?: string | null;
  color?: string | null;
}

export function purchaseMachineFocusTerm(item: PurchaseMachineLookup): string {
  return item.sn?.trim() || item.itemNumber?.trim() || `${item.brand || ''} ${item.model || ''}`.trim();
}

export function filterPurchaseMachines<T extends PurchaseMachineLookup>(items: T[], query: string): T[] {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return items;
  return items.filter((item) => [
    item.sn, item.itemNumber, item.brand, item.model, `${item.brand || ''} ${item.model || ''}`,
    item.productType, item.cpu, item.ram, item.storage, item.color, item.gpu, item.screen,
  ].some((field) => String(field || '').toLocaleLowerCase().includes(term)));
}
