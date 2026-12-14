import CopyTextButton from '@/components/CopyTextButton';
import type { InventoryStatusDefinition } from '@/components/InventoryStatusDialog';
import { formatCPUDisplay, formatGPUDisplay, formatScreenDisplay } from '@/lib/sku-display';

export function groupInventoryStatuses(definitions: InventoryStatusDefinition[], pinnedIds: string[], availableWidth: number) {
  const eligible = definitions.filter(item => item.isActive === true || item.isActive === 1 || Number(item.machineCount) > 0);
  const pinned = pinnedIds.flatMap(id => eligible.filter(item => item.id === id));
  const unpinned = eligible.filter(item => !pinnedIds.includes(item.id));
  // 每个按钮保留 24px 内边距和 6px 间距，超长名称在栏内省略，菜单中可读全文。
  const widths = pinned.map(item => Math.min(144, Array.from(item.name).length * 12 + 24) + 6);
  const needsMenu = unpinned.length > 0 || widths.reduce((sum, width) => sum + width, 0) > availableWidth;
  let remaining = availableWidth - (needsMenu ? 136 : 0);
  let visibleCount = 0;
  for (const width of widths) {
    if (width > remaining) break;
    remaining -= width;
    visibleCount++;
  }
  return {
    visible: pinned.slice(0, visibleCount),
    other: [...pinned.slice(visibleCount), ...unpinned],
  };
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
  locationType?: string;
  statusRecord?: { locationType?: string | null } | null;
  exchangeReservationId?: string | null;
};

export function showInventoryDestination(item: StockLocation, warehouseVisible: boolean) {
  return !warehouseVisible || item.status !== 'in_stock' || Boolean(item.exchangeReservationId);
}

export function inventoryAge(item: StockLocation & { inboundDays: number }) {
  const external = item.locationType === 'external' || item.statusRecord?.locationType === 'external';
  const inWarehouse = item.status === 'in_stock' || (item.status === 'custom' && !external);
  const days = Math.max(0, Number(item.inboundDays || 0));
  let color = 'text-ink';
  if (inWarehouse && days > 30) color = 'text-danger';
  else if (inWarehouse && days > 7) color = 'text-warning';
  return {
    label: inWarehouse ? '在库天数' : '入库距今',
    value: `${days} 天`,
    text: `${inWarehouse ? '在库' : '距入库'} ${days} 天`,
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
