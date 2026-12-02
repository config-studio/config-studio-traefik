import { generateMiddlewareYaml, generateServiceYaml, MIDDLEWARE_BLUEPRINTS } from '../generator';
import { TraefikWorkspaceIndexer } from '../indexer';
import { MiddlewareRecipeType, NewServiceConfig } from '../types';

export function openWizardModal(
  indexer: TraefikWorkspaceIndexer,
  onCreated?: (filePath: string) => void,
  initialMode: 'service' | 'blueprint' = 'service'
) {
  const cs = (window as any).ConfigStudio;
  const uiControllers: Array<{ destroy?: () => void }> = [];
  const cleanupControllers = () => {
    while (uiControllers.length > 0) uiControllers.pop()?.destroy?.();
  };

  const modalCtrl = cs.ui.renderModal({
    id: 'cs-traefik-wizard-overlay',
    title: 'Мастер Traefik Dynamic & Blueprints',
    subtitle: 'Конструктор сервисов (ser-*.yml) и рецепты готовых правил (mw-*.yml)',
    size: 'xl',
    height: 'full',
    allowMaximize: true,
    scrollable: false,
    showFooter: true,
    footerJustify: 'end',
    onClose: cleanupControllers,
  });

  const modal = modalCtrl.bodyEl;
  modal.className = 'flex-1 flex flex-col min-h-0 overflow-hidden';

  const index = indexer.getIndex();
  const availableMiddlewares = index ? Array.from(index.middlewares.values()) : [];
  const rulesDir = index?.rulesDir || 'rules';

  let currentMode: 'service' | 'blueprint' = initialMode;
  let previewCodeCtrl: any = null;
  let submitCtrl: any = null;

  const notifyError = (msg: string) => {
    if (typeof cs?.ui?.toast === 'function') cs.ui.toast(msg, 'error');
    else cs?.showNotification?.(msg, 'error');
  };

  // Service form state
  const serviceState: NewServiceConfig = {
    name: 'myservice',
    host: 'myservice.example.com',
    targetUrl: 'http://127.0.0.1:8080',
    entryPoint: 'websecure',
    enableTls: true,
    certResolver: 'letsencrypt',
    middlewares: availableMiddlewares.length > 0 ? [availableMiddlewares[0].id] : [],
    rulesSubdir: rulesDir,
  };

  // Blueprint form state
  let selectedBlueprintType: MiddlewareRecipeType = 'security-headers';
  const blueprintParams: Record<string, any> = {};
  const initialBp = MIDDLEWARE_BLUEPRINTS[0];
  initialBp.fields.forEach((f) => {
    blueprintParams[f.key] = f.defaultValue;
  });
  let blueprintName = initialBp.defaultName;

  function renderModal() {
    cleanupControllers();
    previewCodeCtrl = null;
    submitCtrl = null;

    modal.innerHTML = `
      <div id="cs-wizard-mode-tabs-host" class="px-5 py-2.5 border-b border-base-border bg-base shrink-0"></div>

      <div class="cs-wizard-body flex-1 min-h-0">
        <!-- Left Column: Form -->
        <div class="cs-wizard-form" id="cs-wizard-form-container">
          ${currentMode === 'service' ? renderServiceForm() : renderBlueprintForm()}
        </div>

        <!-- Right Column: Live YAML Preview -->
        <div class="cs-wizard-preview flex flex-col min-h-0 p-4">
          <div id="cs-wizard-preview-host" class="flex-1 min-h-0 flex flex-col"></div>
        </div>
      </div>
    `;

    modalCtrl.footerEl.innerHTML = `
      <div class="flex justify-end gap-2 w-full">
        <div id="cs-wizard-cancel-host"></div>
        <div id="cs-wizard-submit-host"></div>
      </div>
    `;

    bindEvents();
    updatePreview();
  }

  function renderServiceForm(): string {
    return `
      <div class="cs-form-group">
        <div id="cs-wizard-name-host"></div>
        <div class="cs-form-hint">Будет создан файл: <code id="cs-wizard-target-filename">${getTargetServiceFilename(
          serviceState.rulesSubdir,
          serviceState.name
        )}</code></div>
      </div>

      <div class="cs-form-group">
        <div id="cs-wizard-host-host"></div>
      </div>

      <div class="cs-form-group">
        <div id="cs-wizard-url-host"></div>
      </div>

      <div class="cs-form-row">
        <div class="cs-form-group cs-col-6">
          <label class="cs-form-label">EntryPoint</label>
          <div id="cs-wizard-entrypoint-host"></div>
        </div>
        <div class="cs-form-group cs-col-6">
          <div id="cs-wizard-rules-dir-host"></div>
        </div>
      </div>

      <div class="cs-form-group cs-tls-box">
        <div id="cs-wizard-tls-host"></div>
        <div id="cs-wizard-tls-fields" style="${serviceState.enableTls ? '' : 'display:none;'}margin-top:8px;">
          <div id="cs-wizard-cert-resolver-host"></div>
        </div>
      </div>

      <!-- Middlewares Checklist -->
      <div class="cs-form-group">
        <label class="cs-form-label">
          Подключить Middlewares
          <span class="cs-label-badge">${availableMiddlewares.length} найдено</span>
        </label>
        <div class="cs-mw-checkbox-grid">
          ${
            availableMiddlewares.length > 0
              ? availableMiddlewares
                  .map(
                    (mw) => `
              <div class="cs-mw-checkbox-card ${serviceState.middlewares.includes(mw.id) ? 'selected' : ''}" data-mw-card="${escapeHtml(mw.id)}">
                <div class="cs-mw-check-host" data-mw-id="${escapeHtml(mw.id)}"></div>
                <div class="cs-mw-info">
                  <div class="cs-mw-name">${escapeHtml(mw.id)}</div>
                  <div class="cs-mw-type">${escapeHtml(mw.summary || mw.type)}</div>
                </div>
              </div>
            `
                  )
                  .join('')
              : `<div class="cs-muted-box">Middlewares не найдены в workspace. Перейдите во вкладку «Рецепты Middleware» для создания!</div>`
          }
        </div>
      </div>
    `;
  }

  function renderBlueprintForm(): string {
    const currentBp = MIDDLEWARE_BLUEPRINTS.find((b) => b.type === selectedBlueprintType) || MIDDLEWARE_BLUEPRINTS[0];

    return `
      <div class="cs-form-group">
        <label class="cs-form-label">Выберите готовый рецепт Middleware</label>
        <div class="cs-blueprint-selector-grid">
          ${MIDDLEWARE_BLUEPRINTS.map(
            (bp) => `
            <div class="cs-bp-card ${bp.type === selectedBlueprintType ? 'selected' : ''}" data-bp-type="${bp.type}">
              <div class="cs-bp-card-title">${escapeHtml(bp.title)}</div>
              <div class="cs-bp-card-desc">${escapeHtml(bp.description)}</div>
            </div>
          `
          ).join('')}
        </div>
      </div>

      <div class="cs-form-group" style="margin-top: 6px;">
        <div id="cs-bp-name-host"></div>
        <div class="cs-form-hint">Будет создан файл: <code id="cs-wizard-target-filename">${getTargetMiddlewareFilename(
          serviceState.rulesSubdir,
          blueprintName
        )}</code></div>
      </div>

      <!-- Dynamic Blueprint Fields -->
      <div class="cs-bp-fields-box">
        ${currentBp.fields
          .map((f) => {
            if (f.type === 'boolean') {
              return `
                <div class="cs-form-group">
                  <div class="cs-bp-checkbox-host" data-field-key="${f.key}" data-field-label="${escapeHtml(f.label)}"></div>
                  ${f.hint ? `<div class="cs-form-hint">${escapeHtml(f.hint)}</div>` : ''}
                </div>
              `;
            }
            return `
              <div class="cs-form-group">
                <div class="cs-bp-field-host" data-field-key="${f.key}"></div>
                ${f.hint ? `<div class="cs-form-hint">${escapeHtml(f.hint)}</div>` : ''}
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function updatePreview() {
    const targetEl = modal.querySelector('#cs-wizard-target-filename');
    if (currentMode === 'service') {
      const yaml = generateServiceYaml(serviceState);
      previewCodeCtrl?.setCode?.(yaml);
      if (targetEl) targetEl.textContent = getTargetServiceFilename(serviceState.rulesSubdir, serviceState.name);
    } else {
      const yaml = generateMiddlewareYaml(selectedBlueprintType, blueprintName, blueprintParams);
      previewCodeCtrl?.setCode?.(yaml);
      if (targetEl) targetEl.textContent = getTargetMiddlewareFilename(serviceState.rulesSubdir, blueprintName);
    }
  }

  function bindEvents() {
    const close = () => modalCtrl.close();

    const modeTabsHost = modal.querySelector('#cs-wizard-mode-tabs-host') as HTMLElement | null;
    if (modeTabsHost) {
      uiControllers.push(
        cs.ui.renderPillTabs(modeTabsHost, {
          variant: 'filters',
          size: 'sm',
          activeId: currentMode,
          items: [
            { id: 'service', label: 'Сервис (ser-*.yml)' },
            { id: 'blueprint', label: 'Рецепты Middleware (mw-*.yml)' },
          ],
          onChange: (id: string) => {
            const nextMode = id === 'blueprint' ? 'blueprint' : 'service';
            if (currentMode !== nextMode) {
              currentMode = nextMode;
              renderModal();
            }
          },
        })
      );
    }

    const previewHost = modal.querySelector('#cs-wizard-preview-host') as HTMLElement | null;
    if (previewHost) {
      previewCodeCtrl = cs.ui.renderCodeBlock(previewHost, {
        code: '',
        title: currentMode === 'service' ? 'Предпросмотр YAML (Traefik Service)' : 'Предпросмотр YAML (Traefik Middleware)',
        language: 'yaml',
        copyable: true,
        maxHeight: '100%',
        className: 'flex-1 min-h-0',
      });
      uiControllers.push(previewCodeCtrl);
    }

    uiControllers.push(
      cs.ui.renderButton(modalCtrl.footerEl.querySelector('#cs-wizard-cancel-host') as HTMLElement, {
        label: 'Отмена',
        variant: 'secondary',
        size: 'sm',
        onClick: close,
      })
    );

    if (currentMode === 'service') {
      uiControllers.push(
        cs.ui.renderInput(modal.querySelector('#cs-wizard-name-host') as HTMLElement, {
          label: 'Имя сервиса (slug)',
          value: serviceState.name,
          placeholder: 'jellyfin, vaultwarden, api...',
          onChange: (val: string) => {
            serviceState.name = val.trim().toLowerCase().replace(/[^a-z0-9\-]/g, '-');
            updatePreview();
          },
        }),
        cs.ui.renderInput(modal.querySelector('#cs-wizard-host-host') as HTMLElement, {
          label: 'Домен / Host',
          value: serviceState.host,
          placeholder: 'subdomain.domain.tld',
          onChange: (val: string) => {
            serviceState.host = val.trim();
            updatePreview();
          },
        }),
        cs.ui.renderInput(modal.querySelector('#cs-wizard-url-host') as HTMLElement, {
          label: 'Бэкенд URL (loadBalancer)',
          value: serviceState.targetUrl,
          placeholder: 'http://192.168.1.50:8080',
          onChange: (val: string) => {
            serviceState.targetUrl = val.trim();
            updatePreview();
          },
        }),
        cs.ui.renderInput(modal.querySelector('#cs-wizard-rules-dir-host') as HTMLElement, {
          label: 'Каталог правил',
          value: serviceState.rulesSubdir || 'rules',
          onChange: (val: string) => {
            serviceState.rulesSubdir = val.trim();
            updatePreview();
          },
        }),
        cs.ui.renderInput(modal.querySelector('#cs-wizard-cert-resolver-host') as HTMLElement, {
          label: 'CertResolver',
          value: serviceState.certResolver,
          placeholder: 'letsencrypt',
          onChange: (val: string) => {
            serviceState.certResolver = val.trim();
            updatePreview();
          },
        })
      );

      const epHost = modal.querySelector('#cs-wizard-entrypoint-host') as HTMLElement | null;
      if (epHost) {
        uiControllers.push(
          cs.ui.renderDropdown(epHost, {
            size: 'sm',
            value: serviceState.entryPoint,
            options: [
              { value: 'websecure', label: 'websecure (443 / HTTPS)', badge: 'TLS', badgeColor: 'green' },
              { value: 'web', label: 'web (80 / HTTP)', badge: 'HTTP', badgeColor: 'amber' },
              { value: 'traefik', label: 'traefik (Dashboard)' },
            ],
            onChange: (val: string) => {
              serviceState.entryPoint = val || 'websecure';
              updatePreview();
            },
          })
        );
      }

      const tlsFields = modal.querySelector('#cs-wizard-tls-fields') as HTMLElement;
      const tlsHost = modal.querySelector('#cs-wizard-tls-host') as HTMLElement | null;
      if (tlsHost) {
        uiControllers.push(
          cs.ui.renderToggle(tlsHost, {
            size: 'sm',
            checked: Boolean(serviceState.enableTls),
            label: 'Включить автоматический TLS сертификат',
            onChange: (checked: boolean) => {
              serviceState.enableTls = checked;
              if (tlsFields) tlsFields.style.display = serviceState.enableTls ? '' : 'none';
              updatePreview();
            },
          })
        );
      }

      modal.querySelectorAll('.cs-mw-check-host').forEach((host: Element) => {
        const mwId = host.getAttribute('data-mw-id') || '';
        const card = host.closest('.cs-mw-checkbox-card');
        uiControllers.push(
          cs.ui.renderCheckbox(host as HTMLElement, {
            size: 'sm',
            checked: serviceState.middlewares.includes(mwId),
            onChange: (checked: boolean) => {
              if (checked) {
                if (!serviceState.middlewares.includes(mwId)) serviceState.middlewares.push(mwId);
                card?.classList.add('selected');
              } else {
                serviceState.middlewares = serviceState.middlewares.filter((m) => m !== mwId);
                card?.classList.remove('selected');
              }
              updatePreview();
            },
          })
        );
      });
    } else {
      const bpCards = modal.querySelectorAll('[data-bp-type]');
      bpCards.forEach((card: Element) => {
        card.addEventListener('click', () => {
          const type = card.getAttribute('data-bp-type') as MiddlewareRecipeType;
          if (type && type !== selectedBlueprintType) {
            selectedBlueprintType = type;
            const bp = MIDDLEWARE_BLUEPRINTS.find((b) => b.type === type);
            if (bp) {
              blueprintName = bp.defaultName;
              bp.fields.forEach((f) => {
                blueprintParams[f.key] = f.defaultValue;
              });
            }
            renderModal();
          }
        });
      });

      const bpNameHost = modal.querySelector('#cs-bp-name-host') as HTMLElement | null;
      if (bpNameHost) {
        uiControllers.push(
          cs.ui.renderInput(bpNameHost, {
            label: 'Имя Middleware',
            value: blueprintName,
            onChange: (val: string) => {
              blueprintName = val.trim().toLowerCase().replace(/[^a-z0-9\-]/g, '-');
              updatePreview();
            },
          })
        );
      }

      modal.querySelectorAll('.cs-bp-checkbox-host').forEach((host: Element) => {
        const key = host.getAttribute('data-field-key') || '';
        const label = host.getAttribute('data-field-label') || key;
        if (!key) return;
        uiControllers.push(
          cs.ui.renderCheckbox(host as HTMLElement, {
            size: 'sm',
            checked: Boolean(blueprintParams[key]),
            label,
            onChange: (checked: boolean) => {
              blueprintParams[key] = checked;
              updatePreview();
            },
          })
        );
      });

      const currentBp = MIDDLEWARE_BLUEPRINTS.find((b) => b.type === selectedBlueprintType) || MIDDLEWARE_BLUEPRINTS[0];
      modal.querySelectorAll('.cs-bp-field-host').forEach((host: Element) => {
        const key = host.getAttribute('data-field-key');
        const field = currentBp.fields.find((f) => f.key === key);
        if (!key || !field) return;
        const val = blueprintParams[field.key] !== undefined ? String(blueprintParams[field.key]) : String(field.defaultValue);
        if (field.type === 'textarea') {
          uiControllers.push(
            cs.ui.renderTextarea(host as HTMLElement, {
              label: field.label,
              value: val,
              rows: 3,
              placeholder: field.placeholder || '',
              onChange: (v: string) => {
                blueprintParams[key] = v;
                updatePreview();
              },
            })
          );
        } else {
          uiControllers.push(
            cs.ui.renderInput(host as HTMLElement, {
              label: field.label,
              type: field.type === 'number' ? 'number' : 'text',
              value: val,
              placeholder: field.placeholder || '',
              onChange: (v: string) => {
                blueprintParams[key] = v;
                updatePreview();
              },
            })
          );
        }
      });
    }

    const submitLabel = currentMode === 'service' ? 'Создать ser-файл и открыть' : 'Создать mw-файл и открыть';
    const submitHost = modalCtrl.footerEl.querySelector('#cs-wizard-submit-host') as HTMLElement | null;
    if (submitHost) {
      submitCtrl = cs.ui.renderButton(submitHost, {
        label: submitLabel,
        variant: 'primary',
        size: 'sm',
        onClick: async () => {
          if (currentMode === 'service') {
            if (!serviceState.name) {
              notifyError('Пожалуйста, укажите имя сервиса');
              return;
            }

            submitCtrl?.setLoading?.(true);
            submitCtrl?.setLabel?.('Создание...');

            const targetPath = getTargetServiceFilename(serviceState.rulesSubdir, serviceState.name);
            const yamlContent = generateServiceYaml(serviceState);

            try {
              if (cs?.createFile) {
                await cs.createFile(targetPath, yamlContent);
                await cs.refreshFiles?.();
                await indexer.scanWorkspace();
                cs.showNotification?.(`Сервис '${serviceState.name}' успешно создан в ${targetPath}`, 'success');
              } else {
                await fetch('/api/fs/file', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'X-ConfigStudio-Web': '1' },
                  body: JSON.stringify({ path: targetPath, content: yamlContent }),
                });
                await indexer.scanWorkspace();
                cs?.openFile?.(targetPath, { line: 1, highlight: true });
              }

              close();
              if (onCreated) onCreated(targetPath);
            } catch (err: any) {
              notifyError(`Ошибка при создании сервиса: ${err.message}`);
              submitCtrl?.setLoading?.(false);
              submitCtrl?.setLabel?.(submitLabel);
            }
          } else {
            if (!blueprintName) {
              notifyError('Пожалуйста, укажите имя middleware');
              return;
            }

            submitCtrl?.setLoading?.(true);
            submitCtrl?.setLabel?.('Создание...');

            const targetPath = getTargetMiddlewareFilename(serviceState.rulesSubdir, blueprintName);
            const yamlContent = generateMiddlewareYaml(selectedBlueprintType, blueprintName, blueprintParams);

            try {
              if (cs?.createFile) {
                await cs.createFile(targetPath, yamlContent);
                await cs.refreshFiles?.();
                await indexer.scanWorkspace();
                cs.showNotification?.(`Middleware '${blueprintName}' успешно создан в ${targetPath}`, 'success');
              } else {
                await fetch('/api/fs/file', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'X-ConfigStudio-Web': '1' },
                  body: JSON.stringify({ path: targetPath, content: yamlContent }),
                });
                await indexer.scanWorkspace();
                cs?.openFile?.(targetPath, { line: 1, highlight: true });
              }

              close();
              if (onCreated) onCreated(targetPath);
            } catch (err: any) {
              notifyError(`Ошибка при создании middleware: ${err.message}`);
              submitCtrl?.setLoading?.(false);
              submitCtrl?.setLabel?.(submitLabel);
            }
          }
        },
      });
      uiControllers.push(submitCtrl);
    }
  }

  renderModal();
}

function getTargetServiceFilename(rulesDir?: string, name?: string): string {
  const dir = rulesDir ? rulesDir.replace(/[\\/]$/, '') : 'rules';
  const slug = (name || 'service').replace(/[^a-z0-9\-]/g, '-');
  return dir ? `${dir}/ser-${slug}.yml` : `ser-${slug}.yml`;
}

function getTargetMiddlewareFilename(rulesDir?: string, name?: string): string {
  const dir = rulesDir ? rulesDir.replace(/[\\/]$/, '') : 'rules';
  let slug = (name || 'middleware').replace(/[^a-z0-9\-]/g, '-');
  if (!slug.startsWith('mw-')) {
    slug = `mw-${slug}`;
  }
  return dir ? `${dir}/${slug}.yml` : `${slug}.yml`;
}

function escapeHtml(str: string): string {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
