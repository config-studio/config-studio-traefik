import { TraefikWorkspaceIndexer } from '../indexer';
import { TraefikRouter, TraefikService } from '../types';

export function openMatrixModal(
  indexer: TraefikWorkspaceIndexer,
  onOpenWizard: () => void,
  onOpenDoctor?: () => void
) {
  const cs = (window as any).ConfigStudio;
  let isAlive = true;
  let currentFilter = 'all';
  let currentSearch = '';
  let tableCtrl: any = null;
  let issuesListCtrl: any = null;
  let loadingCtrl: any = null;
  const uiControllers: Array<{ destroy?: () => void }> = [];

  const cleanupControllers = () => {
    loadingCtrl?.destroy?.();
    loadingCtrl = null;
    while (uiControllers.length > 0) uiControllers.pop()?.destroy?.();
  };

  const modalCtrl = cs.ui.renderModal({
    id: 'cs-traefik-matrix-overlay',
    title: 'Матрица правил Traefik',
    subtitle: 'Multi-File Directory Provider',
    size: 'xxl',
    height: 'full',
    allowMaximize: true,
    scrollable: false,
    onClose: () => {
      isAlive = false;
      cleanupControllers();
      tableCtrl?.destroy?.();
      tableCtrl = null;
      issuesListCtrl?.destroy?.();
      issuesListCtrl = null;
    },
  });

  const modal = modalCtrl.bodyEl;
  modal.className = 'flex-1 flex flex-col min-h-0';

  indexer.scanWorkspace().then(() => {
    if (isAlive) {
      renderContent();
    }
  });

  function renderContent() {
    cleanupControllers();
    const index = indexer.getIndex();
    if (!index) {
      modal.innerHTML = '';
      loadingCtrl = cs.ui.renderEmptyState(modal, {
        loading: true,
        loadingText: 'Сканирование Traefik конфигураций...',
      });
      return;
    }

    const routers = Array.from(index.routers.values());
    const middlewares = Array.from(index.middlewares.values());
    const services = Array.from(index.services.values());
    const issues = index.issues || [];
    const errorCount = issues.filter((i) => i.severity === 'error').length;
    const warnCount = issues.filter((i) => i.severity === 'warning').length;

    modalCtrl.setSubtitle(`Multi-File Directory Provider • ${index.files.length} файлов конфигурации`);
    modalCtrl.headerActionsEl.innerHTML = `
      <div id="cs-traefik-btn-doctor-host"></div>
      <div id="cs-traefik-btn-new-service-host"></div>
      <div id="cs-traefik-btn-rescan-host"></div>
    `;

    modal.innerHTML = `
      <div id="cs-traefik-stats-host" class="grid grid-cols-2 md:grid-cols-4 gap-3 px-4 pt-3 shrink-0"></div>
      <div id="cs-traefik-filter-host" class="px-4 py-3 shrink-0"></div>

      ${
        issues.length > 0
          ? `
        <div class="cs-traefik-issues-banner">
          <div class="cs-traefik-issues-title">
            <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
            </svg>
            Обнаружено проблем: ${issues.length}
          </div>
          <div id="cs-traefik-issues-host"></div>
        </div>
      `
          : ''
      }

      <div id="cs-traefik-table-host" class="flex-1 min-h-0 px-4 pb-4"></div>
    `;

    const statsHost = modal.querySelector('#cs-traefik-stats-host') as HTMLElement | null;
    if (statsHost) {
      const mountStat = (cfg: any) => {
        const slot = document.createElement('div');
        statsHost.appendChild(slot);
        uiControllers.push(cs.ui.renderStatCard(slot, cfg));
      };
      mountStat({ label: 'Маршрутизаторов', value: routers.length, tone: 'neutral', dense: true });
      mountStat({ label: 'Сервисов бэкенда', value: services.length, tone: 'neutral', dense: true });
      mountStat({ label: 'Middlewares', value: middlewares.length, tone: 'neutral', dense: true });
      mountStat({
        label: errorCount > 0 ? 'Ошибок ссылок' : warnCount > 0 ? 'Предупреждений' : 'Все ссылки валидны',
        value: errorCount + warnCount,
        tone: errorCount > 0 ? 'error' : warnCount > 0 ? 'warning' : 'success',
        dense: true,
      });
    }

    const issuesHost = modal.querySelector('#cs-traefik-issues-host') as HTMLElement | null;
    issuesListCtrl?.destroy?.();
    issuesListCtrl = null;
    if (issuesHost && index.issues.length > 0) {
      issuesListCtrl = cs.ui.renderList(issuesHost, {
        variant: 'rows',
        dense: true,
        scrollable: true,
        maxHeight: '110px',
        items: index.issues.map((iss: any) => ({
          tone: iss.severity === 'error' ? 'error' : 'warning',
          interactive: true,
          leading: {
            badge: {
              text: iss.code,
              variant: iss.severity === 'error' ? 'error' : 'warning',
              size: 'xs',
            },
          },
          title: iss.message,
          actions: [
            {
              label: `${getBasename(iss.file)}:${iss.line}`,
              variant: 'ghost',
              size: 'xs',
              onClick: () => {
                cs.openFile?.(iss.file, { line: iss.line, highlight: true });
                closeModal();
              },
            },
          ],
          onClick: () => {
            cs.openFile?.(iss.file, { line: iss.line, highlight: true });
            closeModal();
          },
        })),
      });
    }

    const filterRouters = (searchQuery = '', filterMode = 'all'): TraefikRouter[] => {
      const query = searchQuery.toLowerCase().trim();
      return routers.filter((r) => {
        if (filterMode === 'tls' && !r.tls) return false;
        if (filterMode === 'issues') {
          const hasIssue = index.issues?.some(
            (i: any) => i.file === r.file && (i.line === r.line || i.message.includes(r.id))
          );
          if (!hasIssue) return false;
        }
        if (!query) return true;
        return (
          r.id.toLowerCase().includes(query) ||
          (r.host && r.host.toLowerCase().includes(query)) ||
          r.rule.toLowerCase().includes(query) ||
          r.service.toLowerCase().includes(query) ||
          r.file.toLowerCase().includes(query) ||
          r.middlewares.some((m) => m.toLowerCase().includes(query))
        );
      });
    };

    const tableHost = modal.querySelector('#cs-traefik-table-host') as HTMLElement;
    tableCtrl?.destroy?.();
    tableCtrl = cs.ui.renderTable(tableHost, {
      rowKey: (r: TraefikRouter) => `${r.file}:${r.line}:${r.id}`,
      dense: true,
      fillHeight: true,
      emptyTitle: 'Маршрутизаторы не найдены',
      afterRender: () => attachJumpHandlers(),
      columns: [
        {
          key: 'status',
          label: 'Статус',
          width: '60px',
          align: 'center',
          render: (r: TraefikRouter) => {
            const routerIssues =
              index.issues?.filter((i: any) => i.file === r.file && (i.line === r.line || i.message.includes(r.id))) ||
              [];
            const dotStatus =
              routerIssues.length > 0
                ? routerIssues.some((i: any) => i.severity === 'error')
                  ? 'error'
                  : 'warning'
                : 'online';
            return {
              statusDot: {
                status: dotStatus,
                title: dotStatus === 'online' ? 'Валиден' : 'Есть проблемы',
              },
            };
          },
        },
        {
          key: 'id',
          label: 'Маршрутизатор & Файл',
          sortable: true,
          sortValue: (r: TraefikRouter) => r.id,
          render: (r: TraefikRouter) => ({
            html: `<div class="cs-traefik-cell-main">
              <span class="cs-traefik-router-name">${escapeHtml(r.id)}</span>
              <span class="cs-traefik-file-link" data-file="${escapeHtml(r.file)}" data-line="${r.line}">
                ${escapeHtml(getBasename(r.file))}:${r.line}
              </span>
            </div>`,
          }),
        },
        {
          key: 'rule',
          label: 'Хост / Правило',
          sortable: true,
          sortValue: (r: TraefikRouter) => r.host || r.rule,
          render: (r: TraefikRouter) => ({
            html: `<div class="cs-traefik-cell-host" title="${escapeHtml(r.rule)}">
              ${
                r.host
                  ? `<span class="cs-traefik-host-text">${escapeHtml(r.host)}</span>`
                  : `<code class="cs-traefik-rule-code">${escapeHtml(r.rule)}</code>`
              }
            </div>`,
          }),
        },
        {
          key: 'entryPoints',
          label: 'EntryPoints',
          hideBelow: 'sm',
          render: (r: TraefikRouter) => ({
            html: r.entryPoints.map((ep) => `<span class="cs-traefik-ep-badge">${escapeHtml(ep)}</span>`).join(' ') || '—',
          }),
        },
        {
          key: 'tls',
          label: 'TLS',
          sortable: true,
          sortValue: (r: TraefikRouter) => (r.tls ? r.certResolver || 'TLS' : 'HTTP'),
          render: (r: TraefikRouter) => ({
            badge: r.tls
              ? { text: r.certResolver || 'TLS', variant: 'success', size: 'sm' }
              : { text: 'HTTP', variant: 'neutral', size: 'sm' },
          }),
        },
        {
          key: 'service',
          label: 'Бэкенд (Service)',
          sortable: true,
          sortValue: (r: TraefikRouter) => r.service,
          render: (r: TraefikRouter) => {
            const svc = index.services.get(r.service.replace(/@file$/, ''));
            const backendUrls = svc?.servers?.join(', ') || '—';
            return {
              html: `<div class="cs-traefik-backend-cell">
                <span class="cs-traefik-svc-name" title="${svc ? `${escapeHtml(getBasename(svc.file))}:${svc.line}` : 'Не найден'}" data-file="${escapeHtml(svc?.file || r.file)}" data-line="${svc?.line || r.serviceLine || r.line}">
                  ${escapeHtml(r.service)}
                </span>
                <span class="cs-traefik-backend-url" title="${escapeHtml(backendUrls)}">${escapeHtml(backendUrls)}</span>
              </div>`,
            };
          },
        },
        {
          key: 'middlewares',
          label: 'Middlewares',
          hideBelow: 'md',
          render: (r: TraefikRouter) => {
            if (r.middlewares.length === 0) return '—';
            const mwBadges = r.middlewares.map((mw) => {
              const clean = mw.replace(/@file$/, '');
              const exists = index.middlewares.has(clean);
              const mwDef = index.middlewares.get(clean);
              const title = exists
                ? `${clean} (${mwDef?.summary || mwDef?.type})`
                : `ОШИБКА: Middleware '${clean}' не найден в правилах!`;

              return `<span class="cs-traefik-mw-badge ${exists ? 'valid' : 'invalid'}" title="${escapeHtml(title)}" data-mw="${escapeHtml(mw)}" data-file="${escapeHtml(r.file)}" data-line="${r.middlewareLines?.[mw] || r.line}">
                ${escapeHtml(clean)}${!exists ? '<span class="cs-mw-broken">✖</span>' : ''}
              </span>`;
            });
            return { html: `<div class="cs-traefik-mw-list">${mwBadges.join('')}</div>` };
          },
        },
        {
          key: 'actions',
          label: 'Действие',
          align: 'right',
          render: (r: TraefikRouter) => ({
            actions: [
              {
                label: 'Открыть →',
                variant: 'secondary',
                size: 'xs',
                onClick: () => {
                  cs.openFile?.(r.file, { line: r.line, highlight: true });
                  closeModal();
                },
              },
            ],
          }),
        },
      ],
      data: filterRouters(currentSearch, currentFilter),
    });

    const filterHost = modal.querySelector('#cs-traefik-filter-host') as HTMLElement | null;
    if (filterHost) {
      const filterCtrl = cs.ui.renderFilterBar(filterHost, {
        searchValue: currentSearch,
        searchPlaceholder: 'Поиск по имени, хосту, бэкенду или middleware...',
        onSearchChange: (val: string) => {
          currentSearch = val;
          tableCtrl?.setRows?.(filterRouters(currentSearch, currentFilter));
        },
        tabs: [
          { id: 'all', label: 'Все', badge: routers.length },
          { id: 'tls', label: 'TLS', badge: routers.filter((r) => r.tls).length },
          { id: 'issues', label: 'Проблемы', badge: issues.length, badgeColor: issues.length > 0 ? 'red' : 'gray' },
        ],
        activeTabId: currentFilter,
        onTabChange: (id: string) => {
          currentFilter = id || 'all';
          filterCtrl.setActiveTabId(currentFilter);
          tableCtrl?.setRows?.(filterRouters(currentSearch, currentFilter));
        },
      });
      uiControllers.push(filterCtrl);
    }

    uiControllers.push(
      cs.ui.renderButton(modalCtrl.headerActionsEl.querySelector('#cs-traefik-btn-doctor-host') as HTMLElement, {
        label: 'Traefik Doctor',
        title: 'Запустить диагностику Traefik Doctor',
        variant: 'secondary',
        size: 'xs',
        onClick: () => {
          closeModal();
          if (onOpenDoctor) onOpenDoctor();
        },
      }),
      cs.ui.renderButton(modalCtrl.headerActionsEl.querySelector('#cs-traefik-btn-new-service-host') as HTMLElement, {
        label: '+ Новый сервис',
        variant: 'primary',
        size: 'xs',
        onClick: () => {
          closeModal();
          onOpenWizard();
        },
      })
    );

    const rescanBtnHost = modalCtrl.headerActionsEl.querySelector('#cs-traefik-btn-rescan-host') as HTMLElement | null;
    if (rescanBtnHost) {
      const rescanCtrl = cs.ui.renderButton(rescanBtnHost, {
        label: '↻',
        title: 'Обновить граф правил',
        variant: 'secondary',
        size: 'xs',
        onClick: async () => {
          rescanCtrl.setLoading?.(true);
          await indexer.scanWorkspace();
          renderContent();
        },
      });
      uiControllers.push(rescanCtrl);
    }
  }

  function attachJumpHandlers() {
    // 1-Click Jump to Editor with Line Flash
    modal.querySelectorAll('[data-file]').forEach((el: Element) => {
      el.addEventListener('click', (e: Event) => {
        e.stopPropagation();
        const file = el.getAttribute('data-file');
        const lineStr = el.getAttribute('data-line');
        const line = lineStr ? parseInt(lineStr, 10) : 1;

        if (file && (window as any).ConfigStudio?.openFile) {
          (window as any).ConfigStudio.openFile(file, { line, highlight: true });
          closeModal();
        }
      });
    });

    // Click on Middleware Badge -> Jump to Definition in mw-*.yml!
    modal.querySelectorAll('.cs-traefik-mw-badge').forEach((badge: Element) => {
      badge.addEventListener('click', (e: Event) => {
        e.stopPropagation();
        const mwName = badge.getAttribute('data-mw');
        if (!mwName) return;
        const def = indexer.findDefinition(mwName);
        if (def && (window as any).ConfigStudio?.openFile) {
          (window as any).ConfigStudio.openFile(def.file, { line: def.line, highlight: true });
          closeModal();
        } else {
          // If not found in index, jump to reference in router
          const file = badge.getAttribute('data-file');
          const lineStr = badge.getAttribute('data-line');
          if (file && (window as any).ConfigStudio?.openFile) {
            (window as any).ConfigStudio.openFile(file, { line: lineStr ? parseInt(lineStr, 10) : 1, highlight: true });
            closeModal();
          }
        }
      });
    });
  }

  function closeModal() {
    modalCtrl.close();
  }

  renderContent();
}

function escapeHtml(str: string): string {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function getBasename(path: string): string {
  if (!path) return '';
  return path.split(/[\\/]/).pop() || path;
}
