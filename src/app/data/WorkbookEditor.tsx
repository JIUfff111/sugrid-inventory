'use client';

import { useEffect, useRef, useState } from 'react';
import { CommandType, LocaleType, createUniver, defaultTheme, mergeLocales, type IWorkbookData } from '@univerjs/presets';
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter';
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort';
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting';
import coreZh from '@univerjs/preset-sheets-core/locales/zh-CN';
import filterZh from '@univerjs/preset-sheets-filter/locales/zh-CN';
import sortZh from '@univerjs/preset-sheets-sort/locales/zh-CN';
import conditionalFormattingZh from '@univerjs/preset-sheets-conditional-formatting/locales/zh-CN';
import '@univerjs/preset-sheets-core/lib/index.css';
import '@univerjs/preset-sheets-filter/lib/index.css';
import '@univerjs/preset-sheets-sort/lib/index.css';
import '@univerjs/preset-sheets-conditional-formatting/lib/index.css';

export interface WorkbookEditorHandle {
  snapshot(): IWorkbookData;
}

interface Props {
  initial: IWorkbookData;
  readonly: boolean;
  toolsVisible: boolean;
  onChange(): void;
  onReady(editor: WorkbookEditorHandle | null): void;
}

const zh = mergeLocales(coreZh, filterZh, sortZh, conditionalFormattingZh);
const localPermissionResource = 'SHEET_AuthzIoMockService_PLUGIN';

/** Univer's local role map belongs to this editor session, not the saved document. */
export function durableWorkbookSnapshot(snapshot: IWorkbookData): IWorkbookData {
  if (!snapshot.resources?.some(resource => resource.name === localPermissionResource)) return snapshot;
  return { ...snapshot, resources: snapshot.resources.filter(resource => resource.name !== localPermissionResource) };
}

export default function WorkbookEditor({ initial, readonly, toolsVisible, onChange, onReady }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const initialData = useRef(initial);
  const workbookRef = useRef<ReturnType<ReturnType<typeof createUniver>['univerAPI']['createWorkbook']> | null>(null);
  const callbacks = useRef({ onChange, onReady });
  const setToolsVisibility = useRef<((visible: boolean) => void) | null>(null);
  const modeQueue = useRef<Promise<void>>(Promise.resolve());
  const modeVersion = useRef(0);
  const alive = useRef(false);
  const durableState = useRef('');
  const [switchingMode, setSwitchingMode] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    callbacks.current = { onChange, onReady };
  }, [onChange, onReady]);

  useEffect(() => {
    const target = container.current;
    if (!target) return;
    let dispose: (() => void) | undefined;
    try {
      const { univer, univerAPI } = createUniver({
        locale: LocaleType.ZH_CN,
        locales: { [LocaleType.ZH_CN]: zh },
        theme: defaultTheme,
        presets: [
          UniverSheetsCorePreset({ container: target, header: true, toolbar: true, formulaBar: true, ribbonType: 'simple', disableAutoFocus: true }),
          UniverSheetsFilterPreset(),
          UniverSheetsSortPreset(),
          UniverSheetsConditionalFormattingPreset(),
        ],
      });
      dispose = () => univer.dispose();
      setToolsVisibility.current = visible => {
        const parts = univerAPI.Enum.BuiltInUIPart;
        univerAPI.setUIVisible(parts.TOOLBAR, visible).setUIVisible(parts.HEADER, visible);
      };
      const workbook = univerAPI.createWorkbook(durableWorkbookSnapshot(structuredClone(initialData.current)));
      workbookRef.current = workbook;
      alive.current = true;
      durableState.current = JSON.stringify(durableWorkbookSnapshot(workbook.save()));
      const subscription = univerAPI.addEvent(univerAPI.Event.CommandExecuted, event => {
        if (event.type !== CommandType.MUTATION || event.options?.fromCollab || event.options?.onlyLocal) return;
        const next = JSON.stringify(durableWorkbookSnapshot(workbook.save()));
        if (next === durableState.current) return;
        durableState.current = next;
        callbacks.current.onChange();
      });
      dispose = () => {
        subscription.dispose();
        univer.dispose();
      };
      callbacks.current.onReady({ snapshot: () => durableWorkbookSnapshot(workbook.save()) });
    } catch (cause) {
      console.error('Workbook editor could not be initialized', cause);
      alive.current = false;
      dispose?.();
      setError(true);
      return;
    }
    return () => {
      alive.current = false;
      modeVersion.current += 1;
      callbacks.current.onReady(null);
      workbookRef.current = null;
      setToolsVisibility.current = null;
      dispose?.();
    };
  }, []);

  useEffect(() => {
    setToolsVisibility.current?.(toolsVisible);
  }, [toolsVisible]);

  useEffect(() => {
    const workbook = workbookRef.current;
    if (!workbook) return;
    const version = ++modeVersion.current;
    setSwitchingMode(true);
    if (readonly) workbook.setEditable(false);
    modeQueue.current = modeQueue.current.catch(() => {}).then(async () => {
      if (!alive.current || version !== modeVersion.current) return;
      const permission = workbook.getWorkbookPermission();
      if (readonly) await permission.setReadOnly();
      else await permission.setEditable();
      if (!alive.current || version !== modeVersion.current) return;
      if (!readonly) workbook.setEditable(true);
      setSwitchingMode(false);
    }).catch(cause => {
      console.error('Workbook permission change failed', cause);
      if (alive.current && version === modeVersion.current) setError(true);
    });
  }, [readonly]);

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border border-line bg-white">
      {error && <div role="alert" className="absolute inset-0 z-10 grid place-content-center bg-white p-6 text-sm text-danger">表格编辑器无法载入，请返回列表后重新打开。</div>}
      {switchingMode && !error && <div role="status" className="absolute inset-0 z-10 grid place-content-center bg-white/75 p-6 text-sm text-ink-soft">正在设置表格权限…</div>}
      <div ref={container} data-readonly={readonly} className="absolute inset-0" aria-label={readonly ? '只读工作表' : '工作表编辑器'} />
    </div>
  );
}
