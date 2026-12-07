import { mergeLocales } from '@univerjs/presets';
import coreZh from '@univerjs/preset-sheets-core/locales/zh-CN';
import filterZh from '@univerjs/preset-sheets-filter/locales/zh-CN';
import sortZh from '@univerjs/preset-sheets-sort/locales/zh-CN';
import conditionalFormattingZh from '@univerjs/preset-sheets-conditional-formatting/locales/zh-CN';

const filterUiZh = filterZh['sheets-filter-ui'];

// mergeLocales is shallow by namespace, so keep the full filter UI locale when overriding its tooltip.
export const workbookEditorZhCN = mergeLocales(coreZh, filterZh, sortZh, conditionalFormattingZh, {
  'sheets-filter-ui': {
    ...filterUiZh,
    toolbar: {
      ...filterUiZh.toolbar,
      'smart-toggle-filter-tooltip': '共享筛选 · 协作者可见',
    },
  },
});
