import { executeRemoteDoctorSsh, queryTraefikApi, RemoteSshStatus, runLocalAudit, TraefikDoctorReport } from '../doctor';
import { TraefikWorkspaceIndexer } from '../indexer';

export function openDoctorModal(indexer: TraefikWorkspaceIndexer, onOpenMatrix?: () => void) {
  const cs = (window as any).ConfigStudio;
  let issuesTableCtrl: any = null;
  let runtimeErrListCtrl: any = null;
  let unloadedListCtrl: any = null;
  const uiControllers: Array<{ destroy?: () => void }> = [];

  const cleanupDoctorControllers = () => {
    while (uiControllers.length > 0) {
      uiControllers.pop()?.destroy?.();
    }
    issuesTableCtrl?.destroy?.();
    issuesTableCtrl = null;
    runtimeErrListCtrl?.destroy?.();
    runtimeErrListCtrl = null;
    unloadedListCtrl?.destroy?.();
    unloadedListCtrl = null;
  };

  const modalCtrl = cs.ui.renderModal({
    id: 'cs-traefik-doctor-overlay',
    title: 'Traefik Doctor & Diagnostics',
    subtitle: 'Локальный аудит целостности конфигурации и сверка с Traefik REST API',
    size: 'xl',
    height: 'full',
    allowMaximize: true,
    showFooter: true,
    footerJustify: 'end',
    onClose: cleanupDoctorControllers,
  });
  const modal = modalCtrl.bodyEl;
  modal.className = 'flex-1 flex flex-col min-h-0';

  const defaultApiUrl = localStorage.getItem('cs_traefik_api_url') || 'http://localhost:8080';
  let report: TraefikDoctorReport = runLocalAudit(indexer.getIndex());
  let isCheckingApi = false;
  let activeDiagMode: 'api' | 'ssh' = 'api';
  let remoteSshStatus: RemoteSshStatus = {
    checked: false,
    available: false,
    hostId: localStorage.getItem('cs_traefik_ssh_host') || 'localhost',
    command: localStorage.getItem('cs_traefik_ssh_cmd') || 'docker exec traefik traefik healthcheck',
  };
  let isExecutingSsh = false;

  function render() {
    cleanupDoctorControllers();
    const cs = (window as any).ConfigStudio;
    const { localSummary, issues, apiStatus, overallStatus } = report;

    let badgeStatus: 'success' | 'warning' | 'error' = 'success';
    let overallBadgeText = 'HEALTHY: Все ссылки и правила в норме';
    if (overallStatus === 'error' || apiStatus.runtimeErrors.length > 0) {
      badgeStatus = 'error';
      overallBadgeText = 'ISSUES FOUND: Обнаружены критические ошибки';
    } else if (overallStatus === 'warning' || (apiStatus.checked && !apiStatus.reachable)) {
      badgeStatus = 'warning';
      overallBadgeText = 'WARNING: Обнаружены предупреждения';
    }

    modalCtrl.headerActionsEl.innerHTML = `
      <div id="cs-doctor-status-host"></div>
      <div id="cs-doctor-rescan-host"></div>
    `;

    modal.innerHTML = `
      <!-- Metrics Row -->
      <div id="cs-doctor-metrics-host" class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4 shrink-0"></div>

      <!-- Main Scrollable Body -->
      <div class="cs-doctor-body">
        <!-- Section 1: Local Rules Audit -->
        <div class="cs-doctor-section">
          <div class="cs-section-header">
            <div class="cs-section-title">
              <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/>
              </svg>
              Локальный аудит целостности ссылок (Local Linter)
            </div>
            <span class="cs-section-badge">${issues.length} найдено</span>
          </div>

          ${
            issues.length === 0
              ? `<div id="cs-doctor-clean-host"></div>`
              : `<div id="cs-doctor-issues-table-host"></div>`
          }
        </div>

        <!-- Section 2: Runtime Diagnostics (REST API & Remote SSH Exec) -->
        <div class="cs-doctor-section" style="margin-top: 20px;">
          <div class="cs-section-header">
            <div class="cs-section-title">
              <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 12h14M12 5l7 7-7 7"/>
              </svg>
              Диагностика рантайма Traefik
            </div>
            <div id="cs-diag-tabs-host"></div>
          </div>

          ${
            activeDiagMode === 'api'
              ? `
          <div class="flex flex-wrap items-center justify-end gap-2 mb-3">
            <div id="cs-doctor-api-url-host" class="w-full sm:w-72"></div>
            <div id="cs-doctor-test-api-host"></div>
          </div>

          <div class="cs-api-results-box">
            ${
              !apiStatus.checked
                ? `<div id="cs-doctor-api-hint-host"></div>`
                : apiStatus.reachable
                ? `
              <div id="cs-api-details-host" class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3"></div>

              ${
                apiStatus.runtimeErrors.length > 0
                  ? `
                <div class="cs-runtime-errors-alert">
                  <div class="cs-alert-title">Обнаружены ошибки рантайма Traefik (${apiStatus.runtimeErrors.length}):</div>
                  <div id="cs-doctor-runtime-errors-host"></div>
                </div>
              `
                  : `<div id="cs-doctor-api-ok-host"></div>`
              }

              ${
                apiStatus.unloadedConfigs.length > 0
                  ? `
                <div class="cs-runtime-warn-alert">
                  <div class="cs-alert-title">Несоответствия файлов и рантайма (${apiStatus.unloadedConfigs.length}):</div>
                  <div id="cs-doctor-unloaded-host"></div>
                </div>
              `
                  : ''
              }
            `
                : `<div id="cs-doctor-api-err-host"></div>`
            }
          </div>
          `
              : `
          <div class="cs-ssh-exec-box">
            <div class="flex flex-wrap items-center gap-2 mb-3">
              <div id="cs-doctor-ssh-host-host" class="w-44"></div>
              <div id="cs-doctor-ssh-cmd-host" class="flex-1 min-w-[220px]"></div>
              <div id="cs-doctor-run-ssh-host"></div>
            </div>

            ${
              !remoteSshStatus.checked
                ? `<div id="cs-doctor-ssh-hint-host"></div>`
                : remoteSshStatus.available
                ? `
              <div id="cs-doctor-ssh-ok-host" class="mb-2"></div>
              <div id="cs-doctor-ssh-log-host"></div>
            `
                : `<div id="cs-doctor-ssh-err-host"></div>`
            }
          </div>
          `
          }
        </div>
      </div>
    `;

    modalCtrl.footerEl.innerHTML = `
      <div class="flex justify-end gap-2 w-full">
        <div id="cs-doctor-matrix-host"></div>
        <div id="cs-doctor-dashboard-host"></div>
        <div id="cs-doctor-close-host"></div>
      </div>
    `;

    const statusHost = modalCtrl.headerActionsEl.querySelector('#cs-doctor-status-host') as HTMLElement | null;
    if (statusHost) {
      uiControllers.push(
        cs.ui.renderStatusBadge(statusHost, {
          text: overallBadgeText,
          status: badgeStatus,
          dot: true,
          size: 'xs',
        })
      );
    }

    const metricsHost = modal.querySelector('#cs-doctor-metrics-host') as HTMLElement | null;
    if (metricsHost) {
      const mountMetric = (cfg: any) => {
        const slot = document.createElement('div');
        metricsHost.appendChild(slot);
        uiControllers.push(cs.ui.renderStatCard(slot, cfg));
      };
      mountMetric({ label: 'Маршрутизаторы (Routers)', value: localSummary.routersCount, tone: 'neutral', dense: true });
      mountMetric({ label: 'Сервисы бэкенда (Services)', value: localSummary.servicesCount, tone: 'neutral', dense: true });
      mountMetric({ label: 'Правила (Middlewares)', value: localSummary.middlewaresCount, tone: 'neutral', dense: true });
      mountMetric({
        label: `Замечаний (${localSummary.errorsCount} ош., ${localSummary.warningsCount} пред.)`,
        value: localSummary.issuesCount,
        tone: localSummary.errorsCount > 0 ? 'error' : localSummary.warningsCount > 0 ? 'warning' : 'success',
        dense: true,
      });
    }

    const cleanHost = modal.querySelector('#cs-doctor-clean-host') as HTMLElement | null;
    if (cleanHost) {
      uiControllers.push(
        cs.ui.renderEmptyState(cleanHost, {
          title: 'Ошибок целостности не обнаружено',
          description: 'Все ссылки на middlewares (@file) и бэкенд-сервисы валидны. Коллизий Host() на одинаковых EntryPoints без приоритета не найдено.',
        })
      );
    }

    const diagTabsHost = modal.querySelector('#cs-diag-tabs-host') as HTMLElement | null;
    if (diagTabsHost) {
      uiControllers.push(
        cs.ui.renderPillTabs(diagTabsHost, {
          variant: 'segmented',
          size: 'sm',
          activeId: activeDiagMode,
          items: [
            { id: 'api', label: 'REST API (8080)' },
            { id: 'ssh', label: 'Remote SSH Exec' },
          ],
          onChange: (id: string) => {
            const nextMode = id === 'ssh' ? 'ssh' : 'api';
            if (activeDiagMode !== nextMode) {
              activeDiagMode = nextMode;
              render();
            }
          },
        })
      );
    }

    const apiHintHost = modal.querySelector('#cs-doctor-api-hint-host') as HTMLElement | null;
    if (apiHintHost) {
      uiControllers.push(
        cs.ui.renderCallout(apiHintHost, {
          variant: 'info',
          html: 'Нажмите <strong>«Проверить API»</strong> для прямого запроса к рантайму Traefik (эндпоинты <code>/api/version</code>, <code>/api/overview</code>, <code>/api/rawdata</code>).',
        })
      );
    }

    const apiDetailsHost = modal.querySelector('#cs-api-details-host') as HTMLElement | null;
    if (apiDetailsHost && apiStatus.checked && apiStatus.reachable) {
      const mountDetail = (label: string, value: string | number) => {
        const slot = document.createElement('div');
        apiDetailsHost.appendChild(slot);
        uiControllers.push(cs.ui.renderStatCard(slot, { label, value, tone: 'info', dense: true }));
      };
      mountDetail('Версия Traefik', apiStatus.version || 'Unknown');
      mountDetail('Активных Routers (HTTP)', apiStatus.overview?.httpRoutersTotal ?? 'н/д');
      mountDetail('Активных Services (HTTP)', apiStatus.overview?.httpServicesTotal ?? 'н/д');
      mountDetail('Активных Middlewares (HTTP)', apiStatus.overview?.httpMiddlewaresTotal ?? 'н/д');
    }

    const apiOkHost = modal.querySelector('#cs-doctor-api-ok-host') as HTMLElement | null;
    if (apiOkHost) {
      uiControllers.push(
        cs.ui.renderCallout(apiOkHost, {
          variant: 'success',
          message: 'Все конфигурации в памяти Traefik работают штатно (статус enabled, 0 ошибок компиляции).',
        })
      );
    }

    const apiErrHost = modal.querySelector('#cs-doctor-api-err-host') as HTMLElement | null;
    if (apiErrHost) {
      uiControllers.push(
        cs.ui.renderCallout(apiErrHost, {
          variant: 'error',
          title: `Traefik API недоступен по адресу: ${apiStatus.url}`,
          html: `<div>${escapeHtml(apiStatus.error || 'Connection failed')}</div><div class="mt-1 text-[11px] opacity-80">Убедитесь, что Traefik запущен и в его конфигурации разрешен REST API: <code>api: { insecure: true, dashboard: true }</code> (порт 8080 по умолчанию).</div>`,
        })
      );
    }

    const sshHintHost = modal.querySelector('#cs-doctor-ssh-hint-host') as HTMLElement | null;
    if (sshHintHost) {
      uiControllers.push(
        cs.ui.renderCallout(sshHintHost, {
          variant: 'info',
          html: 'Удаленная проверка конфигурации и здоровья контейнера Traefik через эндпоинт ядра <code>POST /api/ssh/exec</code>. Выполняет <code>traefik healthcheck</code> или <code>traefik version</code> на удаленном сервере.',
        })
      );
    }

    const sshOkHost = modal.querySelector('#cs-doctor-ssh-ok-host') as HTMLElement | null;
    if (sshOkHost) {
      uiControllers.push(
        cs.ui.renderCallout(sshOkHost, {
          variant: 'success',
          html: `Команда выполнена на узле <strong>${escapeHtml(remoteSshStatus.hostId || '')}</strong> (Код: ${remoteSshStatus.exitCode}, Время: ${remoteSshStatus.durationMs}ms)`,
        })
      );
    }

    const sshLogHost = modal.querySelector('#cs-doctor-ssh-log-host') as HTMLElement | null;
    if (sshLogHost) {
      uiControllers.push(
        cs.ui.renderCodeBlock(sshLogHost, {
          code: remoteSshStatus.stdout || remoteSshStatus.stderr || 'No output',
          language: 'bash',
          copyable: true,
          wrap: true,
          maxHeight: '200px',
        })
      );
    }

    const sshErrHost = modal.querySelector('#cs-doctor-ssh-err-host') as HTMLElement | null;
    if (sshErrHost) {
      uiControllers.push(
        cs.ui.renderCallout(sshErrHost, {
          variant: 'warning',
          title: 'Ошибка выполнения удаленной проверки SSH',
          message: remoteSshStatus.error || 'Не удалось выполнить удаленную команду',
        })
      );
    }

    const issuesHost = modal.querySelector('#cs-doctor-issues-table-host') as HTMLElement | null;
    if (issuesHost && issues.length > 0) {
      issuesTableCtrl = cs.ui.renderTable(issuesHost, {
        dense: true,
        maxHeight: '36vh',
        rowKey: (iss: any, idx: number) => `${iss.code}:${iss.file}:${iss.line}:${idx}`,
        columns: [
          {
            key: 'severity',
            label: 'Статус',
            width: '100px',
            sortable: true,
            render: (iss: any) => ({
              badge: {
                text: iss.severity.toUpperCase(),
                variant: iss.severity === 'error' ? 'error' : 'warning',
                size: 'sm',
              },
            }),
          },
          {
            key: 'code',
            label: 'Код проверки',
            width: '170px',
            sortable: true,
            render: (iss: any) => ({ html: `<code>${escapeHtml(iss.code)}</code>` }),
          },
          {
            key: 'message',
            label: 'Описание проблемы',
            render: (iss: any) => iss.message,
          },
          {
            key: 'file',
            label: 'Файл и строка',
            width: '220px',
            hideBelow: 'md',
            render: (iss: any) => ({
              html: `<code class="cs-traefik-file-link">${escapeHtml(iss.file)}:${iss.line}</code>`,
            }),
          },
          {
            key: 'actions',
            label: 'Действие',
            width: '90px',
            align: 'center',
            render: (iss: any) => ({
              actions: [
                {
                  label: 'Перейти',
                  variant: 'secondary',
                  size: 'xs',
                  onClick: () => {
                    if (cs?.openFile) {
                      cs.openFile(iss.file, { line: Number(iss.line) || 1, highlight: true });
                      modalCtrl.close();
                    }
                  },
                },
              ],
            }),
          },
        ],
        data: issues,
      });
    }

    const runtimeErrHost = modal.querySelector('#cs-doctor-runtime-errors-host') as HTMLElement | null;
    if (runtimeErrHost && apiStatus.runtimeErrors.length > 0) {
      runtimeErrListCtrl = cs.ui.renderList(runtimeErrHost, {
        variant: 'cards',
        dense: true,
        scrollable: true,
        maxHeight: '200px',
        items: apiStatus.runtimeErrors.map((err: any) => ({
          tone: 'error',
          title: `[${err.type.toUpperCase()}] ${err.name}`,
          badges: [{ text: err.status || 'disabled', variant: 'error', size: 'xs' }],
          subtitle: err.errors?.join('; ') || 'Отключен или содержит ошибку компиляции',
        })),
      });
    }

    const unloadedHost = modal.querySelector('#cs-doctor-unloaded-host') as HTMLElement | null;
    if (unloadedHost && apiStatus.unloadedConfigs.length > 0) {
      unloadedListCtrl = cs.ui.renderList(unloadedHost, {
        variant: 'rows',
        dense: true,
        scrollable: true,
        maxHeight: '160px',
        items: apiStatus.unloadedConfigs.map((u: string) => ({
          tone: 'warning',
          title: u,
        })),
      });
    }

    bindEvents();
  }

  function bindEvents() {
    const cs = (window as any).ConfigStudio;

    const close = () => modalCtrl.close();

    uiControllers.push(
      cs.ui.renderButton(modalCtrl.footerEl.querySelector('#cs-doctor-matrix-host') as HTMLElement, {
        label: 'Матрица правил',
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          close();
          if (onOpenMatrix) onOpenMatrix();
        },
      }),
      cs.ui.renderButton(modalCtrl.footerEl.querySelector('#cs-doctor-dashboard-host') as HTMLElement, {
        label: 'Открыть Dashboard',
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          const url = (apiUrlCtrl?.getValue?.().trim() || report.apiStatus.url || defaultApiUrl).replace(/\/+$/, '');
          window.open(`${url}/dashboard/`, '_blank');
        },
      }),
      cs.ui.renderButton(modalCtrl.footerEl.querySelector('#cs-doctor-close-host') as HTMLElement, {
        label: 'Закрыть',
        variant: 'primary',
        size: 'sm',
        onClick: close,
      }),
      cs.ui.renderButton(modalCtrl.headerActionsEl.querySelector('#cs-doctor-rescan-host') as HTMLElement, {
        label: '↻ Пересканировать',
        title: 'Обновить аудит',
        variant: 'secondary',
        size: 'xs',
        onClick: async () => {
          await indexer.scanWorkspace();
          report = runLocalAudit(indexer.getIndex());
          render();
        },
      })
    );

    const apiUrlHost = modal.querySelector('#cs-doctor-api-url-host') as HTMLElement | null;
    const apiUrlCtrl = apiUrlHost
      ? cs.ui.renderInput(apiUrlHost, {
          value: report.apiStatus.url || defaultApiUrl,
          placeholder: 'http://localhost:8080',
        })
      : null;
    if (apiUrlCtrl) uiControllers.push(apiUrlCtrl);

    const testApiHost = modal.querySelector('#cs-doctor-test-api-host') as HTMLElement | null;
    if (testApiHost) {
      uiControllers.push(
        cs.ui.renderButton(testApiHost, {
          label: isCheckingApi ? 'Проверка...' : 'Проверить API',
          variant: 'primary',
          size: 'sm',
          loading: isCheckingApi,
          disabled: isCheckingApi,
          onClick: async () => {
            const url = apiUrlCtrl?.getValue?.().trim() || 'http://localhost:8080';
            localStorage.setItem('cs_traefik_api_url', url);

            isCheckingApi = true;
            render();

            try {
              const nextApiStatus = await queryTraefikApi(url, indexer.getIndex());
              report.apiStatus = nextApiStatus;
            } catch (err: any) {
              report.apiStatus = {
                checked: true,
                reachable: false,
                url,
                runtimeErrors: [],
                unloadedConfigs: [],
                error: err?.message || String(err),
              };
            } finally {
              isCheckingApi = false;
              render();
            }
          },
        })
      );
    }

    const sshHostMount = modal.querySelector('#cs-doctor-ssh-host-host') as HTMLElement | null;
    const sshHostCtrl = sshHostMount
      ? cs.ui.renderInput(sshHostMount, {
          value: remoteSshStatus.hostId || 'localhost',
          placeholder: 'Host ID / localhost',
        })
      : null;
    if (sshHostCtrl) uiControllers.push(sshHostCtrl);

    const sshCmdMount = modal.querySelector('#cs-doctor-ssh-cmd-host') as HTMLElement | null;
    const sshCmdCtrl = sshCmdMount
      ? cs.ui.renderInput(sshCmdMount, {
          value: remoteSshStatus.command || 'docker exec traefik traefik healthcheck',
          placeholder: 'docker exec traefik traefik healthcheck',
          className: 'font-mono',
        })
      : null;
    if (sshCmdCtrl) uiControllers.push(sshCmdCtrl);

    const runSshHost = modal.querySelector('#cs-doctor-run-ssh-host') as HTMLElement | null;
    if (runSshHost) {
      uiControllers.push(
        cs.ui.renderButton(runSshHost, {
          label: isExecutingSsh ? 'Выполнение...' : 'Запустить SSH Exec',
          variant: 'primary',
          size: 'sm',
          loading: isExecutingSsh,
          disabled: isExecutingSsh,
          onClick: async () => {
            const hostId = sshHostCtrl?.getValue?.().trim() || 'localhost';
            const cmd = sshCmdCtrl?.getValue?.().trim() || 'docker exec traefik traefik healthcheck';

            localStorage.setItem('cs_traefik_ssh_host', hostId);
            localStorage.setItem('cs_traefik_ssh_cmd', cmd);

            isExecutingSsh = true;
            render();

            try {
              const res = await executeRemoteDoctorSsh(hostId, cmd);
              remoteSshStatus = res;
            } catch (err: any) {
              remoteSshStatus = {
                checked: true,
                available: false,
                hostId,
                command: cmd,
                error: err?.message || String(err),
              };
            } finally {
              isExecutingSsh = false;
              render();
            }
          },
        })
      );
    }
  }

  render();
}

function escapeHtml(str: string): string {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
