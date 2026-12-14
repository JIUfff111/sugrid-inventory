import CopyTextButton from '@/components/CopyTextButton';
import type { InventoryStatusDefinition } from '@/components/InventoryStatusDialog';
import type { InventoryTablePreferences } from '@/lib/inventory-table-preferences';
import { formatCPUDisplay, formatGPUDisplay, formatScreenDisplay } from '@/lib/sku-display';
export { inventoryBusinessCapabilityText } from '@/lib/inventory-destinations';

export function inventoryVisiblePreferences(preferences: InventoryTablePreferences, canViewAmount: boolean) {
  if (canViewAmount) return preferences;
  // 权限变更前可能只勾选了采购价。显示基础标识，同时保留用户原列设置。
  const fallback = !preferences.columns.some(column => column.visible && column.key !== 'purchasePrice');
  const columns = preferences.columns.map(column => {
    if (column.key === 'purchasePrice') return { ...column, visible: false };
    if (fallback && (column.key === 'serial' || column.key === 'machine')) return { ...column, visible: true };
    return column;
  });
  return { ...preferences, columns };
}

export function groupInventoryStatuses(definitions: InventoryStatusDefinition[], pinnedIds: string[], selectedIds: string[]) {
  const eligible = definitions.filter(item => item.isActive || Number(item.machineCount) > 0 || selectedIds.includes(item.id));
  return [
    ...pinnedIds.flatMap(id => eligible.filter(item => item.id === id)),
    ...eligible.filter(item => !pinnedIds.includes(item.id)),
  ];
}

export function inventoryStatusMenuPosition(
  trigger: Pick<DOMRect, 'top' | 'bottom' | 'right'>,
  viewportWidth: number,
  viewportHeight: number,
) {
  const gap = 6;
  const inset = 8;
  const width = Math.min(300, viewportWidth - inset * 2);
  const above = Math.max(0, trigger.top - gap - inset);
  const below = Math.max(0, viewportHeight - trigger.bottom - gap - inset);
  const openUp = below < 248 && above > below;
  return {
    width: `${width}px`,
    left: `${Math.max(inset, Math.min(trigger.right - width, viewportWidth - width - inset))}px`,
    top: openUp ? 'auto' : `${trigger.bottom + gap}px`,
    bottom: openUp ? `${viewportHeight - trigger.top + gap}px` : 'auto',
    maxHeight: `${Math.min(352, openUp ? above : below)}px`,
  };
}

export function InventoryIdentifier({ value, label, secondary = false }: {
  value: string;
  label: 'SN' | '编号';
  secondary?: boolean;
}) {
  // 给末四位留出独立空间，前段用剩余宽度；复制与读屏仍使用完整标识。
  const characters = Array.from(value);
  return <div className={`inventory-identifier flex min-w-0 items-center gap-1 text-xs ${secondary ? 'text-ink-soft' : 'text-ink-deep'}`}>
    <span title={value} className="flex min-w-0 whitespace-nowrap font-mono">
      <span className="sr-only">{value}</span>
      <span aria-hidden="true" className="min-w-0 overflow-hidden text-ellipsis">{characters.slice(0, -4).join('')}</span>
      <span aria-hidden="true" className="shrink-0 font-semibold">{characters.slice(-4).join('')}</span>
    </span>
    <CopyTextButton value={value} label={label} />
  </div>;
}

type Configuration = {
  productType: string;
  cpu: string;
  ram: string;
  storage: string;
  color: string | null;
  gpu: string | null;
  screen: string;
  touchScreen: number | null;
};

export function InventoryConfiguration({ item }: { item: Configuration }) {
  const phone = item.productType === '手机';
  const primary = phone
    ? item.storage?.trim()
    : [formatCPUDisplay(item.cpu), item.ram?.trim(), item.storage?.trim()].filter(Boolean).join(' · ');
  const secondary = phone
    ? item.color?.trim() || '颜色未记录'
    : [formatGPUDisplay(item.gpu), formatScreenDisplay(item.screen), item.touchScreen ? '触屏' : ''].filter(Boolean).join(' · ');
  return <div className="min-w-0 text-xs leading-5">
    <div className="truncate text-ink" title={primary}>{primary || '-'}</div>
    {secondary && <div className="truncate text-ink-soft" title={secondary}>{secondary}</div>}
  </div>;
}

type StockLocation = {
  status: string;
  destination: string;
  exchangeReservationId?: string | null;
};

export function showInventoryDestination(item: StockLocation, warehouseVisible: boolean) {
  return !warehouseVisible || item.destination !== 'current_stock' || item.status !== 'in_stock' || Boolean(item.exchangeReservationId);
}

export function inventoryAge(item: { destination: string; inboundDays: number | null; daysInWarehouse: number | null }) {
  const inWarehouse = item.destination === 'current_stock';
  const days = inWarehouse ? item.daysInWarehouse : item.inboundDays;
  const value = days !== null && Number.isFinite(days) && days >= 0 ? `${days} 天` : '待核实';
  let color = 'text-ink';
  if (value === '待核实') color = 'text-warning';
  else if (inWarehouse && days !== null && days > 30) color = 'text-danger';
  else if (inWarehouse && days !== null && days > 7) color = 'text-warning';
  return {
    label: inWarehouse ? '连续在仓天数' : '首次入库距今',
    value,
    text: `${inWarehouse ? '在仓' : '首次入库'} ${value}`,
    color,
  };
}

export function InventoryRemarks({ remark, skuRemark }: { remark: string | null; skuRemark: string | null }) {
  const machineRemark = remark?.trim();
  const skuNote = skuRemark?.trim();
  if (!machineRemark && !skuNote) return null;

  const fullRemark = [machineRemark && `机器备注：${machineRemark}`, skuNote && `SKU备注：${skuNote}`]
    .filter(Boolean)
    .join('\n');
  return <div title={fullRemark} className="min-w-0 text-xs leading-5 text-ink-soft">
    {machineRemark && <p className="truncate text-ink">{machineRemark}</p>}
    {skuNote && <p className="truncate">SKU {skuNote}</p>}
  </div>;
}
